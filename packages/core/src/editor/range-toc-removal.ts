// A range deletion that covers a whole table of contents removes the table of contents.
//
// A TOC field (`w:fldChar`, ECMA-376 Part 1, 17.16.18; the TOC field, 17.16.5.68) spans
// paragraphs, and its markers take no offsets. Text deletions and joins inside it cannot
// remove the field, and the TOC write guard refuses them (`surface-toc-ranges.ts`). So a
// deletion that covers every paragraph the reader can select in a TOC removes it with
// `removeToc`, which takes the field, or the content control (`w:sdt`, 17.5.2.29) it fills.
// The rest of the range is then planned against the part without the TOC, and it deletes the
// text that shared a paragraph with the field.

import { applyTreeOp, paragraphOffsetIndex, paragraphTextOf } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import {
  validateOoxmlPartDelta,
  type OoxmlNode,
  type OoxmlPart,
} from '../store/package/ooxml-tree.ts';
import { detectBodyTocs } from '../store/package/toc-detect.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';

export interface CoveredTocRemoval {
  /** One `removeToc` op per covered TOC, in document order. */
  readonly ops: readonly TreeDocOp[];
  /** The part after the removals: the rest of the plan reads it. */
  readonly part: OoxmlPart;
  /** Paragraph ids that the removals take out of the tree. */
  readonly deleted: ReadonlySet<string>;
  /**
   * TOC paragraphs that stay, with their text after the removal: the text around the field,
   * or nothing (a paragraph kept for a section mark or a carried marker). The range covers
   * that text, so the rest of the plan deletes it.
   */
  readonly kept: ReadonlyMap<string, string>;
}

/** The removals made from each part, by TOC id. An entry goes with its part. */
const removals = new WeakMap<OoxmlPart, Map<string, OoxmlPart | null>>();

/**
 * The part after `removeToc`, or null when the store refuses the removal. One answer per part
 * and TOC: the answer does not depend on the range, and the write guard asks this for each
 * selection change while the reader drags or extends a selection over a TOC.
 *
 * The removal is checked against the part before it, as the commit checks a transaction
 * (`validateOoxmlPartDelta`): the part before it was checked when it was published, and the
 * removal shares every subtree it does not change. A check of the whole part cost as much as
 * the document is long, for each selection change.
 */
function partWithoutToc(part: OoxmlPart, tocId: string): OoxmlPart | null {
  let byToc = removals.get(part);
  if (!byToc) {
    byToc = new Map();
    removals.set(part, byToc);
  }
  const known = byToc.get(tocId);
  if (known !== undefined) return known;
  const applied = applyTreeOp(part, { op: 'removeToc', tocId }, { deferValidation: true });
  const result = applied.ok && validateOoxmlPartDelta(part, applied.part).ok ? applied.part : null;
  byToc.set(tocId, result);
  return result;
}

function paragraphIdsUnder(node: OoxmlNode, out: string[] = []): string[] {
  if (node.kind === 'textValue') return out;
  if (node.kind === 'paragraph') out.push(node.id);
  for (const child of node.children) paragraphIdsUnder(child, out);
  return out;
}

/**
 * The `removeToc` ops for the body TOCs whose every selectable paragraph the range covers,
 * or null when there is none. A removal that the store refuses, or that keeps text in a
 * paragraph, is skipped: the plan then stays the text deletion that the guard judges.
 */
export function coveredTocRemoval(
  part: OoxmlPart,
  covered: ReadonlySet<string>,
  order: readonly string[]
): CoveredTocRemoval | null {
  const tocs = detectBodyTocs(part);
  if (tocs.length === 0) return null;
  const known = new Set(order);
  const ops: TreeDocOp[] = [];
  const touched = new Set<string>();
  let current = part;
  for (const toc of tocs) {
    const control = toc.contentControlId ? findNode(current, toc.contentControlId) : null;
    const ids = new Set([
      toc.beginParagraphId,
      ...toc.resultParagraphIds,
      toc.endParagraphId,
      ...(control ? paragraphIdsUnder(control) : []),
    ]);
    const selectable = [...ids].filter((id) => known.has(id));
    if (selectable.length === 0 || !selectable.every((id) => covered.has(id))) continue;
    const op: TreeDocOp = { op: 'removeToc', tocId: toc.id };
    const removed = partWithoutToc(current, toc.id);
    if (!removed) continue;
    // A TOC paragraph that stays holds the text around the field, which the range covers. The
    // rest of the plan can delete it only in a paragraph of the reading order.
    const kept = [...ids].map((id) => findNode(removed, id)).filter((node) => !!node);
    if (
      kept.some(
        (node) =>
          node.kind !== 'paragraph' ||
          (paragraphOffsetIndex(node).length > 0 && !known.has(node.id))
      )
    )
      continue;
    current = removed;
    ops.push(op);
    for (const id of ids) touched.add(id);
  }
  if (ops.length === 0) return null;
  const deleted = new Set<string>();
  const kept = new Map<string, string>();
  for (const id of touched) {
    if (findNode(current, id)) kept.set(id, paragraphTextOf(current, id) ?? '');
    else deleted.add(id);
  }
  return { ops, part: current, deleted, kept };
}
