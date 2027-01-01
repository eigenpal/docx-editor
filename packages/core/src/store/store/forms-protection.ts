import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import {
  readDocumentProtection,
  trackedChangesProtectionRefusal,
} from '../package/document-protection.ts';
import { createRecentRootCache } from './recent-root-cache.ts';
import type { TreeDocOp } from './tree-op-types.ts';
import type { TreeOpRejection } from './tree-op-validate.ts';

/**
 * The refusal a PACKAGE-level commit gets: furniture and note lifecycle, and the package edit
 * channel, none of which reach the per-op applier.
 *
 * FORMS protection refuses here as well, which `documentProtectionRefusal` alone does not do.
 * Forms protection inverts the usual rule — the document is read-only EXCEPT inside a form
 * field — and a package-level commit is never inside one: creating a header, inserting a note
 * or setting a section flag is document-scoped by construction. Reading only the two
 * document-wide modes let a forms-protected document answer "Insert footnote" with a new
 * `footnotes.xml` while refusing a keystroke in the same paragraph.
 *
 * The protection toggle is exempt, and the exemption is the point: it is the command that
 * LIFTS the lock, and a guard that trapped it would leave the reader with no way back in.
 */
export function lifecycleProtectionRefusal(
  settings: OoxmlPart | null | undefined,
  op: { readonly op: string }
): TreeOpRejection | null {
  if (op.op === 'setDocumentProtection') return null;
  const protection = readDocumentProtection(settings?.root);
  if (protection.enforced && protection.edit === 'forms') return 'locked';
  if (
    protection.enforced &&
    protection.edit === 'comments' &&
    ['comment', 'setCommentResolved', 'setCommentText', 'deleteComments'].includes(op.op)
  )
    return null;
  return documentProtectionRefusal(settings);
}

/**
 * The refusal an enforced `readOnly` or `comments` protection gives a write.
 *
 * Read-only requires an explicit grant. Comments-only admits comment anchors. The package channel
 * admits only callbacks from the internal comment writers. Generic package edits stay locked.
 * Forms and tracked-changes protection have their own field and editing-mode checks.
 * Only a concrete part edit can check a permission range. Package writes stay locked.
 */
export function documentProtectionRefusal(
  settings: OoxmlPart | null | undefined,
  op?: TreeDocOp
): TreeOpRejection | null {
  const protection = readDocumentProtection(settings?.root);
  if (!protection.enforced) return null;
  if (protection.edit === 'readOnly') return 'locked';
  if (protection.edit === 'comments' && op?.op !== 'insertCommentMarker') return 'locked';
  // Tracked-changes protection keeps each change attributed to the person who made it.
  if (
    op?.op === 'setRevisionAttribution' &&
    trackedChangesProtectionRefusal(protection, 'attribute')
  )
    return 'locked';
  return null;
}

/**
 * Whether `settings.xml` enforces `w:documentProtection w:edit="forms"` (§17.15.1.29).
 *
 * Enforcement is a separate attribute from the mode: files keep the mode a document was last
 * protected with even after the protection is lifted, so a file with `w:enforcement="0"` is an
 * ordinary editable document and treating it as protected would lock users out of their own
 * text.
 */
export function enforcesFormsProtection(settings: OoxmlPart | null | undefined): boolean {
  return formsProtectionEnabled(settings?.root);
}

/**
 * Read forms protection from the settings root.
 *
 * Delegates to the ONE parse of `w:documentProtection` rather than reading the element again:
 * a second reading of `@w:enforcement` is how a document ends up protected to the Review menu
 * and unprotected to the store.
 */
export function formsProtectionEnabled(root: OoxmlNode | null | undefined): boolean {
  const protection = readDocumentProtection(root);
  return protection.edit === 'forms' && protection.enforced;
}

/** `ST_OnOff`: absent means on for a flag element, and "0"/"false"/"off" always means off. */
function isTrue(value: string | undefined): boolean {
  if (value === undefined) return true;
  return value !== '0' && value !== 'false' && value !== 'off';
}

// Keep only recent revisions. A long undo history can retain many complete roots.
const unprotectedNodes = createRecentRootCache<ReadonlySet<string>>(4);
const withoutSectionBreak = new WeakSet<OoxmlNode>();

/**
 * Resolve w:formProt (CT_OnOff, ECMA-376 Part 1, 17.6.6) under w:documentProtection
 * (CT_DocProtect, §17.15.1.29) once for each immutable part. The first following
 * w:sectPr (CT_SectPr, §17.6.17 and §17.6.18) controls each node. Reverse document
 * order finds it for every field in one pass. Missing nodes stay protected.
 */
export function sectionProtectsForms(part: OoxmlPart, nodeId: string): boolean {
  const cached = unprotectedNodes.get(part.root);
  if (cached) return !cached.has(nodeId);
  const exempt = new Set<string>();
  let protectedSection = true;
  let boundaries = 0;
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    // Remember only the absence of a boundary in an immutable block. Its protection
    // can change when a later section changes. In an exempt section every descendant
    // still needs an entry, even in a block we have seen before.
    const block = node.kind === 'paragraph' || node.kind === 'table' || node.kind === 'tableRow';
    if (block && protectedSection && withoutSectionBreak.has(node)) return;
    const before = boundaries;
    for (let i = node.children.length - 1; i >= 0; i--) walk(node.children[i]!);
    if (!protectedSection) exempt.add(node.id);
    if (node.namespaceUri !== WML_NAMESPACE_URI || node.localName !== 'sectPr') {
      if (block && boundaries === before) withoutSectionBreak.add(node);
      return;
    }
    boundaries++;
    const flag = node.children.find(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === 'formProt'
    );
    protectedSection =
      !flag ||
      flag.kind === 'textValue' ||
      isTrue(
        flag.attributes.find(
          (entry) => entry.localName === 'val' && entry.namespaceUri === WML_NAMESPACE_URI
        )?.value
      );
  };
  walk(part.root);
  unprotectedNodes.set(part.root, exempt);
  return !exempt.has(nodeId);
}
