// Merged text that starts in a fixed row and can grow the last row of its merge.
//
// An exact row (`w:trHeight`, `CT_Height`, ECMA-376 Part 1 §17.4.80; `ST_HeightRule` `exact`,
// §17.18.37) keeps its height. Text merged down from it (`w:vMerge`, `CT_VMerge`, §17.4.84)
// grows the last row of the merge instead, unless that row is exact too. The merge plan does
// this (`table-vmerge-heights.ts`). A nested table that lays such a merge out without the plan
// must do it here, or it measures the table too short or hides the text below the fixed row.

import { measureRowHeight, type TableFlowDeps } from './semantic-table-layout.ts';
import type {
  SemanticTableCell,
  SemanticTableRow,
  SemanticTableStructure,
} from './semantic-table.ts';
import { resolveVMergeSpans } from './table-vmerge.ts';
import {
  soloHeadRow,
  type RowVMergeLayoutOptions,
  type VMergeSpan,
} from './table-vmerge-heights.ts';

interface FixedHead {
  readonly cell: SemanticTableCell;
  readonly endRow: number;
}

/** The merges headed in each exact row whose last row can grow, by head row index. */
export type FixedMergeHeads = ReadonlyMap<number, readonly FixedHead[]>;

/** {@link FixedMergeHeads} of a table, or `null` when it has none. */
export function fixedMergeHeads(rows: readonly SemanticTableRow[]): FixedMergeHeads | null {
  if (!rows.some((r) => r.height.rule === 'exact' && r.cells.some((c) => c.headsVerticalMerge)))
    return null;
  const spans = resolveVMergeSpans(rows);
  const heads = new Map<number, FixedHead[]>();
  for (const [index, row] of rows.entries()) {
    if (row.height.rule !== 'exact') continue;
    for (const cell of row.cells) {
      const endRow = index + (spans.get(cell.id) ?? 1) - 1;
      if (endRow === index || rows[endRow]!.height.rule === 'exact') continue;
      const known = heads.get(index);
      if (known) known.push({ cell, endRow });
      else heads.set(index, [{ cell, endRow }]);
    }
  }
  return heads.size > 0 ? heads : null;
}

/**
 * The rows and their merge growth for a pass that does not plan merges
 * (`TableFlowDeps.measuringOnly`). In such a pass a merged cell sizes its own row, which is
 * never shorter than the placed merge, but an exact row does not take that height.
 *
 * Each head is measured once, on its own. `structure` holds the exact rows without that text,
 * which cannot change their height. A nest of such tables then adds up its cost and does not
 * multiply it. Call `optionsAt` once for each row, from the top.
 */
export function fixedMergeGrowth(
  heads: FixedMergeHeads,
  structure: SemanticTableStructure,
  left: number,
  depth: number
): {
  readonly structure: SemanticTableStructure;
  optionsAt(
    rowIndex: number,
    y: number,
    rowDeps: TableFlowDeps
  ): RowVMergeLayoutOptions | undefined;
} {
  /** For each last row, the bottom that the merges ending there need. */
  const bottomAt = new Map<number, number>();
  const rows = structure.rows.map((row, index) => {
    const measured = new Set(heads.get(index)?.map(({ cell }) => cell));
    if (measured.size === 0) return row;
    const cells = row.cells.map((cell) => (measured.has(cell) ? { ...cell, blocks: [] } : cell));
    return { ...row, cells };
  });
  return {
    structure: { ...structure, rows },
    optionsAt(rowIndex, y, rowDeps) {
      const row = structure.rows[rowIndex]!;
      for (const { cell, endRow } of heads.get(rowIndex) ?? []) {
        const height = measureRowHeight(
          soloHeadRow(row, cell),
          structure.columnWidthsPt,
          left,
          depth,
          rowDeps,
          structure.cellSpacingPt,
          undefined,
          y
        );
        bottomAt.set(endRow, Math.max(bottomAt.get(endRow) ?? 0, y + height));
      }
      const bottom = bottomAt.get(rowIndex);
      return bottom === undefined ? undefined : { heightFloorPt: bottom - y };
    },
  };
}

/**
 * Options that place the exact row at `rowIndex` with its merged text in the rows below it, when
 * the merge itself does not fit above `maxBottom`. The table can then break after that text,
 * between the rows of the merge, as a top-level table does. The exact row keeps its height
 * (`ST_HeightRule`, §17.18.37), and the text needs no room on the next page.
 *
 * `undefined` when the exact row does not fit whole above `maxBottom`, or when the text of a merge
 * does not end in it or in covered rows that fit. A covered row that heads another merge can move
 * by itself, so it does not count.
 * `measureBelow` measures a covered row, which does not open the fragment as the head row can.
 */
export function fixedHeadTextAbove(
  rows: readonly SemanticTableRow[],
  rowIndex: number,
  spans: readonly VMergeSpan[],
  y: number,
  maxBottom: number,
  measure: (row: SemanticTableRow) => number,
  measureBelow: (row: SemanticTableRow) => number
): RowVMergeLayoutOptions | undefined {
  const row = rows[rowIndex]!;
  if (row.height.rule !== 'exact' || spans.length === 0) return undefined;
  const heights = new Map<string, number>();
  // The shortest merge bounds the rows that every head can use.
  const endRow = Math.min(...spans.map((span) => span.endRow));
  let tallest = 0;
  for (const cell of row.cells) {
    if (!spans.some((span) => span.headCellId === cell.id)) continue;
    const height = measure(soloHeadRow(row, cell));
    heights.set(cell.id, height);
    tallest = Math.max(tallest, height);
  }
  let covered = measure(row);
  if (y + Math.max(tallest, covered) > maxBottom + 0.001) return undefined;
  for (let index = rowIndex + 1; covered < tallest - 0.001; index++) {
    if (index > endRow || rows[index]!.cells.some((cell) => cell.headsVerticalMerge))
      return undefined;
    covered += measureBelow(rows[index]!);
    if (y + covered > maxBottom + 0.001) return undefined;
  }
  return { detachedSpanHeightPtByCellId: heights };
}
