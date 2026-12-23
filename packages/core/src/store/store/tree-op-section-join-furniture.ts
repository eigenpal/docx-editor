// The headers and footers a section keeps when an edit removes the section break before it.
//
// A section names its headers and footers with `w:headerReference` (ECMA-376 §17.10.5) and
// `w:footerReference` (§17.10.2), both `CT_HdrFtrRef`, inside its `w:sectPr` (§17.6.18; the
// body's own, §17.6.17). A section that omits a reference inherits it from the previous section
// (§17.10.5, §17.10.2; first-page and even-page variants per `titlePg` §17.10.6 and
// `evenAndOddHeaders` §17.10.1).
//
// Removing a section break removes the `w:sectPr` of the section it ends, and the joined content
// takes the following section's properties. When the following section has no header or footer
// reference of its own, it showed the removed section's headers and footers, and nothing would be
// left to inherit them from. So the removed section's references move to it, every variant at
// once. When the following section has a reference of its own, it keeps exactly its own
// references, and a variant it omitted inherits from the section that now comes before it.
//
// The test is a before/after diff of the body's section properties, so every edit that removes a
// break gets it: Delete in front of the break, a range deletion across it, a join into a table,
// removing a locked control or a story's blocks, and accepting or rejecting a revision. A body
// with no `w:sectPr` of its own (`CT_Body` makes it optional) gets one that holds the references.
// The references move in the same op, so undo puts them back with the edit, and collaboration
// peers receive them as ordinary node changes.

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { collectSectionPropertyNodes } from '../package/hf-references.ts';
import { findNode, insertChildren, parentNodeOf } from '../package/ooxml-edit.ts';
import type { EditOptions } from '../package/ooxml-edit.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';
import { namedChild, paragraphPropertiesNodeOf } from './tree-op-nodes.ts';
import { restoreSuggestedStarts, type SectionNodes } from './suggested-section-break.ts';
import { bodyNodeOf } from './tree-op-section-address.ts';
import { CONTENT_REMOVING_OPS, RESOLUTION_OPS } from './tree-op-removal-kinds.ts';

const REFERENCE_NAMES: ReadonlySet<string> = new Set(['headerReference', 'footerReference']);

/** The last section when the body has no `w:sectPr` of its own (`CT_Body` makes it optional). */
const IMPLICIT_LAST: unique symbol = Symbol('implicit last section');
type SectionEntry = OoxmlElement | typeof IMPLICIT_LAST;

/** Whether `node` or a node below it is a `w:sectPr`. Bounded by the one block. */
function holdsSectionProperties(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.localName === 'sectPr') return true;
  return node.children.some(holdsSectionProperties);
}

/**
 * Whether `op` can remove a section break from `part`. Cheap gates first, so typing and
 * ordinary deletes never walk the body.
 */
export function mayRemoveSectionBreak(part: OoxmlPart, op: TreeDocOp): boolean {
  if (op.op === 'joinParagraphs') {
    const first = findNode(part, op.firstId);
    return first?.kind === 'paragraph' && !!namedChild(paragraphPropertiesNodeOf(first), 'sectPr');
  }
  if (op.op === 'joinIntoTable') {
    const paragraph = findNode(part, op.paragraphId);
    return (
      paragraph?.kind === 'paragraph' &&
      !!namedChild(paragraphPropertiesNodeOf(paragraph), 'sectPr')
    );
  }
  if (op.op === 'deleteBlock') {
    const block = findNode(part, op.blockId);
    return block !== null && block !== undefined && holdsSectionProperties(block);
  }
  // In suggesting mode a join can take back the author's own suggested mark.
  if (op.op === 'proposeParagraphMerge' || op.op === 'setParagraphMarkRevision') {
    let mark: OoxmlNode | null | undefined = findNode(part, op.paragraphId);
    if (op.op === 'proposeParagraphMerge') {
      const siblings = parentNodeOf(part, op.paragraphId)?.children ?? [];
      mark = siblings[siblings.findIndex((child) => child.id === op.paragraphId) - 1];
    } else if (op.kind === 'ins') return false;
    return mark?.kind === 'paragraph' && holdsSectionProperties(mark);
  }
  // Revision resolution and the ops that remove blocks without naming each one (a locked
  // control, a story replacement, a table of contents) can take a paragraph mark with them.
  return RESOLUTION_OPS.has(op.op) || CONTENT_REMOVING_OPS.has(op.op);
}

function referencesOf(sectPr: OoxmlElement): readonly OoxmlNode[] {
  return sectPr.children.filter(
    (child) => child.kind !== 'textValue' && REFERENCE_NAMES.has(child.localName)
  );
}

const entriesOf = (sections: SectionNodes): SectionEntry[] =>
  sections.map((node) => node ?? IMPLICIT_LAST);

const keyOf = (entry: SectionEntry): string | symbol =>
  entry === IMPLICIT_LAST ? IMPLICIT_LAST : entry.id;

/**
 * A body-level `w:sectPr` that holds only `references`, for an implicit last section. Its id is
 * derived from the removed section's, so two participants who remove the same break at once write
 * the same node. It is a NEW id, not the removed node's own: peers would read a reused id as the
 * old `w:sectPr` moving, and keep the removed section's page setup with it.
 */
function mintedBodySection(id: string, references: readonly OoxmlNode[]): OoxmlNode {
  return {
    id,
    kind: 'generic',
    namespaceUri: WML_NAMESPACE_URI,
    localName: 'sectPr',
    prefix: 'w',
    namespaceBindings: [],
    attributes: [],
    children: references,
  } as unknown as OoxmlNode;
}

/**
 * `after` with the removed sections' header and footer references moved to the section that
 * follows them, when that section had none of its own. Returns `after` itself when nothing moves,
 * and null when an insertion failed.
 *
 * Several removed breaks in a row compose as one removal after another: each removed section
 * passes on its own references, or the ones it received, to the next. `sections` are the
 * section nodes from before the edit.
 */
function carryRemovedSectionReferences(
  sections: SectionNodes,
  after: OoxmlPart,
  options?: EditOptions
): OoxmlPart | null {
  const previous = entriesOf(sections);
  const current = entriesOf(collectSectionPropertyNodes(after.root));
  if (current.length >= previous.length) return after;
  const kept = new Map<string | symbol, SectionEntry>(
    current.map((entry) => [keyOf(entry), entry])
  );
  const known = new Set(previous.map(keyOf));
  // A section the edit minted or rebuilt has no "before" to compare, so the diff cannot say
  // which section followed which. Leave such a result as the edit made it.
  if (current.some((entry) => !known.has(keyOf(entry)))) return after;

  const moves: Array<{ target: SectionEntry; from: string; references: readonly OoxmlNode[] }> = [];
  let pending: { from: string; references: readonly OoxmlNode[] } | null = null;
  for (const entry of previous) {
    const survivor = kept.get(keyOf(entry));
    if (!survivor) {
      if (entry === IMPLICIT_LAST) continue;
      const own = referencesOf(entry);
      if (own.length > 0) pending = { from: entry.id, references: own };
      continue;
    }
    const hasOwn = survivor !== IMPLICIT_LAST && referencesOf(survivor).length > 0;
    if (pending && !hasOwn) moves.push({ target: survivor, ...pending });
    pending = null;
  }
  if (moves.length === 0) return after;

  let part = after;
  for (const { target, from, references } of moves) {
    // The references MOVE, keeping their node ids, as the runs and the section properties of a
    // join do. Two participants who remove the same break at once then place the same nodes,
    // and the replicas converge on one set instead of two. `EG_HdrFtrReferences` opens
    // `CT_SectPr`, and the target has no reference yet, so they go first. An implicit last
    // section gets a body-level `w:sectPr` of its own, as the body's last child.
    const body = target === IMPLICIT_LAST ? bodyNodeOf(part) : null;
    const inserted =
      target === IMPLICIT_LAST
        ? body && body.kind !== 'textValue'
          ? insertChildren(
              part,
              body.id,
              body.children.length,
              [mintedBodySection(`${from}:body-sectPr`, references)],
              options
            )
          : null
        : insertChildren(part, target.id, 0, references, options);
    if (!inserted?.ok) return null;
    part = inserted.part;
  }
  return part;
}

/**
 * The op's result, with what a removed section break leaves to the following section: the
 * header and footer references it would strand, and, for a suggested break, the way that
 * section started before it (`suggested-section-break.ts`). Rejects the op when either move
 * fails, so no edit commits that drops the headers and footers its pages showed.
 *
 * `mayRemoveBreak` is {@link mayRemoveSectionBreak} of `before`, read BEFORE the op ran: the op
 * moves the part's lookup index to its result, so a lookup in `before` afterwards walks the
 * whole part again, once per op of a long delete.
 */
export function withRemovedSectionReferences(
  before: OoxmlPart,
  mayRemoveBreak: boolean,
  result: TreeOpResult,
  options?: EditOptions
): TreeOpResult {
  if (!result.ok || !mayRemoveBreak) return result;
  // One list for both steps: collecting it reads the whole body.
  const sections = collectSectionPropertyNodes(before.root);
  if (sections.length < 2) return result;
  const started = restoreSuggestedStarts(before, sections, result.part, options);
  if (started === null) {
    return { ok: false, reason: 'tree-invariant', detail: 'section start not restored' };
  }
  const carried = carryRemovedSectionReferences(sections, started, options);
  if (carried === null) {
    return { ok: false, reason: 'tree-invariant', detail: 'section references not carried' };
  }
  if (carried === result.part) return result;
  return { ...result, part: carried, effect: { ...result.effect, impact: 'flow-structural' } };
}
