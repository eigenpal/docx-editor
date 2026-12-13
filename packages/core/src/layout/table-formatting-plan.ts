import {
  flattenContentControls,
  healedTableView,
  type OoxmlElement,
} from '@docx-editor.dev/core/store';
import {
  wmlAttributeValue as attributeValue,
  wmlChildNamed as childNamed,
} from '../store/store/tree-op-table-shared.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import {
  EMPTY_TABLE_CELL_STYLE_FORMATTING,
  EMPTY_TABLE_FORMATTING,
  cascadeTableFormatting,
  tableStyleAffectsCells,
  tableCellStyleFormatting,
  type StyleCascadeTable,
  type TableCellStyleFormatting,
} from './style-cascade.ts';
import {
  headerBlockRowCount,
  readTableLook,
  rowConditionTypes,
} from './table-conditional-formats.ts';
import { reachedGrid } from './table-reached-grid.ts';
import { tableRowIsHeader } from './table-row-header-style.ts';
import { planTableRow, type TableRowPlan } from './table-structure-rows.ts';
import { gridColumnElements, type CellWidthClaim } from './table-widths.ts';

/** Bound conditional cell formatting per immutable resolved table style. */
const MAX_CELL_CONDITION_SETS = 256;
const cellStyleFormattingMemos = new WeakMap<object, Map<string, TableCellStyleFormatting>>();

// w:tblStyle (CT_String, ECMA-376 Part 1 §17.4.62) can affect typing
// before the editor has measured a table or resolved any grid columns.
export function tableStyleOfProperties(
  tblPr: OoxmlElement | undefined,
  styleCascade: StyleCascadeTable | undefined
) {
  // A table's appearance mostly lives in its STYLE. Files often contain
  // `<w:tblStyle w:val="TableGrid"/>` and keep the grid in styles.xml, so reading the
  // table's own `w:tblPr` alone draws a borderless table where the style draws a full grid.
  const styleId =
    tblPr && childNamed(tblPr, 'tblStyle')
      ? attributeValue(childNamed(tblPr, 'tblStyle')!, 'val')
      : undefined;
  return styleCascade ? cascadeTableFormatting(styleCascade, styleId) : EMPTY_TABLE_FORMATTING;
}

/**
 * Match table style conditions before computing any physical geometry. Font
 * discovery needs the same cell scopes, including w:tblHeader (CT_OnOff,
 * ECMA-376 Part 1, 17.4.49) and w:gridSpan (CT_DecimalNumber, §17.4.17).
 */
export function planTableFormatting(
  source: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined,
  displayMode: RevisionDisplayMode,
  authorFilter?: RevisionAuthorFilter
) {
  const table = healedTableView(source); // Repeated row/cell containers show as a save merges them.

  const tblPr = childNamed(table, 'tblPr');
  const tableStyle = tableStyleOfProperties(tblPr, styleCascade);
  const look = readTableLook(tblPr);
  // The same immutable style and conditions apply across tables and width variants.
  // Bound the shared memo so hostile condition combinations do not grow it indefinitely.
  let styleByConditions = cellStyleFormattingMemos.get(tableStyle);
  if (!styleByConditions) cellStyleFormattingMemos.set(tableStyle, (styleByConditions = new Map()));
  // The standard `TableNormal` states `w:tblPr` and nothing else, and every table now resolves it,
  // so the identity check against `EMPTY_TABLE_FORMATTING` that used to short-circuit here
  // stopped firing — every cell of every unstyled table flattened a chain that could only
  // ever answer "nothing". Ask what the style actually contributes to a CELL instead.
  const cellStyleMaterial = tableStyleAffectsCells(tableStyle);
  const styleFormattingFor = (conditions: readonly string[]): TableCellStyleFormatting => {
    if (!cellStyleMaterial) return EMPTY_TABLE_CELL_STYLE_FORMATTING;
    const key = conditions.join('|');
    const cached = styleByConditions.get(key);
    if (cached) return cached;
    const resolved = tableCellStyleFormatting(tableStyle, conditions);
    if (styleByConditions.size < MAX_CELL_CONDITION_SETS) styleByConditions.set(key, resolved);
    return resolved;
  };

  // Grid pass. Every cell's absolute grid column, and the table's column count, are settled
  // before any conditional format is derived — both key on the grid, not on cell order. A
  // cell may start no later than the last column and may not span past it, which is what
  // bounds a ROW's total span: per-cell `w:gridSpan` is already clamped, but a row of
  // thousands of maximum-span cells would otherwise walk millions of grid intervals in the
  // border pass. Fails closed like the ownership and vMerge budgets: the overflow cells
  // pile onto the last column instead of extending the grid.
  const plans: TableRowPlan[] = [];
  const claims: CellWidthClaim[] = [];
  let hasOmittedRows = false;
  let derivedColumns = 1;
  let cellEnd = 0;
  // A content control may sit between the table and its rows (`CT_SdtRow`) or between a row and
  // its cells (`CT_SdtCell`). It is a label on that row or cell, not a box around it, so it is
  // unwrapped HERE — before the kind filter — and the grid pass, the cell pass and pagination all
  // see the same row and cell lists they would see in a table that carried no controls at all.
  for (const rowNode of flattenContentControls(table.children)) {
    if (rowNode.kind !== 'tableRow') continue;
    const plan = planTableRow(rowNode, displayMode, authorFilter);
    if (!plan) {
      hasOmittedRows = true;
      continue;
    }
    for (const claim of plan.claims) claims.push(claim);
    if (plan.gridColumns > derivedColumns) derivedColumns = plan.gridColumns;
    if (plan.cellEnd > cellEnd) cellEnd = plan.cellEnd;
    plans.push(plan);
  }

  const authoredGrid = gridColumnElements(table);
  const { lead, gridCols } = reachedGrid(authoredGrid, plans, claims, cellEnd, hasOmittedRows);
  const columnCount = gridCols.length > 0 ? gridCols.length : derivedColumns - lead;
  // Table style conditions, such as the last column, count the authored grid.
  const styleColumns = authoredGrid.length > 0 ? authoredGrid.length : derivedColumns;
  const bodyRows = plans.length;

  const rowConditionsFor = (rowIndex: number, headerRows: number): readonly string[] =>
    rowConditionTypes(look, rowIndex, bodyRows, headerRows, styleColumns);
  // A row's own repeat flag is read with only row 0 as the header row.
  const headerRows = headerBlockRowCount(look, bodyRows, (rowIndex) =>
    tableRowIsHeader(
      tableStyle,
      rowConditionsFor(rowIndex, look.firstRow ? 1 : 0),
      plans[rowIndex]!.properties
    )
  );
  return {
    table,
    tblPr,
    tableStyle,
    look,
    styleFormattingFor,
    cellStyleMaterial,
    plans,
    claims,
    hasOmittedRows,
    authoredGrid,
    lead,
    gridCols,
    columnCount,
    styleColumns,
    bodyRows,
    rowConditionsFor,
    headerRows,
  };
}
