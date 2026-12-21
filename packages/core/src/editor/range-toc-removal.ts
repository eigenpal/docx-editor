// A range deletion that covers a whole table of contents removes the table of contents.
//
// A TOC field (`w:fldChar`, ECMA-376 Part 1, 17.16.18; the TOC field, 17.16.5.68) spans
// paragraphs, and its markers take no offsets. Text deletions and joins inside it cannot
// remove the field, and the TOC write guard refuses them (`surface-toc-ranges.ts`). So a
// deletion that covers every paragraph the reader can select in a TOC removes it with
// `removeToc`, which takes the field, or the content control (`w:sdt`, 17.5.2.29) it fills.
// The rest of the range is then planned against the part without the TOC, and it deletes the
// text that shared a paragraph with the field.

import { applyTreeOp, paragraphOffsetIndex } from '@docx-editor.dev/core/store';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import { indexPositions } from '../layout/document-order.ts';
import { FieldResultsModeMemo } from '../store/package/field-result-mode.ts';
import { paragraphModelTextOf } from '../store/store/paragraph-model-text.ts';
import { createRecentRootCache } from '../store/store/recent-root-cache.ts';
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

// A store edit can move the node index off an immutable root. On Undo,
// each temporary part after a w:sdt removal (CT_SdtBlock, ECMA-376 Part 1
// §17.5.2.29) would rebuild a complete index just to find a few w:p nodes
// (CT_P, §17.3.1.22) or prove their absence. Keep the exact answers for
// two editors and their adjacent history steps. A miss always uses findNode.
interface TocReads {
  readonly nodes: WeakMap<OoxmlPart, Map<string, OoxmlNode | null>>;
  remaining: number;
}
const recentReads = createRecentRootCache<TocReads>(4);

function nodeReader(source: OoxmlPart) {
  let reads = recentReads.get(source);
  if (!reads) {
    reads = { nodes: new WeakMap(), remaining: 512 };
    recentReads.set(source, reads);
  }
  const state = reads;
  return (part: OoxmlPart, id: string) => {
    let byId = state.nodes.get(part);
    const known = byId?.get(id);
    if (known !== undefined) return known;
    const node = findNode(part, id);
    if (state.remaining > 0) {
      if (!byId) state.nodes.set(part, (byId = new Map()));
      byId.set(id, node);
      state.remaining--;
    }
    return node;
  };
}

// A validated removal belongs to its exact input part and field view.
// Always check coverage, surviving text, and reading order for this range.
const removals = new FieldResultsModeMemo<OoxmlPart, Map<string, OoxmlPart | null>>();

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
  covered: Pick<ReadonlySet<string>, 'has'>,
  order: readonly string[],
  excluded?: ReadonlySet<string>
): CoveredTocRemoval | null {
  const tocs = detectBodyTocs(part);
  if (tocs.length === 0) return null;
  const positions = indexPositions(order);
  const known = (id: string) => positions.has(id) && !excluded?.has(id);
  const nodeAt = nodeReader(part);
  const ops: TreeDocOp[] = [];
  const touched = new Set<string>();
  let current = part;
  for (const toc of tocs) {
    const control = toc.contentControlId ? nodeAt(current, toc.contentControlId) : null;
    const ids = new Set([
      toc.beginParagraphId,
      ...toc.resultParagraphIds,
      toc.endParagraphId,
      ...(control ? paragraphIdsUnder(control) : []),
    ]);
    const selectable = [...ids].filter(known);
    if (selectable.length === 0 || !selectable.every((id) => covered.has(id))) continue;
    const op: TreeDocOp = { op: 'removeToc', tocId: toc.id };
    const removed = partWithoutToc(current, toc.id);
    if (!removed) continue;
    // A TOC paragraph that stays holds the text around the field, which the range covers. The
    // rest of the plan can delete it only in a paragraph of the reading order.
    const kept = [...ids].map((id) => nodeAt(removed, id)).filter((node) => !!node);
    if (
      kept.some(
        (node) =>
          node.kind !== 'paragraph' || (paragraphOffsetIndex(node).length > 0 && !known(node.id))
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
    const node = nodeAt(current, id);
    if (node) kept.set(id, node.kind === 'paragraph' ? paragraphModelTextOf(node) : '');
    else deleted.add(id);
  }
  return { ops, part: current, deleted, kept };
}

/**
 * The range left after covered TOCs go: each end moves off a removed paragraph to the nearest
 * paragraph that stays inside the range. A range that held only the TOCs collapses beside
 * them. Null when no paragraph stays in the document to hold the caret.
 */
export function rangeAfterTocRemoval(
  order: readonly string[],
  firstIndex: number,
  lastIndex: number,
  from: SemanticPosition,
  to: SemanticPosition,
  tocs: CoveredTocRemoval,
  textOf: (paragraphId: string) => string,
  excluded?: ReadonlySet<string>
): { from: SemanticPosition; to: SemanticPosition; collapsed: boolean } | null {
  const stays = (index: number) => {
    const id = order[index]!;
    return !tocs.deleted.has(id) && !excluded?.has(id);
  };
  const textAfter = (id: string) => (tocs.kept.get(id) ?? textOf(id)).length;
  let first = firstIndex;
  while (first <= lastIndex && !stays(first)) first += 1;
  let last = lastIndex;
  while (last >= first && !stays(last)) last -= 1;
  if (first > last) {
    // Only TOC paragraphs were in the range: the caret goes to the next paragraph, else the
    // one before.
    let next = lastIndex + 1;
    while (next < order.length && !stays(next)) next += 1;
    if (next < order.length) {
      const at = { paragraphId: order[next]!, offset: 0 };
      return { from: at, to: at, collapsed: true };
    }
    let previous = firstIndex - 1;
    while (previous >= 0 && !stays(previous)) previous -= 1;
    if (previous < 0) return null;
    const id = order[previous]!;
    const at = { paragraphId: id, offset: textAfter(id) };
    return { from: at, to: at, collapsed: true };
  }
  const start = first === firstIndex ? from : { paragraphId: order[first]!, offset: 0 };
  const lastId = order[last]!;
  const end =
    last === lastIndex && !tocs.kept.has(lastId)
      ? to
      : { paragraphId: lastId, offset: textAfter(lastId) };
  const collapsed = start.paragraphId === end.paragraphId && start.offset === end.offset;
  return { from: start, to: end, collapsed };
}
