// Removing the header and footer parts that a body edit left with no reference.
//
// A section names its headers and footers with `w:headerReference` (ECMA-376 §17.10.5) and
// `w:footerReference` (§17.10.2), both `CT_HdrFtrRef`, in its `w:sectPr` (§17.6.18). Each
// `r:id` is a relationship from the main document to a Header or Footer part (`hdr` §17.10.4,
// `ftr` §17.10.3). Removing a section break removes the `w:sectPr` of the section it ends,
// and with it those references. A part that no remaining reference names describes nothing,
// so it goes too: the part, its relationship, and its content-type override.
//
// The test is a before/after diff of the references, the same shape as the comment reap. A
// part goes only when THIS edit removed its last reference. A part another section still
// names stays, and so does a part the file shipped with no reference at all: it was not this
// edit's to remove, and a save keeps what the file had.
//
// A removed part's pictures (`a:blip r:embed`, `v:imagedata r:id`) are image parts under
// `/word/media/`. Each one goes with the part when no other relationship or drawing reaches
// it. A picture that the body or another header or footer still shows stays.

import type { OoxmlPackage } from './ooxml-package.ts';
import type { OoxmlNode } from './ooxml-tree.ts';
import { recordDeleteRelationship } from './canonical-primitive-capture.ts';
import { collectSectionPropertyNodes } from './hf-references.ts';
import { removeRelationship, withoutContentTypeOverride } from './hf-lifecycle-shell.ts';
import { withoutPart } from './package-edit.ts';
import { resolveRelationship } from './relationships.ts';
import { resolveInternalTarget } from './opc-names.ts';
import { withoutUnreferencedImagePart } from './drawing-package-edit.ts';

const HEADER_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const FOOTER_REL_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';

/** The `r:id` values of every header and footer reference in the main document's sections. */
function referencedIds(pkg: OoxmlPackage): Set<string> {
  const ids = new Set<string>();
  const main = pkg.parts.get(pkg.mainDocumentPart);
  if (!main) return ids;
  for (const sectPr of collectSectionPropertyNodes(main.root)) {
    if (!sectPr) continue;
    for (const child of sectPr.children) {
      if (child.kind === 'textValue') continue;
      if (child.localName !== 'headerReference' && child.localName !== 'footerReference') {
        continue;
      }
      const id = idOf(child);
      if (id) ids.add(id);
    }
  }
  return ids;
}

function idOf(node: OoxmlNode): string | undefined {
  if (node.kind === 'textValue' || !('attributes' in node)) return undefined;
  return node.attributes.find((attribute) => attribute.localName === 'id')?.value;
}

/** Whether the main document has any header or footer relationship, so a diff can matter. */
function hasFurnitureRelationships(pkg: OoxmlPackage): boolean {
  return (pkg.relationships.get(pkg.mainDocumentPart) ?? []).some(
    (record) => record.type === HEADER_REL_TYPE || record.type === FOOTER_REL_TYPE
  );
}

/**
 * `after` without the header and footer parts whose last reference the edit from `before`
 * removed. Returns `after` itself when nothing goes, and null when a removal failed.
 */
export function cascadeUnreferencedHeaderFooters(
  before: OoxmlPackage,
  after: OoxmlPackage
): OoxmlPackage | null {
  if (before.mainDocumentPart !== after.mainDocumentPart) return after;
  if (!hasFurnitureRelationships(after)) return after;
  const remaining = referencedIds(after);
  const dropped = [...referencedIds(before)].filter((id) => !remaining.has(id));
  if (dropped.length === 0) return after;

  const records = after.relationships.get(after.mainDocumentPart) ?? [];
  const partOf = (id: string): string | null => {
    const record = records.find(
      (entry) =>
        entry.id === id && (entry.type === HEADER_REL_TYPE || entry.type === FOOTER_REL_TYPE)
    );
    if (!record) return null;
    const resolved = resolveRelationship(record);
    return resolved.mode === 'Internal' && resolved.target.ok ? resolved.target.partName : null;
  };
  // Two relationships can name one part. The part stays while any reference reaches it.
  const kept = new Set<string>();
  for (const id of remaining) {
    const name = partOf(id);
    if (name) kept.add(name);
  }

  // Group the dropped ids by part: two relationships can name one part, and each goes.
  const byPart = new Map<string, string[]>();
  for (const id of dropped) {
    const name = partOf(id);
    if (!name || kept.has(name)) continue;
    byPart.set(name, [...(byPart.get(name) ?? []), id]);
  }

  let next = after;
  // The internal targets of the removed parts' own relationships, checked after every part
  // has gone: two removed headers can share one picture.
  const media = new Set<string>();
  for (const [name, ids] of byPart) {
    if (!next.parts.has(name)) continue;
    // Each removal is its own journal effect, so a peer removes the same records. `withoutPart`
    // records only the part: the main document's relationships to it, its override, and the
    // part's own relationships are journaled here.
    let unlinked: OoxmlPackage | null = next;
    for (const id of ids) unlinked = unlinked && removeRelationship(unlinked, id);
    const untyped = unlinked && withoutContentTypeOverride(unlinked, name);
    if (!untyped) return null;
    const owned = untyped.relationships.get(name) ?? [];
    const removed = withoutPart(untyped, name);
    if (!removed.ok) return null;
    for (const record of owned) {
      recordDeleteRelationship(name, record.id);
      if (record.targetMode === 'External') continue;
      const target = resolveInternalTarget(name, record.rawTarget);
      if (target.ok) media.add(target.partName);
    }
    next = removed.pkg;
  }
  // Journaled as a binary deletion, so a peer drops the same picture.
  for (const partName of media) next = withoutUnreferencedImagePart(next, partName);
  return next;
}
