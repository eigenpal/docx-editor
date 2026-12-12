// Reserve the outer rule of an exact row that closes a page fragment outside its authored
// content box. The table's last row always closes its fragment. Any other exact row closes one
// when the next row does not follow it on the page: it then ends the page with the table's
// bottom rule (not the inside rule), and that rule needs room below the authored height too.
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { canProbeBorderRows } from './table-border-probe.ts';
import { effectiveBorderSide } from './table-border-cascade.ts';
import { cellContentInsets, type CellContentInsets } from './table-cell-geometry.ts';
import type {
  SemanticTableCell,
  SemanticTableRow,
  SemanticTableStructure,
} from './semantic-table.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';

interface TerminalBorderBudget {
  readonly row: SemanticTableRow;
  readonly widthPt: number;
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
 * (`w:tblpPr`, 17.4.57) or not (tables in cells do not ask). Footnote, endnote, and text box stories keep the rule inside the authored height.
 * `deps` is the table's resolved flow deps: float-band deps, or the cell deps from the reader.
 */
export function tableTerminalDeps(
  structure: SemanticTableStructure,
  deps: TableFlowDeps
): TableFlowDeps {
  if (deps.noteStory || deps.textBoxStory) return deps;
  let budget = budgets.get(structure);
  if (budget === undefined) {
    budget = readTerminalBudget(structure);
    budgets.set(structure, budget);
  }
  return budget ? { ...deps, exactTerminalBorder: budget } : deps;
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
  let known = closingBudgets.get(structure);
  if (!known) closingBudgets.set(structure, (known = new Map()));
  let budget = known.get(row);
  if (budget === undefined) {
    budget = readClosingBudget(structure, row);
    known.set(row, budget);
  }
  return budget ? { ...deps, exactTerminalBorder: budget } : deps;
}

function exactShape(structure: SemanticTableStructure, row: SemanticTableRow): boolean {
  return (
    row.height.rule === 'exact' &&
    Number.isFinite(row.height.valuePt) &&
    row.height.valuePt > 0 &&
    structure.cellSpacingPt === 0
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
    !exactShape(structure, row) ||
    row.cells.some((cell) => cell.headsVerticalMerge || cell.vMergeContinue) ||
    next.cells.some((cell) => cell.vMergeContinue) ||
    !canProbeBorderRows([row], structure.columnWidthsPt.length)
  )
    return null;
  return closingBudget(structure, row);
}

function readTerminalBudget(structure: SemanticTableStructure): TerminalBorderBudget | null {
  const row = structure.rows.at(-1);
  if (!row || !exactShape(structure, row)) return null;

  // Merge continuations still have bounded content. Only this eligibility view clears them.
  // A nested table (`w:tbl` in `w:tc`, 17.4.37) stays inside its cell's clipped box, so it does
  // not keep the closing rule inside either.
  const probeRows = structure.rows.map((source) =>
    source.cells.some(
      (cell) => cell.vMergeContinue || cell.blocks.some((block) => block.kind === 'table')
    )
      ? {
          ...source,
          cells: source.cells.map((cell) => ({
            ...cell,
            vMergeContinue: false,
            blocks: cell.blocks.filter((block) => block.kind !== 'table'),
          })),
        }
      : source
  );
  if (!canProbeBorderRows(probeRows, structure.columnWidthsPt.length)) return null;
  return closingBudget(structure, row);
}

// The closing rule owns this extent. The table's top rule does not constrain it.
// Each cell's bottom rule is its `w:tcBorders/w:bottom` (CT_Border, ECMA-376 Part 1, 17.4.3)
// when the cell sets one, else the table's `w:tblBorders/w:bottom` (17.4.4): the cell border
// always wins over the table border (17.4.66). A cell with no rule closes with none, and the
// row still puts the rule of its other cells below the authored height. A merge continuation
// (`w:vMerge`, 17.4.84) closes with its own rule, the bottom of its merged cell, in the same
// way. Rules of different widths keep the rules inside.
function closingBudget(
  structure: SemanticTableStructure,
  row: SemanticTableRow
): TerminalBorderBudget | null {
  let width = 0;
  for (const cell of row.cells) {
    const edge = effectiveBorderSide(
      cell.borders.bottom,
      (cell.rowTableBorders ?? structure.tableBorders).bottom
    );
    if (edge.state !== 'edge') continue;
    if (
      // Every line style (ECMA-376 §17.18.2) closes an exact row as a single rule as wide
      // as its band does: thick, the dash family, and the patterned and compound bands.
      !Number.isFinite(edge.widthPt) ||
      edge.widthPt <= 0 ||
      edge.widthPt > 12 ||
      (width > 0 && edge.widthPt !== width)
    )
      return null;
    width = edge.widthPt;
  }
  return width > 0 ? { row, widthPt: width } : null;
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
  cellSpacingPt: number
): CellContentInsets {
  const insets =
    deps.cellContentInsets?.get(cell.id) ?? cellContentInsets(cell, cellSpacingPt === 0);
  const height = deps.exactTerminalBorder?.row.height;
  // The caller already checks row identity, repetition, continuation, and spacing.
  const applies =
    terminalBorderPt > 0 &&
    height?.rule === 'exact' &&
    rowTop + height.valuePt <= maxBottom + 0.001;
  // The closing stroke sits below the authored box, outside its bottom margin.
  return applies ? { ...insets, bottom: cell.margins.bottom } : insets;
}
