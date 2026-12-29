// Reserve the outer rule of an exact row that closes a page fragment outside its authored
// content box. The table's last row always closes its fragment. Any other exact row closes one
// when the next row does not follow it on the page: it then ends the page with the table's
// bottom rule (not the inside rule), and that rule needs room below the authored height too.
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { canProbeBorderRows, hasTableMerge } from './table-border-probe.ts';
import { effectiveBorderSide } from './table-border-cascade.ts';
import { borderExtentPt } from './table-borders.ts';
import { cellContentInsets, type CellContentInsets } from './table-cell-geometry.ts';
import type {
  SemanticTableCell,
  SemanticTableRow,
  SemanticTableStructure,
} from './semantic-table.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

interface TerminalBorderBudget {
  readonly row: SemanticTableRow;
  readonly widthPt: number;
  readonly closesGrid: boolean;
}

// Resolved structures are immutable. Keep refused shapes cached as well as supported ones.
const budgets = new WeakMap<SemanticTableStructure, TerminalBorderBudget | null>();
// Per structure: a row keeps its identity across structure reads that change the row after it
// (`table-structure-rows.ts`), and a closing budget reads that row.
const closingBudgets = new WeakMap<
  SemanticTableStructure,
  Map<SemanticTableRow, TerminalBorderBudget | null>
>();

/**
 * Deps in which the table's last row, when it has an exact `w:trHeight` (CT_Height,
 * ST_HeightRule, ECMA-376 Part 1, 17.4.80 and 17.18.37), puts its bottom rule below its
 * authored height. Body tables and header and footer tables take the rule, floating
 * (`w:tblpPr`, 17.4.57) or not. A nested table reserves the closing border of a cell grid.
 * Footnote, endnote, and text box stories keep the rule inside the authored height.
 * `deps` is the table's resolved flow deps: float-band deps, or the cell deps from the reader.
 */
export function tableTerminalDeps(
  structure: SemanticTableStructure,
  deps: TableFlowDeps,
  scope: 'story' | 'cell' = 'story'
): TableFlowDeps {
  const budget = terminalBudget(structure, deps, scope);
  return budget && hasExactHeight(budget.row) ? { ...deps, exactTerminalBorder: budget } : deps;
}

function terminalBudget(
  structure: SemanticTableStructure,
  deps: TableFlowDeps,
  scope: 'story' | 'cell'
): TerminalBorderBudget | null {
  if (deps.noteStory || deps.textBoxStory) return null;
  let budget = budgets.get(structure);
  if (budget === undefined) {
    budget = readTerminalBudget(structure);
    budgets.set(structure, budget);
  }
  return scope === 'cell' && !budget?.closesGrid ? null : budget;
}

/**
 * Deps in which `row`, an exact row other than the table's last, closes its page fragment with
 * the table's bottom rule below its authored height. `deps` itself for any other row or shape.
 * Only the occurrence that ends a fragment takes these deps. Only body tables take them: a
 * story or nested table keeps a page-ending row's rule inside (`tableTerminalDeps` differs).
 */
export function closingRowDeps(
  structure: SemanticTableStructure,
  row: SemanticTableRow,
  deps: TableFlowDeps
): TableFlowDeps {
  if (
    deps.tableNestingOffset ||
    deps.textBoxStory ||
    deps.exactTerminalBorder?.row === row ||
    !exactShape(structure, row)
  )
    return deps;
  const budget = pageClosingBudget(structure, row);
  return budget ? { ...deps, exactTerminalBorder: budget } : deps;
}

function pageClosingBudget(structure: SemanticTableStructure, row: SemanticTableRow) {
  let known = closingBudgets.get(structure);
  if (!known) closingBudgets.set(structure, (known = new Map()));
  let budget = known.get(row);
  if (budget === undefined) {
    budget = readClosingBudget(structure, row);
    known.set(row, budget);
  }
  return budget;
}

// A drag writes an exact w:trHeight (CT_Height, §17.4.80), even for an automatic
// row. Price the same w:bottom (CT_Border, §§17.4.3 and 17.4.4) the next layout
// will add outside that height. Leave the current row's layout unchanged.
export function resizeClosingBorderPt(
  structure: SemanticTableStructure,
  row: SemanticTableRow,
  deps: TableFlowDeps,
  scope: 'story' | 'cell'
): number {
  if (!tableBordersCollapse(structure)) return 0;
  if (row === structure.rows.at(-1)) return terminalBudget(structure, deps, scope)?.widthPt ?? 0;
  // Only refreshTerminalRow can add a page-closing rule to a nonfinal row.
  // Its probe leaves floating tables and w:vMerge (CT_VMerge, §17.4.84) alone.
  if (
    scope === 'cell' ||
    deps.tableNestingOffset ||
    deps.textBoxStory ||
    structure.float ||
    hasTableMerge(structure)
  )
    return 0;
  return pageClosingBudget(structure, row)?.widthPt ?? 0;
}

function exactShape(structure: SemanticTableStructure, row: SemanticTableRow): boolean {
  return hasExactHeight(row) && tableBordersCollapse(structure);
}

function hasExactHeight(row: SemanticTableRow): boolean {
  return (
    row.height.rule === 'exact' && Number.isFinite(row.height.valuePt) && row.height.valuePt > 0
  );
}

// A merge across the break carries its cell to the next page. That shape keeps its rule inside.
function readClosingBudget(
  structure: SemanticTableStructure,
  row: SemanticTableRow
): TerminalBorderBudget | null {
  const next = structure.rows[structure.rows.indexOf(row) + 1];
  if (
    !next ||
    row.cells.some((cell) => cell.headsVerticalMerge || cell.vMergeContinue) ||
    next.cells.some((cell) => cell.vMergeContinue) ||
    !canProbeBorderRows([row], structure.columnWidthsPt.length)
  )
    return null;
  return closingBudget(structure, row);
}

function readTerminalBudget(structure: SemanticTableStructure): TerminalBorderBudget | null {
  // Separate borders have no shared closing rule. The cached budget keeps this decision too.
  if (!tableBordersCollapse(structure)) return null;
  const row = structure.rows.at(-1);
  if (!row) return null;
  const budget = closingBudget(structure, row);
  if (!budget) return null;

  // An exact w:trHeight (CT_Height, ECMA-376 Part 1 §17.4.80, ST_HeightRule §17.18.37)
  // fixes the content height. Read the closing w:bottom (CT_Border, §§17.4.3 and 17.4.4)
  // from the resolved cells. No speculative layout or scan of cell contents is needed.
  // A row may skip columns (w:gridAfter and w:gridBefore, CT_DecimalNumber, §§17.4.14 and 17.4.15).
  // Keep the existing limit for vertical cell text (w:textDirection, CT_TextDirection, §17.4.72).
  if (
    structure.rows.some((source) =>
      source.cells.some((cell) => cell.textDirection !== 'horizontal')
    )
  )
    return null;
  return budget;
}

// The closing rule owns this extent. The table's top rule does not constrain it.
// Each cell's bottom rule is its `w:tcBorders/w:bottom` (CT_Border, ECMA-376 Part 1, 17.4.3)
// when the cell sets one, else the table's `w:tblBorders/w:bottom` (17.4.4): the cell border
// always wins over the table border (17.4.66). A cell with no rule closes with none, and the
// row still puts the rule of its other cells below the authored height. A merge continuation
// (`w:vMerge`, 17.4.84) closes with its own rule, the bottom of its merged cell, in the same
// way. A single row or a table with a horizontal grid has a common baseline.
// Use the widest closing border once. Other tables still require equal widths.
function closingBudget(
  structure: SemanticTableStructure,
  row: SemanticTableRow
): TerminalBorderBudget | null {
  let authoredWidth = 0;
  let widthPt = 0;
  let closesGrid = false;
  const commonEdge = structure.rows.length === 1 || structure.tableBorders.insideH.state === 'edge';
  for (const cell of row.cells) {
    const borders = cell.rowTableBorders ?? structure.tableBorders;
    const edge = effectiveBorderSide(cell.borders.bottom, borders.bottom);
    if (edge.state !== 'edge') continue;
    // For w:tbl inside w:tc (CT_Tbl and CT_Tc, ECMA-376 Part 1 §§17.4.37 and
    // 17.4.65), a cell edge or w:insideH (CT_Border, §17.4.22) establishes
    // a grid. A lone table bottom border stays inside the nested row.
    closesGrid ||= cell.borders.bottom.state === 'edge' || borders.insideH.state === 'edge';
    // A hairline that reserves no height closes the row as a cell with no rule does.
    if (borderExtentPt(edge) === 0) continue;
    if (
      // Every line style (ECMA-376 §17.18.2) closes an exact row as a single rule as wide
      // as its band does: thick, the dash family, and the patterned and compound bands.
      !Number.isFinite(edge.widthPt) ||
      edge.widthPt <= 0 ||
      edge.widthPt > 12 ||
      (!commonEdge && authoredWidth > 0 && edge.widthPt !== authoredWidth)
    )
      return null;
    authoredWidth = edge.widthPt;
    widthPt = Math.max(widthPt, borderExtentPt(edge));
  }
  return widthPt > 0 ? { row, widthPt, closesGrid } : null;
}

/**
 * Deps in which the exact `row`, opening a continuation fragment, grows by `extensionPt` above
 * its authored box. The fragment's top rule replaces the narrower inside rule the row reserved
 * below the row above it, and only that difference is new. The table's first row already
 * reserves the top rule, so it gains nothing. A negative `extensionPt` shrinks the row: it held
 * the band of the row above's bottom rule, which stays on the previous page.
 */
export function withExactOpeningExtension(
  structure: SemanticTableStructure,
  row: SemanticTableRow,
  deps: TableFlowDeps,
  extensionPt: number
): TableFlowDeps {
  if (
    Math.abs(extensionPt) <= 0.001 ||
    row === structure.rows[0] ||
    row.height.rule === 'auto' ||
    !exactShape(structure, row) ||
    deps.tableNestingOffset ||
    deps.textBoxStory
  )
    return deps;
  // A shrink never takes the row below zero height.
  return {
    ...deps,
    exactOpeningExtension: { row, pt: Math.max(extensionPt, -row.height.valuePt) },
  };
}

export function exactOpeningExtensionPt(row: SemanticTableRow, deps: TableFlowDeps): number {
  return deps.exactOpeningExtension?.row === row ? deps.exactOpeningExtension.pt : 0;
}

export function exactTerminalBorderPt(row: SemanticTableRow, deps: TableFlowDeps): number {
  return deps.exactTerminalBorder?.row === row ? deps.exactTerminalBorder.widthPt : 0;
}

/** `heightOf` plus the terminal rule, for pricing rows that must also hold the rule. */
export function withRule(
  heightOf: (row: SemanticTableRow) => number,
  tableDeps: TableFlowDeps
): (row: SemanticTableRow) => number {
  return (row) => heightOf(row) + exactTerminalBorderPt(row, tableDeps);
}

// The room the terminal rule needs when deciding whether the row starts here. A row that does
// not fit with its rule moves to the next page. At a page start (or below repeated headers
// only, which mode 15 omits first: `repeatYieldsToTerminalRule`) moving cannot help, so the
// row stays and its rule crosses the bottom margin. Only the table's terminal row can need
// room, so other rows never build their row deps here.
export function ruleRoomPt(
  row: SemanticTableRow,
  tableDeps: TableFlowDeps,
  rowDeps: () => TableFlowDeps
): number {
  if (exactTerminalBorderPt(row, tableDeps) === 0) return 0;
  const deps = rowDeps();
  return deps.rowAtPageStart ? 0 : exactTerminalBorderPt(row, deps);
}

/**
 * Whether a repeated header group yields to the table's terminal exact row on a continuation
 * page: the row, placed at `bodyTop` below the group, would end past `bottom` with its rule.
 * Equality fits. Mode 15 and later omit the repeat, so the row starts the page; earlier modes
 * keep the repeat and the rule crosses the bottom margin (see `ruleRoomPt`). The omission
 * applies even when the rule also crosses the margin without the repeat.
 */
export function repeatYieldsToTerminalRule(
  row: SemanticTableRow,
  bodyTop: number,
  bottom: number,
  deps: TableFlowDeps
): boolean {
  const rule = exactTerminalBorderPt(row, deps);
  return (
    rule > 0 &&
    row.height.rule === 'exact' &&
    hasCompatibilityRule(deps.compatibilityMode, 'repeatedHeaderYieldsToTerminalRule') &&
    bodyTop + row.height.valuePt + rule > bottom + 0.001
  );
}

export function endRowInsets(
  cell: SemanticTableCell,
  deps: TableFlowDeps,
  terminalBorderPt: number,
  rowTop: number,
  maxBottom: number,
  collapsed: boolean
): CellContentInsets {
  const insets = deps.cellContentInsets?.get(cell.id) ?? cellContentInsets(cell, collapsed);
  const height = deps.exactTerminalBorder?.row.height;
  // The caller already checks row identity, repetition, continuation, and spacing.
  const applies =
    terminalBorderPt > 0 &&
    height?.rule === 'exact' &&
    rowTop + height.valuePt <= maxBottom + 0.001;
  // The closing stroke sits below the authored box, outside its bottom margin.
  return applies ? { ...insets, bottom: cell.margins.bottom } : insets;
}
