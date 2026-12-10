// The vertical-merge height plan for one table, probed by ordinary row layout.

import { measureRowHeight, type TableFlowDeps } from './semantic-table-layout.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { firstRowContentDeps } from './table-fragment-content-insets.ts';
import { planTableVMergeHeights, type VMergeRowHeights } from './table-vmerge-heights.ts';

/**
 * The vMerge plan for one table, probed by row layout. `rows` narrows it to the rows the
 * caller actually places — the paginator plans over the BODY rows, so a merge is never
 * planned against a repeated header copy.
 */
export const vMergePlanFor = (
  structure: SemanticTableStructure,
  left: number | (() => number),
  depth: number,
  deps: TableFlowDeps,
  rows?: readonly SemanticTableRow[],
  isFragmentFirstRow?: (row: SemanticTableRow) => boolean
): VMergeRowHeights | null => {
  // A merge head (`w:vMerge`, CT_VMerge, §17.4.84) is probed alone, but a fragment's first row
  // moves every cell down by the row's widest top rule (`w:tcBorders`, CT_TcBorders, §17.4.66),
  // so its opening insets come from the whole authored row.
  const authoredById = new Map((rows ?? structure.rows).map((row) => [row.id, row]));
  const authoredRow = (row: SemanticTableRow): SemanticTableRow => authoredById.get(row.id) ?? row;
  return deps.measuringOnly === true
    ? null
    : planTableVMergeHeights(
        rows ? { ...structure, rows } : structure,
        left,
        depth,
        deps,
        (row, cols, atLeft, atDepth, rowDeps, spacing, merge, top) =>
          measureRowHeight(
            row,
            cols,
            atLeft,
            atDepth,
            isFragmentFirstRow?.(row)
              ? firstRowContentDeps(structure, authoredRow(row), rowDeps)
              : rowDeps,
            spacing,
            merge,
            top
          ),
        isFragmentFirstRow
          ? (row) => (isFragmentFirstRow(row) ? 'outer-top' : 'shared-top')
          : undefined
      );
};
