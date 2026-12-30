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
import { soloHeadRow, type RowVMergeLayoutOptions } from './table-vmerge-heights.ts';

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
