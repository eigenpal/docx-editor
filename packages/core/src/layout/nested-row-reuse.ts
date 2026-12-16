// An unchanged nested w:tr (CT_Row, §17.4.78) in a fixed table
// (w:tblLayout, CT_TblLayoutType, §17.4.52) can be measured and placed
// repeatedly while a containing row splits. Keep complete rows only.
import type { SemanticTableRow } from './semantic-table.ts';
import {
  layoutRowFragment,
  type LayoutRowBoundedResult,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import { ordinaryDrawingParagraph } from './table-ordinary-paragraph.ts';
import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
import { inlineCellParagraph, stampRowProbe } from './table-row-probe-reuse.ts';
import type { RowVMergeLayoutOptions } from './table-vmerge-heights.ts';

// A page cut can change the first row's top rule (w:tcBorders,
// CT_TcBorders, §17.4.66) and its minimum height (w:trHeight, CT_Height,
// §17.4.80). Keep only scalar overrides for this row, never a parent map.
type EdgeInputs = readonly (number | string | null | undefined)[];
function edges(row: SemanticTableRow, deps: TableFlowDeps): EdgeInputs | undefined {
  // w:contextualSpacing (CT_OnOff, §17.3.1.9) distinguishes an absent
  // lead from a preceding block with an unknown style.
  const lead = deps.tableTopLeads?.get(row.id);
  const insets = deps.cellContentInsets;
  const minimum = deps.cellMinimumContentInsets;
  let values: (number | string | null | undefined)[] | undefined = lead ? [lead.style] : undefined;
  if (!insets && !minimum) return values;
  for (let i = 0; i < row.cells.length; i++) {
    const id = row.cells[i]!.id;
    const box = insets?.get(id);
    const floor = minimum?.get(id);
    if (box || floor)
      (values ??= []).push(
        i,
        box?.top,
        box?.right,
        box?.bottom,
        box?.left,
        floor?.top,
        floor?.bottom
      );
  }
  return values;
}

function sameEdges(a: EdgeInputs | undefined, b: EdgeInputs | undefined): boolean {
  return a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])));
}

interface Measured {
  readonly edges: EdgeInputs | undefined;
  readonly scope: string;
  readonly cols: readonly number[];
  readonly left: number;
  readonly top: number;
  readonly start: boolean;
  readonly depth: number;
  readonly merge: RowVMergeLayoutOptions | undefined;
  readonly result: LayoutRowBoundedResult;
  readonly keys: readonly string[];
}

// A nested w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) near a page cut
// can have four origins (height, merge and both sides of the cut) in
// each of two passes. Keep both sets. Still match each scope exactly.
const MAX_ORIGINS = 8;
const rows = new WeakMap<SemanticTableRow, Measured[]>();

function plain(row: SemanticTableRow, deps: TableFlowDeps): boolean {
  return (
    !row.isHeader &&
    !deps.opensTableBreak &&
    !deps.keepLinesOpening &&
    deps.exactOpeningExtension?.row !== row &&
    deps.exactTerminalBorder?.row !== row &&
    !deps.pageExclusionZones?.().length &&
    row.cells.every(
      (c) =>
        c.textDirection === 'horizontal' &&
        c.blocks.every(
          (p) =>
            deps.documentFirstParagraphId !== p.id &&
            inlineCellParagraph(p) &&
            // The verified scope includes the exact resolved list map.
            // A change to w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19)
            // also replaces the row. Keep the drawing and field exclusions.
            ordinaryDrawingParagraph(p)
        )
    )
  );
}

// w:vMerge (CT_VMerge, §17.4.84) assigns a height and a clip across
// several rows. The same row can be probed with and without that plan.
function sameSpan(
  row: SemanticTableRow,
  a: RowVMergeLayoutOptions | undefined,
  b: RowVMergeLayoutOptions | undefined
) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.heightFloorPt === b.heightFloorPt &&
      a.coveredFromAbove === b.coveredFromAbove &&
      row.cells.every(
        (c) =>
          a.detachedSpanHeightPtByCellId?.get(c.id) === b.detachedSpanHeightPtByCellId?.get(c.id) &&
          a.clippedSpanCellIds?.has(c.id) === b.clippedSpanCellIds?.has(c.id)
      ))
  );
}

export function placeNestedRow(
  row: SemanticTableRow,
  cols: readonly number[],
  left: number,
  top: number,
  isHeaderRepeat: boolean,
  depth: number,
  deps: TableFlowDeps,
  spacing = 0,
  merge?: RowVMergeLayoutOptions,
  heightOnly = false
) {
  const scope = deps.nestedRowScope;
  const peek = readOnlyBreakCache(deps.cache);
  if (
    !scope ||
    !deps.parentTableFixed ||
    !peek ||
    !deps.cache ||
    spacing ||
    isHeaderRepeat ||
    !plain(row, deps)
  )
    return layoutRowFragment(row, cols, left, top, isHeaderRepeat, depth, deps, spacing, merge);
  const start = !!deps.rowAtPageStart;
  const edgeInputs = edges(row, deps);
  const entries = rows.get(row) ?? [];
  const cached = entries.find(
    (r) =>
      r.scope === scope &&
      r.left === left &&
      r.top === top &&
      r.start === start &&
      r.depth === depth &&
      sameEdges(r.edges, edgeInputs) &&
      (r.cols === cols ||
        (r.cols.length === cols.length && r.cols.every((v, i) => v === cols[i]))) &&
      sameSpan(row, r.merge, merge)
  );
  // An evicted break needs to be measured again. Never change the cache's
  // usage order on a failed lookup. Replay successful reads for retention.
  if (cached && cached.keys.every((key) => peek.get(key) !== undefined)) {
    for (const key of cached.keys) {
      deps.onCellBreakKey?.(key);
      if (deps.cache !== peek) deps.cache.get(key);
    }
    // A height probe owns a throwaway line counter. Only a caller that
    // uses the placed records needs to assign new ids.
    return heightOnly ? cached.result : stampRowProbe(cached.result, deps);
  }
  const keys: string[] = [];
  const result = layoutRowFragment(
    row,
    cols,
    left,
    top,
    isHeaderRepeat,
    depth,
    {
      ...deps,
      onCellBreakKey: (key) => {
        keys.push(key);
        deps.onCellBreakKey?.(key);
      },
    },
    spacing,
    merge
  );
  if (!result.remainder) {
    const item = { edges: edgeInputs, scope, cols, left, top, start, depth, merge, result, keys };
    if (cached) entries.splice(entries.indexOf(cached), 1);
    if (entries.length === MAX_ORIGINS) entries.pop();
    entries.unshift(item);
    rows.set(row, entries);
  }
  return result;
}
