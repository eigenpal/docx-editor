// The vertical-merge height plan for one table, probed by ordinary row layout.

import { measureRowHeight, type TableFlowDeps } from './semantic-table-layout.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { firstRowContentDeps } from './table-fragment-content-insets.ts';
import { planTableVMergeHeights, type VMergeRowHeights } from './table-vmerge-heights.ts';

/**
 * The authored row a probe row stands for. The plan measures a merged head alone in a copy of
 * its row (`soloHeadRow`, same id). A fragment's first row takes the widest top border of ALL
 * its cells as one content band (`firstRowContentDeps`), so the head's inset must come from
 * the whole row. From the head alone, a `w:tcBorders` (§17.4.66, `CT_TcBorders`) `w:top`
 * (§17.4.74, `CT_Border`) of `nil` beside a bordered neighbor under-measures the merge
 * (§17.4.84 `w:vMerge`, `CT_VMerge`). The head then overflows its span by the band and hands
 * back a remainder, which breaks the page after the head row although the rows fit.
 */
function authoredRowOf(rows: readonly SemanticTableRow[], row: SemanticTableRow): SemanticTableRow {
  if (rows.includes(row)) return row;
  return rows.find((candidate) => candidate.id === row.id) ?? row;
}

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
): VMergeRowHeights | null =>
  deps.measuringOnly === true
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
              ? firstRowContentDeps(structure, authoredRowOf(rows ?? structure.rows, row), rowDeps)
              : rowDeps,
            spacing,
            merge,
            top
          ),
        isFragmentFirstRow
          ? (row) => (isFragmentFirstRow(row) ? 'outer-top' : 'shared-top')
          : undefined
      );
