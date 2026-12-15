import {
  flattenContentControls,
  healedTableView,
  type OoxmlElement,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import {
  WML_NAMESPACE_URI,
  isWmlElement,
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
import {
  MAX_TABLE_COLUMNS,
  gridColumnElements,
  gridColumnWidthsPt,
  type CellWidthClaim,
} from './table-widths.ts';
import { readOnOffChild } from '../store/package/ooxml-shared.ts';
import { isTableWrapper } from '../store/store/revision-table-children.ts';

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
  const rows = flattenContentControls(table.children);
  const authoredGrid = gridColumnElements(table);
  const gridWidths = gridColumnWidthsPt(authoredGrid);
  const mergesAreClear = table.children.every(subtreeIsPlain);
  let certainHeads = new Map<number, CellWidthClaim>();
  for (const rowNode of rows) {
    if (rowNode.kind !== 'tableRow') {
      if (!isRangeMarker(rowNode)) certainHeads = new Map();
      continue;
    }
    const plan = planTableRow(rowNode, displayMode, authorFilter);
    if (!plan) {
      hasOmittedRows = true;
      continue;
    }
    const cells = plan.cells.filter((node): node is OoxmlElement => node.kind === 'tableCell');
    const below = new Map<number, CellWidthClaim>();
    // A row that reaches the last grid column may have had its cells clamped into place.
    const rowIsCertain = mergesAreClear && plan.gridColumns < MAX_TABLE_COLUMNS;
    let cell = 0;
    for (const claim of plan.claims) {
      const merge = claim.skipped ? 'none' : statedVMerge(childNamed(cells[cell++]!, 'tcPr'));
      const head = certainHeads.get(claim.start);
      if (rowIsCertain && merge === 'restart') below.set(claim.start, claim);
      if (rowIsCertain && merge === 'continue' && head?.span === claim.span) {
        below.set(claim.start, head);
        // A certain continuation's w:tcW (Part 1, 17.4.71) sets no column width.
        if (mergeColumnsHaveWidth(head, gridWidths)) continue;
      }
      claims.push(claim);
    }
    certainHeads = below;
    if (plan.gridColumns > derivedColumns) derivedColumns = plan.gridColumns;
    if (plan.cellEnd > cellEnd) cellEnd = plan.cellEnd;
    plans.push(plan);
  }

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

/** w:vMerge (CT_VMerge, Part 1, 17.4.84), with an unknown value read as no merge. */
function statedVMerge(tcPr: OoxmlElement | undefined): 'none' | 'restart' | 'continue' {
  const vMerge = tcPr && childNamed(tcPr, 'vMerge');
  const value = vMerge && attributeValue(vMerge, 'val');
  if (vMerge && (value === undefined || value === 'continue')) return 'continue';
  return value === 'restart' ? 'restart' : 'none';
}

/** A spanning head or a percentage head can leave a merged column with no width. */
function mergeColumnsHaveWidth(
  head: CellWidthClaim,
  gridWidths: readonly (number | undefined)[]
): boolean {
  const covered = gridWidths.slice(head.start, head.start + head.span);
  if (covered.length === head.span && covered.every((width) => width !== undefined && width > 0))
    return true;
  return head.span === 1 && head.preferred.type === 'dxa' && head.preferred.value > 0;
}

const REVISION_ELEMENTS = new Set([
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'cellIns',
  'cellDel',
  'cellMerge',
]);
const plainSubtrees = new WeakMap<OoxmlNode, boolean>();

/** Structural revisions (Part 1, 17.13.5), hidden rows and wrapped cells make a merge uncertain. */
function subtreeIsPlain(root: OoxmlNode): boolean {
  if (root.kind === 'textValue') return true;
  const known = plainSubtrees.get(root);
  if (known !== undefined) return known;
  let plain = true;
  const pending: OoxmlNode[] = [root];
  while (plain && pending.length > 0) {
    const node = pending.pop()!;
    // Paragraph content (w:p, Part 1, 17.3.1.22) cannot change the rows or cells of the merge.
    if (node.kind === 'textValue' || node.kind === 'paragraph') continue;
    if (node !== root && isWmlElement(node, 'tbl')) continue;
    plain = !isRevision(node) && (node.kind !== 'tableRow' || rowIsPlain(node));
    for (const child of node.children) pending.push(child);
  }
  plainSubtrees.set(root, plain);
  return plain;
}

/**
 * Bookmarks (Part 1, 17.13.6.2), comment ranges (17.13.4.4), permissions (17.13.7.2) and
 * proofing marks (17.13.8.1) between rows mark a range. They do not end a merge.
 */
const RANGE_MARKERS = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'permStart',
  'permEnd',
  'proofErr',
]);

function isRangeMarker(node: OoxmlNode): boolean {
  return (
    node.kind === 'textValue' ||
    (node.namespaceUri === WML_NAMESPACE_URI && RANGE_MARKERS.has(node.localName))
  );
}

function isRevision(node: OoxmlElement): boolean {
  const name = node.localName;
  if (name.startsWith('conflict') || (name.startsWith('customXml') && name.includes('Range')))
    return true;
  return (
    node.namespaceUri === WML_NAMESPACE_URI &&
    (REVISION_ELEMENTS.has(name) || name.endsWith('Change'))
  );
}

/** w:hidden is a CT_OnOff (Part 1, 17.4.20), so `w:val="0"` leaves the row shown. */
function rowIsPlain(row: OoxmlElement): boolean {
  const trPr = childNamed(row, 'trPr');
  if (trPr && readOnOffChild(trPr, 'hidden')) return false;
  return flattenContentControls(row.children).every(
    (cell) => cell.kind === 'textValue' || cell.kind === 'tableCell' || !isTableWrapper(cell)
  );
}
