import {
  cellSelectionBetween,
  placedCellsOf,
  type CellSelection,
  type PlacedCell,
} from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { BookmarkCells } from '../store/package/bookmark-columns.ts';

// A normal drag expands to whole merged cells. For w:bookmarkStart
// (CT_BookmarkRange, ECMA-376 Part 1 §17.13.6.2) the saved columns are
// authoritative. Refuse an incomplete layout or a different rectangle.
export function bookmarkCellSelection(
  layout: SemanticLayout,
  cells: BookmarkCells,
  extend?: () => SemanticLayout
): CellSelection | null {
  // A continuation can have no text. A paragraph in a nested table names
  // the inner cell. Use the outer cells themselves for both corners.
  const placed = placedCellsOf(layout, cells.tableId);
  const first = placed.find((entry) => entry.cell.id === cells.cellIds[0]);
  const last = placed.find((entry) => entry.cell.id === cells.cellIds.at(-1));
  if (!first || !last) {
    // When a document opens in slices, the table can be beyond the
    // current pages. Extend once before refusing the requested selection.
    const next = extend?.();
    return next && next !== layout ? bookmarkCellSelection(next, cells) : null;
  }
  const corner = ({ tableId, rowIndex, row, cell }: PlacedCell) => ({
    tableId,
    rowIndex,
    rowId: row.id,
    cellId: cell.id,
    gridColumn: cell.gridColumn,
    gridSpan: cell.gridSpan,
  });
  const rectangle = cellSelectionBetween(layout, corner(first), corner(last));
  if (!rectangle || rectangle.cellIds.length !== cells.cellIds.length) return null;
  const expected = new Set(cells.cellIds);
  return rectangle.cellIds.every((id) => expected.has(id)) ? rectangle : null;
}
