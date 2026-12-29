// Row-local content clearance for authored row minima.
//
// A `w:trHeight` minimum belongs to each authored ROW, while a vertically merged head's
// content borders belong to its whole SPAN. Row-height resolution therefore needs an
// unmerged view of the clearance, which this module resolves alongside — never in place
// of — the ordinary content/paint grid, which must keep suppressing borders inside merges.

import type { SemanticTableCell, SemanticTableRow } from './semantic-table.ts';

/**
 * Row-minimum clearance for one repeated-header or body occurrence, keyed by cell id.
 *
 * Separate from a vMerge content span: a minimum belongs to the authored ROW, while a
 * merged head's content borders belong to its whole span.
 */
export type RowMinimumInsetMap = ReadonlyMap<
  string,
  { readonly top: number; readonly bottom: number }
>;
import type { TableBorderBox } from './table-borders.ts';
import { cellContentInsets } from './table-cell-geometry.ts';
import { withTableContentBorders } from './table-content-borders.ts';

/**
 * Whether the row asks for row-local clearance: it has an `atLeast` minimum, or only merge
 * heads (lone `restart` cells too), continuations, and `btLr` cells (which `waitsForRowHeight`
 * covers) hold it, so its first cell's end paragraph can set a floor (`unsizedRowFloorPt`).
 * This reads the authored merge; layout decides later whether each head is detached. A stamp
 * that layout does not use changes nothing.
 */
function takesRowMinimum(row: SemanticTableRow): boolean {
  if (row.height.rule === 'atLeast') return true;
  const heads = (cell: SemanticTableCell) =>
    cell.headsVerticalMerge === true || cell.restartsVerticalMerge === true;
  return (
    row.cells.some(heads) &&
    row.cells.every(
      (cell) => cell.vMergeContinue || heads(cell) || cell.textDirection !== 'horizontal'
    )
  );
}

/**
 * Stamps `minimumContentInsets` on the cells of every row that {@link takesRowMinimum},
 * resolved as if no cell in the table continued a vertical merge. Other rows, and tables
 * that pair no minimum with a merge, are returned by identity.
 */
export function withRowMinimumContentInsets(
  contentRows: readonly SemanticTableRow[],
  visualRows: readonly SemanticTableRow[],
  tableBorders: TableBorderBox,
  columns: number,
  collapsed: boolean
): readonly SemanticTableRow[] {
  if (!rowMinimumContentInsetsApply(visualRows)) return contentRows;
  return stampRowMinimumContentInsets(contentRows, visualRows, tableBorders, columns, collapsed);
}

/** Whether the table pairs a row minimum with a vertical merge, so minimums are stamped. */
export function rowMinimumContentInsetsApply(visualRows: readonly SemanticTableRow[]): boolean {
  return (
    visualRows.some(takesRowMinimum) &&
    visualRows.some((row) => row.cells.some((cell) => cell.vMergeContinue))
  );
}

/** {@link withRowMinimumContentInsets} for a table that pairs them, or a run of its rows. */
export function stampRowMinimumContentInsets(
  contentRows: readonly SemanticTableRow[],
  visualRows: readonly SemanticTableRow[],
  tableBorders: TableBorderBox,
  columns: number,
  collapsed: boolean
): readonly SemanticTableRow[] {
  const minimumRows = withTableContentBorders(
    visualRows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) => ({ ...cell, vMergeContinue: false })),
    })),
    tableBorders,
    columns,
    collapsed,
    visualRows
  );
  return contentRows.map((row, rowIndex) =>
    !takesRowMinimum(row)
      ? row
      : {
          ...row,
          cells: row.cells.map((cell, cellIndex) => {
            const local = minimumRows[rowIndex]!.cells[cellIndex]!;
            const insets = cellContentInsets(local, collapsed);
            return { ...cell, minimumContentInsets: { top: insets.top, bottom: insets.bottom } };
          }),
        }
  );
}

/**
 * Row height an authored `atLeast` minimum asks for, in points.
 *
 * The minimum is a CONTENT height, so it is padded by the row's largest top and bottom
 * clearance. A merged head's clearance belongs to its whole span, which is why the
 * row-local {@link withRowMinimumContentInsets} value wins over the flowed one when the
 * table pairs a minimum with a vertical merge.
 */
export function authoredRowMinimumFloorPt(
  atLeastHeightPt: number,
  flowed: readonly {
    readonly cell: SemanticTableCell;
    readonly insets: { readonly top: number; readonly bottom: number };
  }[],
  overrides?: ReadonlyMap<string, { readonly top: number; readonly bottom: number }>,
  /** The cell-spacing gap above the row's cells; `entry.insets` already include it. */
  rowGapPt = 0
): number {
  let top = 0;
  let bottom = 0;
  for (const entry of flowed) {
    const authored = overrides?.get(entry.cell.id) ?? entry.cell.minimumContentInsets;
    const insets = authored ? { ...authored, top: authored.top + rowGapPt } : entry.insets;
    top = Math.max(top, insets.top);
    bottom = Math.max(bottom, insets.bottom);
  }
  return atLeastHeightPt + top + bottom;
}
