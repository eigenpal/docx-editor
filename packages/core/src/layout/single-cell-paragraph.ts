// A floating table can measure, paginate and place the same row several times.
// Keep an ordinary one-line w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) in
// a w:tc (CT_Tc, §17.4.65) only while its measured line remains in the cache.
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { rowsClearOutOfCellFloats } from './cell-anchor-layout.ts';
import { cellBreakKeyPartsMatch } from './cell-break-key.ts';
import { memoizedCellParagraphBreakInputs } from './cell-paragraph-inputs.ts';
import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
import type { PendingLine } from './pending-line.ts';
import type { ParagraphFragmentRecord } from './semantic-records.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import type { ParagraphLayoutInputs } from './style-cascade.ts';
import type { CellParagraphPlacementOptions } from './table-cell-paragraph-options.ts';
import { ordinaryTableParagraph } from './table-ordinary-paragraph.ts';
import { matchingCellLine, withLines } from './table-row-geometry-reuse.ts';
import { cellParagraphFirstTop } from './table-row-vertical.ts';

const lastKey = new WeakMap<OoxmlElement, string>();
const placements = new WeakMap<
  readonly PendingLine[],
  {
    readonly fragment: ParagraphFragmentRecord;
    readonly originX: number;
  }
>();

export function singleCellParagraph(
  options: CellParagraphPlacementOptions | undefined
): options is CellParagraphPlacementOptions {
  return !!(
    options?.inTableCell &&
    options.firstInCell &&
    options.lastInCell &&
    options.includeAfter !== false &&
    options.includeBottomBorder !== false &&
    !options.lineStart &&
    !options.startOffset &&
    !options.fragmentIndex &&
    !options.heldBreak &&
    !options.anchorDisplacement &&
    !options.hideEndMark &&
    !options.collapseHeight
  );
}

export function rememberSingleCellParagraph(
  paragraph: OoxmlElement,
  fragment: ParagraphFragmentRecord,
  lines: readonly PendingLine[],
  key: string,
  originX: number
): void {
  if (lines.length !== 1 || !ordinaryTableParagraph(paragraph)) return;
  lastKey.set(paragraph, key);
  placements.set(lines, { fragment, originX });
}

/** An eviction, changed measurement input, or possible page cut takes the normal path. */
export function repeatSingleCellParagraph(
  paragraph: OoxmlElement,
  inputs: ParagraphLayoutInputs,
  originX: number,
  top: number,
  deps: TableFlowDeps,
  options: CellParagraphPlacementOptions
) {
  const key = lastKey.get(paragraph);
  if (!key || !deps.cache) return;
  const lines = readOnlyBreakCache(deps.cache)?.get(key);
  const placed = lines && placements.get(lines);
  if (!placed || placed.originX !== originX) return;
  const block = placed.fragment;
  const known = matchingCellLine(block, paragraph, inputs, deps);
  if (
    !known ||
    known.key !== key ||
    deps.pageExclusionZones?.().length ||
    !cellBreakKeyPartsMatch(
      paragraph,
      deps,
      true,
      options.cellEndMark === true,
      rowsClearOutOfCellFloats(deps, paragraph.id),
      known.parts
    ) ||
    known.properties !==
      memoizedCellParagraphBreakInputs(
        paragraph,
        inputs,
        deps.defaultTabStopPt,
        undefined,
        deps.hostedStory?.hostedListTokenForParagraph?.(paragraph) ?? '',
        deps.refFields?.tokenForParagraph(paragraph.id) ?? ''
      )?.properties
  )
    return;

  const line = block.lines[0]!;
  const { appliedBefore, topExtent, appliedAfter } = known.vertical;
  const y = cellParagraphFirstTop(top, appliedBefore, topExtent);
  // An empty line has no positioned spans. Other lines only replay in place.
  if (y !== line.box.y && line.spans.length) return;
  const bottom = y + line.box.height + appliedAfter;
  if (
    Math.max(bottom, options.cellEndMarkMinBottom ?? bottom) >
    (options.maxBottom ?? Infinity) + 0.001
  )
    return;
  deps.onCellBreakKey?.(key);
  deps.cache.get(key);
  const id = deps.nextLineId(paragraph.id, line.range.start, 0);
  let fragment = block;
  if (top !== block.box.y) {
    fragment = withLines(block, [{ ...line, id, box: { ...line.box, y } }]);
    fragment = { ...fragment, box: { ...block.box, y: top, height: bottom - top } };
  } else if (line.id !== id) {
    fragment = withLines(block, [{ ...line, id }]);
  }
  return {
    fragment,
    bottom,
    spaceAfter: deps.styleCascade?.fixedParagraphSpacing ? 0 : appliedAfter,
    nextLineIndex: 1,
    nextStartOffset: line.range.end,
    complete: true,
    fitted: true,
  };
}
