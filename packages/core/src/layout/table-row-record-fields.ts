import type { SemanticTableCell, SemanticTableRow } from './semantic-table.ts';
import type { TableCellFragmentRecord, TableRowFragmentRecord } from './semantic-records.ts';

// Keep the resolved margin through fragment copies without adding a public layout field.
const bottomMargin = Symbol('row-bottom-margin');
const resizeBorder = Symbol('row-resize-border');
type MarginFields = { readonly [bottomMargin]?: number; readonly [resizeBorder]?: number };

export function rowMarginFields(bottom: number | undefined): MarginFields {
  return bottom ? { [bottomMargin]: bottom } : {};
}

function bottomOf(row: SemanticTableRow | TableRowFragmentRecord): number {
  return (row as MarginFields)[bottomMargin] ?? 0;
}

// A row reused on a different page can gain or lose an opening or closing rule.
export function rowResizeBorderFields(row: TableRowFragmentRecord, pt: number) {
  return pt || (row as MarginFields)[resizeBorder] ? { [resizeBorder]: pt } : undefined;
}

// An exact w:trHeight (CT_Height, ECMA-376 Part 1 §17.4.80) excludes the largest
// w:bottom (CT_TblWidth, §§17.4.2, 17.4.5). Layout adds it back after the drag.
// Use the resolved w:tcMar (CT_TcMar, §17.4.68) or w:tblCellMar (CT_TblCellMar, §17.4.42).
export function rowHeightForResizePt(row: TableRowFragmentRecord): number {
  return row.box.height - bottomOf(row) - ((row as MarginFields)[resizeBorder] ?? 0);
}

/** The authored row facts every fragment of the row carries: its revision, gap fill and frame. */
export function authoredRowFields(
  row: SemanticTableRow
): Pick<
  TableRowFragmentRecord,
  | 'revisionKind'
  | 'revisionId'
  | 'revisionAuthor'
  | 'revisionDate'
  | 'changeSites'
  | 'spacingShading'
  | 'spacingFrame'
> {
  return {
    ...rowMarginFields(bottomOf(row)),
    ...(row.revisionKind ? { revisionKind: row.revisionKind } : {}),
    ...(row.revisionId !== undefined ? { revisionId: row.revisionId } : {}),
    ...(row.revisionAuthor !== undefined ? { revisionAuthor: row.revisionAuthor } : {}),
    ...(row.revisionDate !== undefined ? { revisionDate: row.revisionDate } : {}),
    ...(row.changeSites ? { changeSites: row.changeSites } : {}),
    ...(row.spacingShading ? { spacingShading: row.spacingShading } : {}),
    ...(row.spacingFrame ? { spacingFrame: row.spacingFrame } : {}),
  };
}

/** The fields a fresh placement gives a cell fragment, apart from its blocks and box. */
export function authoredCellFields(
  cell: SemanticTableCell
): Omit<TableCellFragmentRecord, 'blocks' | 'box' | 'borders'> {
  return {
    id: cell.id,
    ...(cell.revisionShading
      ? {
          revisionShading: cell.revisionShading,
          revisionShadingAuthor: cell.revisionShadingAuthor,
        }
      : {}),
    gridColumn: cell.gridColumn,
    ...(cell.logicalGridColumn === undefined ? {} : { logicalGridColumn: cell.logicalGridColumn }),
    ...(cell.gridColumnId ? { gridColumnId: cell.gridColumnId } : {}),
    gridSpan: cell.gridSpan,
    vMergeContinue: cell.vMergeContinue,
    ...(cell.vMergeContinue ? { paintInert: true as const } : {}),
    rowSpan: 1,
    ...(cell.shading === undefined ? {} : { shading: cell.shading }),
    ...(cell.textDirection !== 'horizontal' ? { textDirection: cell.textDirection } : {}),
  };
}

/**
 * Whether a row record placed in an earlier pass still carries the authored fields a fresh
 * placement of `row` gives it. A row moved from an earlier layout keeps its old row and cell
 * fields (`moveRowToTop`, `moveRowToWidths`), so an edit that changed them, such as a cell
 * fill, a merge, or a banded table style after a row insert, must place the row again.
 * Objects compare by identity: a changed revision site or gap fill refuses the reuse.
 */
export function placedRowFieldsHold(
  row: SemanticTableRow,
  placed: TableRowFragmentRecord
): boolean {
  // Compare the fields of authoredRowFields and authoredCellFields in place.
  // An absent field must still compare as undefined. Do not construct a
  // second w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) or w:tc (CT_Tc, §17.4.65).
  if (
    placed.isHeaderRow !== row.isHeader ||
    (placed.placesWhole === true) !== (row.cantSplit || row.height.rule === 'exact') ||
    placed.revisionKind !== (row.revisionKind || undefined) ||
    placed.revisionId !== row.revisionId ||
    placed.revisionAuthor !== row.revisionAuthor ||
    placed.revisionDate !== row.revisionDate ||
    placed.changeSites !== (row.changeSites || undefined) ||
    placed.spacingShading !== (row.spacingShading || undefined) ||
    placed.spacingFrame !== (row.spacingFrame || undefined) ||
    placed.cells.length !== row.cells.length ||
    bottomOf(placed) !== bottomOf(row)
  )
    return false;
  for (let index = 0; index < row.cells.length; index += 1) {
    const cell = row.cells[index]!;
    const before = placed.cells[index]!;
    if (
      before.id !== cell.id ||
      before.revisionShading !== (cell.revisionShading || undefined) ||
      before.revisionShadingAuthor !==
        (cell.revisionShading ? cell.revisionShadingAuthor : undefined) ||
      before.gridColumn !== cell.gridColumn ||
      before.logicalGridColumn !== cell.logicalGridColumn ||
      before.gridColumnId !== (cell.gridColumnId || undefined) ||
      before.gridSpan !== cell.gridSpan ||
      before.vMergeContinue !== cell.vMergeContinue ||
      before.paintInert !== (cell.vMergeContinue ? true : undefined) ||
      before.rowSpan !== 1 ||
      before.shading !== cell.shading ||
      before.textDirection !==
        (cell.textDirection !== 'horizontal' ? cell.textDirection : undefined)
    )
      return false;
  }
  return true;
}
