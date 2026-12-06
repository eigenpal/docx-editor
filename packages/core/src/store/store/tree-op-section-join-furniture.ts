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
// references, and a variant it omitted inherits from the section that now comes before it. This
// is the observed behavior of other DOCX applications, which this module reproduces; it does not
// add a rule of its own.
//
// The test is a before/after diff of the body's section properties, so every edit that removes a
// break gets it: Delete in front of the break, a range deletion across it, a join into a table,
// and accepting or rejecting a revision. The references move in the same op, so undo puts them
// back with the edit and collaboration peers receive them as ordinary node changes.

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { collectSectionPropertyNodes } from '../package/hf-references.ts';
import { findNode, insertChildren } from '../package/ooxml-edit.ts';
import type { EditOptions } from '../package/ooxml-edit.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';
import { namedChild, paragraphPropertiesNodeOf } from './tree-op-nodes.ts';

const REFERENCE_NAMES: ReadonlySet<string> = new Set(['headerReference', 'footerReference']);

/** Revision resolution can delete a paragraph mark, and with it a section break. */
const RESOLUTION_OPS: ReadonlySet<string> = new Set([
  'acceptRevision',
  'rejectRevision',
  'acceptAllRevisions',
  'rejectAllRevisions',
]);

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
function mayRemoveSectionBreak(part: OoxmlPart, op: TreeDocOp): boolean {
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
  return RESOLUTION_OPS.has(op.op);
}

function referencesOf(sectPr: OoxmlElement): readonly OoxmlNode[] {
  return sectPr.children.filter(
    (child) => child.kind !== 'textValue' && REFERENCE_NAMES.has(child.localName)
  );
}

function sectionsOf(part: OoxmlPart): OoxmlElement[] {
  return collectSectionPropertyNodes(part.root).filter(
    (node): node is OoxmlElement => node !== null
  );
}

/**
 * `after` with the removed sections' header and footer references moved to the section that
 * follows them, when that section had none of its own. Returns `after` itself when nothing moves,
 * and null when an insertion failed.
 *
 * Several removed breaks in a row compose as one removal after another: each removed section
 * passes on its own references, or the ones it received, to the next.
 */
export function carryRemovedSectionReferences(
  before: OoxmlPart,
  after: OoxmlPart,
  options?: EditOptions
): OoxmlPart | null {
  const previous = sectionsOf(before);
  if (previous.length < 2) return after;
  const current = sectionsOf(after);
  if (current.length >= previous.length) return after;
  const kept = new Map(current.map((sectPr) => [sectPr.id, sectPr]));
  const known = new Set(previous.map((sectPr) => sectPr.id));
  // A section the edit minted or rebuilt has no "before" to compare, so the diff cannot say
  // which section followed which. Leave such a result as the edit made it.
  if (current.some((sectPr) => !known.has(sectPr.id))) return after;

  const moves = new Map<string, readonly OoxmlNode[]>();
  let pending: readonly OoxmlNode[] = [];
  for (const sectPr of previous) {
    const survivor = kept.get(sectPr.id);
    if (!survivor) {
      const own = referencesOf(sectPr);
      if (own.length > 0) pending = own;
      continue;
    }
    if (pending.length > 0 && referencesOf(survivor).length === 0) moves.set(survivor.id, pending);
    pending = [];
  }
  if (moves.size === 0) return after;

  let part = after;
  for (const [sectPrId, references] of moves) {
    // The references MOVE, keeping their node ids, as the runs and the section properties of a
    // join do. Two participants who remove the same break at once then place the same nodes,
    // and the replicas converge on one set instead of two. `EG_HdrFtrReferences` opens
    // `CT_SectPr`, and the target has no reference yet, so they go first.
    const inserted = insertChildren(part, sectPrId, 0, references, options);
    if (!inserted.ok) return null;
    part = inserted.part;
  }
  return part;
}

/**
 * The op's result, with the header and footer references a removed section break would strand
 * moved to the following section. Rejects the op when that move fails, so no edit commits that
 * drops the headers and footers its pages showed.
 */
export function withRemovedSectionReferences(
  before: OoxmlPart,
  op: TreeDocOp,
  result: TreeOpResult,
  options?: EditOptions
): TreeOpResult {
  if (!result.ok || !mayRemoveSectionBreak(before, op)) return result;
  const carried = carryRemovedSectionReferences(before, result.part, options);
  if (carried === null) {
    return { ok: false, reason: 'tree-invariant', detail: 'section references not carried' };
  }
  if (carried === result.part) return result;
  return { ...result, part: carried, effect: { ...result.effect, impact: 'flow-structural' } };
}
