import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import type { SemanticTableCell, SemanticTableRow, TableAlignment } from './semantic-table.ts';
import type { PreferredWidthType } from './table-widths.ts';
import { borderExtentPt, type TableBorderSide } from './table-borders.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { shareRowFacts } from './table-row-facts.ts';
import {
  carryPartialSimpleSideGrid,
  dottedSideRule,
  simpleSideRule,
  hasPartialSimpleSideGrid,
  mixedSimpleSideGridLeadPt,
} from './table-partial-side-grid.ts';
import { carryWidenedCellContentInsets } from './cell-content-insets-memo.ts';

/** True when the edge is a rule of a style other than the simple ones. */
function compoundSideRule(edge: TableBorderSide): boolean {
  return edge.state === 'edge' && !simpleSideRule(edge);
}

/** The width of a simple, visible side rule; else `undefined`. */
function simpleSideRuleWidth(edge: TableBorderSide): number | undefined {
  return edge.state === 'edge' && simpleSideRule(edge) && edge.widthPt > 0
    ? borderExtentPt(edge)
    : undefined;
}

/**
 * Mode-15 table width types that take one side-rule geometry.
 *
 * Captured left, right and centred fixed-layout controls, and centred autofit controls,
 * drawn with `w:tblW w:type="auto"` put every stroke and text edge where the matching `dxa`
 * control does. A wrapped cell line in an `auto` table confirms the reclaimed content width.
 * A `pct` table takes it only with one simple rule width on every cell side
 * (`modernPercentRulePt`).
 */
const MODERN_GRID_WIDTH_TYPES: readonly PreferredWidthType[] = ['dxa', 'auto'];

/**
 * True when a cell's authored side rules are the shared-grid-line shape.
 *
 * ONE qualifying side is enough. Requiring both made the rule depend on whether the cell
 * happened to own the opposite edge, which `w:insideV` never gives the first or last column:
 * a captured control at `w:sz="24"` over columns at 72/192/312/432 shows the reference
 * centring EVERY vertical rule on its line — 70.56, 190.56, 310.56, 430.56, each exactly half
 * a width left of its boundary — while we drew the first one flush at 192.00 and only the
 * interior one centred, so a table disagreed with itself. See `.cache/pdf/claude-vrule/`.
 *
 * Both sides still have to agree when both are present; a cell whose two edges differ in
 * width is not the shared-line shape this describes.
 */
function sharesSideRuleGridLine(
  cell: SemanticTableCell,
  simpleSidesOnly = false,
  unequalSides = false
): boolean {
  const { left, right } = cell.contentBorders ?? cell.borders;
  // Modern admission does not extend the simple-rule controls to an opposite compound rule.
  if (simpleSidesOnly && (compoundSideRule(left) || compoundSideRule(right))) return false;
  const leftRule = left.state === 'edge' && simpleSideRule(left);
  const rightRule = right.state === 'edge' && simpleSideRule(right);
  if (!leftRule && !rightRule) return false;
  if (leftRule && rightRule && left.widthPt !== right.widthPt) {
    if (!unequalSides) return false;
    // Unequal rules share the grid line as simple rules only; no control covers a compound one.
    if (compoundSideRule(left) || compoundSideRule(right)) return false;
  }
  return true;
}

type SideRuleFlag = 'centeredSideRules' | 'centeredSidePaint' | 'both';

// One variant per immutable source row. A mode change replaces the entry instead of
// retaining every flag combination or an earlier table revision. Weak values also prevent
// chained flag transformations from keeping old row copies alive through their sources.
const mappedSideRuleRows = new WeakMap<
  SemanticTableRow,
  {
    readonly flag: SideRuleFlag;
    readonly simpleSidesOnly: boolean;
    readonly unequalSides: boolean;
    readonly row: WeakRefOf<SemanticTableRow>;
  }
>();

function mapCells(
  rows: readonly SemanticTableRow[],
  flag: SideRuleFlag,
  simpleSidesOnly = false,
  unequalSides = false
): readonly SemanticTableRow[] {
  const flags =
    flag === 'both'
      ? ({ centeredSidePaint: true, centeredSideRules: true } as const)
      : { [flag]: true as const };
  const mapped = rows.map((row) => {
    const cached = mappedSideRuleRows.get(row);
    if (
      cached?.flag === flag &&
      cached.simpleSidesOnly === simpleSidesOnly &&
      cached.unequalSides === unequalSides
    ) {
      const previous = cached.row.deref();
      if (previous) return previous;
    }
    const copy = shareRowFacts(
      row,
      carryUniformRow(row, {
        ...row,
        cells: row.cells.map((cell) =>
          sharesSideRuleGridLine(cell, simpleSidesOnly, unequalSides) ? { ...cell, ...flags } : cell
        ),
      })
    );
    mappedSideRuleRows.set(row, { flag, simpleSidesOnly, unequalSides, row: weakRefOf(copy) });
    return copy;
  });
  return carryUniformTable(rows, mapped);
}

/**
 * Centre the painted stroke on the grid line, without moving the content edge.
 *
 * In the legacy modes, the same captured control drawn with `w:tblW w:type="auto"` centres
 * its rules exactly as the `dxa` one does, so the width type does not decide where the
 * reference paints. It does decide the legacy content budget: `centeredSideRules` also
 * reclaims half the stroke as padding in `table-cell-geometry.ts`, which changes line
 * breaking. Paint follows the wider rule; the content inset keeps the narrow one it was
 * measured against. Mode 15 gives `auto` the whole `dxa` geometry instead.
 */
export function withCentredSideRulePaint(
  rows: readonly SemanticTableRow[],
  simpleSidesOnly = false,
  unequalSides = false
): readonly SemanticTableRow[] {
  return mapCells(rows, 'centeredSidePaint', simpleSidesOnly, unequalSides);
}

/** Legacy simple side rules share the grid line with padding, rather than adding to it. */
export function withLegacyTableSideRules(
  rows: readonly SemanticTableRow[],
  simpleSidesOnly = false,
  unequalSides = false
): readonly SemanticTableRow[] {
  return mapCells(rows, 'centeredSideRules', simpleSidesOnly, unequalSides);
}

/**
 * True when every side rule of the table's cells is a simple rule of one width, and at least
 * one cell has such a rule. Rows may skip grid columns. A cell rule that loses a conflict to a
 * rule of another width on its grid line is outside the geometry the controls cover.
 */
function sideRulesShareOneWidth(rows: readonly SemanticTableRow[]): boolean {
  let width: number | undefined;
  const check = (side: TableBorderSide): boolean => {
    if (side.state !== 'edge') return true;
    const rule = simpleSideRuleWidth(side);
    if (rule === undefined || (width !== undefined && rule !== width)) return false;
    width = rule;
    return true;
  };
  for (const row of rows) {
    for (const cell of row.cells) {
      const shown = cell.contentBorders ?? cell.borders;
      for (const side of [shown.left, shown.right, cell.borders.left, cell.borders.right])
        if (!check(side)) return false;
    }
  }
  return width !== undefined;
}

/**
 * The width of the outer side rule on the `left` or `right` of the first row whose edge cell
 * touches that grid edge; 0 when that rule is absent or not simple, or when no row reaches the
 * edge. A row that skips grid columns (`w:gridBefore`/`w:gridAfter`, CT_TrPrBase,
 * 17.4.15/17.4.14) starts or ends with an inner rule, so it gives no outer rule. A compound
 * rule counts as a single rule as wide as its band.
 */
function firstOuterRulePt(
  rows: readonly SemanticTableRow[],
  side: 'left' | 'right',
  columns: number
): number {
  for (const row of rows) {
    const cell = side === 'left' ? row.cells[0] : row.cells.at(-1);
    if (!cell) continue;
    const onEdge =
      side === 'left' ? cell.gridColumn === 0 : cell.gridColumn + cell.gridSpan === columns;
    if (onEdge) return simpleSideRuleWidth((cell.contentBorders ?? cell.borders)[side]) ?? 0;
  }
  return 0;
}

/**
 * In a floating table (w:tblpPr, CT_TblPPr, ECMA-376 Part 1 §17.4.57) with a
 * dxa width (w:tblW, CT_TblWidth, §17.4.63), w:tcBorders (CT_TcBorders,
 * §17.4.66) can hide an interior divider without moving the outer w:tblBorders
 * (CT_TblBorders, §17.4.38). Both sides must reach every row of w:tblGrid
 * (CT_TblGrid, §17.4.48). A w:vMerge continuation (CT_VMerge, §17.4.84)
 * keeps the outer rule of the cell that starts the merge.
 */
function continuousOuterRuleWidth(
  rows: readonly SemanticTableRow[],
  columns: number
): number | undefined {
  if (columns < 2) return undefined;
  const width = firstOuterRulePt(rows, 'left', columns);
  if (!width) return undefined;
  for (const row of rows) {
    const first = row.cells[0];
    const last = row.cells.at(-1);
    if (
      first?.gridColumn !== 0 ||
      !last ||
      last.gridColumn + last.gridSpan !== columns ||
      (!first.vMergeContinue &&
        simpleSideRuleWidth((first.contentBorders ?? first.borders).left) !== width) ||
      (!last.vMergeContinue &&
        simpleSideRuleWidth((last.contentBorders ?? last.borders).right) !== width)
    )
      return undefined;
  }
  return sideRulesShareOneWidth(rows) ? width : undefined;
}

/**
 * Whether every outer side rule is simple or absent: the left rule of each cell that starts at
 * grid column 0 and the right rule of each cell that ends at the last column. A vertical merge
 * continuation shows the rules of its merge start, so it is skipped, as in the sibling scans.
 */
function outerSideRulesSimple(rows: readonly SemanticTableRow[], columns: number): boolean {
  const simple = (rule: TableBorderSide) =>
    rule.state !== 'edge' || simpleSideRuleWidth(rule) !== undefined;
  return rows.every((row) =>
    row.cells.every((cell) => {
      if (cell.vMergeContinue) return true;
      const shown = cell.contentBorders ?? cell.borders;
      if (cell.gridColumn === 0 && !simple(shown.left)) return false;
      return cell.gridColumn + cell.gridSpan !== columns || simple(shown.right);
    })
  );
}

/** Whether any cell has a simple left or right rule (`simpleSideRuleWidth`). */
function hasSimpleSideRule(rows: readonly SemanticTableRow[]): boolean {
  return rows.some((row) =>
    row.cells.some((cell) => {
      if (cell.vMergeContinue) return false;
      const shown = cell.contentBorders ?? cell.borders;
      return (
        simpleSideRuleWidth(shown.left) !== undefined ||
        simpleSideRuleWidth(shown.right) !== undefined
      );
    })
  );
}

/** The table-level facts that decide whether its side rules share the grid line. */
export interface SideRuleTableShape {
  readonly compatibilityMode: number | undefined;
  readonly depth: number;
  readonly bidiVisual: boolean;
  readonly floating: boolean;
  /** The frame has horizontal alignment from w:tblpXSpec. */
  readonly frameAligned?: boolean;
  readonly legacyContentAlignment?: boolean;
  readonly cellSpacingPt: number;
  readonly widthType: PreferredWidthType;
  /** The stated `dxa` table width in points; absent for other width types. */
  readonly statedWidthPt?: number;
  readonly alignment: TableAlignment;
  readonly layoutFixed: boolean;
  readonly indentPt: number;
  readonly columnWidthsPt: readonly number[];
  /** Width of the box the table is aligned in. */
  readonly containerWidthPt: number;
  /** The table is in a text box story. */
  readonly textBox?: boolean;
}

/** Cells with their side-rule geometry, and where the grid sits against the aligned edge. */
export interface SharedGridLineSideRules {
  readonly rows: readonly SemanticTableRow[];
  /** See `SemanticTableStructure.outerRuleOffsetPt`. */
  readonly outerRuleOffsetPt?: number;
  /** See `SemanticTableStructure.sharedGridLinesHold`. */
  readonly holdsWhenWidened?: true;
}

/**
 * The one side-rule width of a table whose every cell has a simple rule of that width on
 * both sides, and whose rows each cover the whole grid (no `w:gridBefore`/`w:gridAfter`);
 * else `undefined`.
 */
const uniformRows = new WeakMap<
  SemanticTableRow,
  { columns: number; value: number | null | undefined }
>();
const uniformTables = new WeakMap<
  readonly SemanticTableRow[],
  { columns: number; value: number | undefined; acrossGaps?: number }
>();

/**
 * Give `copy` the uniform-rule answer of `source`. Only for a copy that adds or drops the
 * centred side-rule flags: the answer reads cell grid columns, spans, merge continuation and
 * side borders (`contentBorders`, else `borders`), which those copies share by reference.
 * The memo value holds no row, so the source row is not retained.
 */
function carryUniformRow(source: SemanticTableRow, copy: SemanticTableRow): SemanticTableRow {
  const known = uniformRows.get(source);
  if (known) uniformRows.set(copy, known);
  return copy;
}

/** `carryUniformRow` for a table: `copy` maps each row of `source`, in order, that way. */
function carryUniformTable(
  source: readonly SemanticTableRow[],
  copy: readonly SemanticTableRow[]
): readonly SemanticTableRow[] {
  carryPartialSimpleSideGrid(source, copy);
  const known = uniformTables.get(source);
  if (known) uniformTables.set(copy, known);
  return copy;
}

function uniformRowRule(row: SemanticTableRow, columnCount: number): number | null | undefined {
  const known = uniformRows.get(row);
  if (known?.columns === columnCount) return known.value;
  const read = (): number | null | undefined => {
    const first = row.cells[0],
      last = row.cells.at(-1);
    if (
      !first ||
      !last ||
      !(
        (first.gridColumn === 0 && last.gridColumn + last.gridSpan === columnCount) ||
        (last.gridColumn === 0 && first.gridColumn + first.gridSpan === columnCount)
      )
    )
      return null;
    let width: number | undefined;
    for (const cell of row.cells) {
      if (cell.vMergeContinue) continue;
      const { left, right } = cell.contentBorders ?? cell.borders;
      const leftWidth = simpleSideRuleWidth(left);
      if (leftWidth === undefined || (width !== undefined && leftWidth !== width)) return null;
      if (simpleSideRuleWidth(right) !== leftWidth) return null;
      width = leftWidth;
    }
    return width;
  };
  const value = read();
  uniformRows.set(row, { columns: columnCount, value });
  return value;
}
/**
 * A single cell spanning the grid (w:gridSpan, CT_DecimalNumber, ECMA-376
 * Part 1 §17.4.17) can turn off both side rules (w:tcBorders, CT_TcBorders,
 * §17.4.66). Between rows with the same rules it leaves their grid intact.
 */
function isFullWidthGap(row: SemanticTableRow, columns: number): boolean {
  const cell = row.cells[0];
  if (
    columns < 2 ||
    row.cells.length !== 1 ||
    !cell ||
    cell.gridColumn !== 0 ||
    cell.gridSpan !== columns ||
    cell.vMergeContinue ||
    cell.headsVerticalMerge
  )
    return false;
  const { left, right } = cell.contentBorders ?? cell.borders;
  return left.state === 'none' && right.state === 'none';
}

function uniformSimpleSideRuleWidth(
  rows: readonly SemanticTableRow[],
  columnCount: number,
  acrossGaps = false
): number | undefined {
  const known = uniformTables.get(rows);
  if (known?.columns === columnCount) return acrossGaps ? known.acrossGaps : known.value;
  let width: number | undefined;
  let gap = false;
  for (const [index, row] of rows.entries()) {
    const value = uniformRowRule(row, columnCount);
    if (
      value === null &&
      width !== undefined &&
      index < rows.length - 1 &&
      isFullWidthGap(row, columnCount)
    ) {
      gap = true;
      continue;
    }
    if (value === null || (value !== undefined && width !== undefined && value !== width)) {
      uniformTables.set(rows, { columns: columnCount, value: undefined });
      return undefined;
    }
    if (value !== undefined) width = value;
  }
  // Only top-level percentage widths take a rule across a gap. Cache both
  // answers because the same rows also supply the ordinary border checks.
  const value = gap ? undefined : width;
  uniformTables.set(rows, { columns: columnCount, value, acrossGaps: width });
  return acrossGaps ? width : value;
}

/**
 * The mode-15 left- or right-aligned table whose captured controls cover it, as the offset
 * of its grid from the aligned edge; else `undefined`.
 *
 * Captured `dxa` and `auto` controls put the OUTER edge of the leading (left) or trailing (right) rule
 * on the aligned edge, so the grid moves inward by half the rule. Every rule is centred on
 * its grid line and the margin is measured from that centre, as in the centred shape. The
 * controls cover 0.5 to 6pt single rules, 3pt thick rules, 0 to 10.8pt margins, indents,
 * fixed and autofit layout, and one to three columns. A fixed table, left- or right-aligned,
 * and a table whose stated absolute width already overflows, keep the offset when the outer
 * box overflows the container: full-width and over-wide controls put the outer rule edge on
 * the aligned edge. A
 * table that only widens past its room for its content keeps the full-stroke inset and the
 * unshifted grid. A table whose side rules differ takes `modernMixedLeadPt` or the fallback
 * in `sharedGridLineDecision`.
 */
function modernEdgeAlignedOffsetPt(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): number | undefined {
  if (table.alignment === 'center') return undefined;
  // A percentage states its own width, so its grid always moves in, however wide it is.
  // In a text box the trailing grid line stays on the trailing edge.
  const trailing = (rule: number) => (table.textBox ? 0 : -rule / 2);
  const percentRule = modernPercentRulePt(rows, table);
  if (percentRule !== undefined)
    return table.alignment === 'left' ? percentRule / 2 : trailing(percentRule);
  if (
    !hasCompatibilityRule(table.compatibilityMode, 'modernGridLineSideRules') ||
    !MODERN_GRID_WIDTH_TYPES.includes(table.widthType)
  )
    return undefined;
  const rule = uniformSimpleSideRuleWidth(rows, table.columnWidthsPt.length);
  if (rule === undefined) return undefined;
  let gridWidth = 0;
  for (const column of table.columnWidthsPt) gridWidth += column;
  const left = table.alignment === 'left';
  // AutoFit settles an automatic-width table with its outer box inside the container.
  const fits =
    (left ? table.indentPt : 0) + gridWidth + rule <= table.containerWidthPt + 1e-6 ||
    autoWidthOuterRulePt(rows, table) > 0;
  // A stated absolute width that already overflows keeps the offset; a table that only
  // widens past its room for its content does not.
  const statedOverflow =
    table.statedWidthPt !== undefined &&
    (left ? table.indentPt : 0) + table.statedWidthPt + rule > table.containerWidthPt + 1e-6;
  if (!fits && !table.layoutFixed && !statedOverflow) return undefined;
  return left ? rule / 2 : trailing(rule);
}

/**
 * The one side-rule width of a percentage table that shares its grid lines; else
 * `undefined`. A top-level table needs mode 15; a nested table takes it in every mode.
 *
 * With one simple rule width on every cell side, such a table takes the shared-grid-line
 * geometry of the absolute-width shapes. Its percentage is a share of the container less
 * that rule, and the outer box, the grid plus half of each outer rule, is one rule wider
 * (`modernSharedPercentWidth`). Captured controls cover 0.5, 1.5 and 3pt single rules, 0 to
 * 3pt margins, 50 to 150%, left, indented, right and centred AutoFit tables, top-level in
 * mode 15 and nested in modes 11 to 15. A full-width gap between matching rules can
 * keep their width in mode 15. Other mixed, compound and absent rules keep the full-stroke
 * inset.
 */
export function modernPercentRulePt(
  rows: readonly SemanticTableRow[],
  table: Pick<
    SideRuleTableShape,
    'compatibilityMode' | 'depth' | 'floating' | 'bidiVisual' | 'cellSpacingPt' | 'widthType'
  > & { readonly columnCount?: number; readonly columnWidthsPt?: readonly number[] }
): number | undefined {
  if (
    // Nested tables take it in every mode.
    (table.depth === 0 &&
      !hasCompatibilityRule(table.compatibilityMode, 'modernGridLineSideRules')) ||
    table.widthType !== 'pct' ||
    (table.floating && (table.depth !== 0 || table.bidiVisual)) ||
    table.cellSpacingPt !== 0
  )
    return undefined;
  // The percentage of the text width (w:tblW, CT_TblWidth, ECMA-376 Part 1
  // §17.4.63) still accounts for the common border above and below a gap.
  return uniformSimpleSideRuleWidth(
    rows,
    table.columnCount ?? table.columnWidthsPt?.length ?? 0,
    table.depth === 0
  );
}

/**
 * Room outside the first and last grid lines of a fitted frame. In mode 15,
 * w:tblBorders (CT_TblBorders, ECMA-376 Part 1 §17.4.38) and w:tcBorders
 * (CT_TcBorders, §17.4.66) contribute half of each resolved outer rule, including
 * w:end (CT_Border, §§17.4.12 and 17.4.13) when the first row has a trailing rule.
 * For a dotted frame, test the saved w:tblGrid (CT_TblGrid, §17.4.48)
 * against the space between stroke centers before fitting w:tcW preferences
 * (CT_TblWidth, §17.4.71). Solid uniform grids use autoWidthOuterRulePt.
 */
export function autoGridFramePt(
  rows: readonly SemanticTableRow[],
  columns: number
): number | undefined {
  const uniform = uniformSimpleSideRuleWidth(rows, columns);
  if (uniform !== undefined) {
    const first = rows[0]?.cells[0];
    const last = rows[0]?.cells.at(-1);
    return first &&
      last &&
      dottedSideRule((first.contentBorders ?? first.borders).left) &&
      dottedSideRule((last.contentBorders ?? last.borders).right)
      ? uniform
      : undefined;
  }
  if (!hasPartialSimpleSideGrid(rows, columns)) return 0;
  const lead = firstOuterRulePt(rows, 'left', columns);
  return lead > 0 ? (lead + firstOuterRulePt(rows, 'right', columns)) / 2 : 0;
}

/**
 * The room a mode-15 automatic-width AutoFit table gives its outer side rules: AutoFit keeps
 * the outer box, the grid plus half of each outer rule, inside the container for every
 * alignment, so the grid settles one rule narrower. 0 for any other table.
 */
export function autoWidthOuterRulePt(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): number {
  if (
    !hasCompatibilityRule(table.compatibilityMode, 'modernGridLineSideRules') ||
    table.widthType !== 'auto' ||
    table.layoutFixed ||
    table.depth !== 0 ||
    table.floating ||
    table.cellSpacingPt !== 0
  )
    return 0;
  return uniformSimpleSideRuleWidth(rows, table.columnWidthsPt.length) ?? 0;
}

/**
 * The leading rule width of a mode-15 left-aligned table whose simple side rules differ in
 * width, when captured controls cover it; else `undefined`.
 *
 * Fixed and autofit controls with a 0.5pt frame and 1.5, 3 and 6pt rules on one cell, at
 * 0 and 5.4pt margins, and with 1.5, 3 and 6pt frames around 0.5pt rules, centre every rule
 * on its grid line, wide or narrow, and measure each margin from that centre. The grid moves
 * inward by half the leading rule, as in the uniform shape. A non-fixed table that overflows
 * its container is `undefined`. `sharedGridLineDecision` then keeps the full-stroke inset for
 * an automatic width and centres the rules for an absolute width.
 */
function modernMixedLeadPt(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): number | undefined {
  if (
    !hasCompatibilityRule(table.compatibilityMode, 'modernGridLineSideRules') ||
    !MODERN_GRID_WIDTH_TYPES.includes(table.widthType) ||
    table.alignment !== 'left' ||
    uniformSimpleSideRuleWidth(rows, table.columnWidthsPt.length) !== undefined
  )
    return undefined;
  const lead = mixedSimpleSideGridLeadPt(rows, table.columnWidthsPt.length);
  if (lead === undefined) return undefined;
  let gridWidth = 0;
  for (const column of table.columnWidthsPt) gridWidth += column;
  const fits = table.indentPt + gridWidth + lead <= table.containerWidthPt + 1e-6;
  return fits || table.layoutFixed ? lead : undefined;
}

/**
 * A negative w:tblInd and a percentage w:tblW (CT_TblWidth, ECMA-376 Part 1,
 * §§17.4.50 and 17.4.63) can put the grid across both text margins. If the
 * leading side of the first row has no w:tcBorders rule (CT_TcBorders, §17.4.66),
 * the grid starts at the indent. Later rules sit on the same grid lines.
 */
function openPercentGridAcrossMargins(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): boolean {
  if (
    table.widthType !== 'pct' ||
    table.alignment !== 'left' ||
    table.indentPt >= 0 ||
    !hasCompatibilityRule(table.compatibilityMode, 'modernGridLineSideRules')
  )
    return false;
  const first = rows[0]?.cells[0];
  if (
    !first ||
    first.gridColumn !== 0 ||
    (first.contentBorders ?? first.borders).left.state === 'edge'
  )
    return false;
  const width = table.columnWidthsPt.reduce((sum, column) => sum + column, 0);
  return (
    table.indentPt + width > table.containerWidthPt + 1e-6 &&
    hasSimpleSideRule(rows) &&
    outerSideRulesSimple(rows, table.columnWidthsPt.length)
  );
}

/**
 * Admit simple collapsed side rules to the shared-grid-line geometry.
 *
 * Modes 11, 12 and 14 (and an absent mode) take it for every top-level, collapsed, unpositioned
 * table, left-to-right or right-to-left. Mode 15 takes it only for the shapes its captured
 * controls cover: a `dxa` or `auto` width (`MODERN_GRID_WIDTH_TYPES`), a `pct` width with
 * one simple rule width (`modernPercentRulePt`), and a right-to-left table of either kind:
 *
 * - a centred table. Fixed-layout controls at 0.5, 1.5, 3 and 6pt strokes with 0 and
 *   5.4pt margins, and autofit controls, put text and strokes at the mode-14 positions: the
 *   stroke centred on the grid line and the margin measured from that centre.
 * - a left- or right-aligned table with one simple rule width on every cell side. It
 *   takes the same cell geometry, and its grid moves inward by half the outer rule
 *   (`modernEdgeAlignedOffsetPt`). The two go together: the inset alone would move the text
 *   outward by half a rule.
 *
 * - a left-aligned table whose simple rules differ in width (`modernMixedLeadPt`).
 *
 * Every other mode-15 shape with simple side rules and a `dxa` or `auto` width (right-aligned
 * unequal rules, rows that skip grid columns, a row exception of wider rules) centres its
 * rules and moves its grid in by half the first row's outer rule. A `pct` width with mixed
 * rules keeps the full-stroke inset. Nested tables take `nestedSharedGridLineDecision` in
 * every mode.
 */
function sharedGridLineDecision(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): {
  legacyMode: boolean;
  modernGridWidth: boolean;
  outerRuleOffsetPt?: number;
  unequalSides?: true;
} | null {
  const { compatibilityMode: mode } = table;
  if (table.cellSpacingPt !== 0) return null;
  if (table.floating) {
    // A content-aligned w:tblpPr frame (CT_TblPPr, ECMA-376 Part 1
    // §17.4.57) starts at the outside of a uniform w:tblBorders band
    // (CT_TblBorders, §17.4.38). Center it on w:tblGrid (CT_TblGrid,
    // §17.4.48) without subtracting it from the legacy percentage width.
    if (table.legacyContentAlignment) {
      const rule = uniformSimpleSideRuleWidth(rows, table.columnWidthsPt.length);
      return rule === undefined
        ? null
        : { legacyMode: true, modernGridWidth: false, outerRuleOffsetPt: rule / 2 };
    }
    // In mode 15 a w:tblpPr table (CT_TblPPr, ECMA-376 Part 1 §17.4.57)
    // positions the outer edge of its uniform w:tblBorders (CT_TblBorders,
    // §17.4.38). Measure w:tblCellMar (CT_TblCellMar, §17.4.42) from
    // each grid line. The horizontal anchor determines the sign of the shift.
    if (
      table.depth !== 0 ||
      table.bidiVisual ||
      (table.widthType !== 'dxa' && table.widthType !== 'pct' && table.widthType !== 'auto') ||
      !hasCompatibilityRule(mode, 'modernGridLineSideRules')
    )
      return null;
    // ECMA-376 Part 1, 17.4.63, w:tblW (CT_TblWidth). Use the same
    // uniform border that reduced the percentage grid (w:tblGrid,
    // CT_TblGrid, 17.4.48) when placing the floating frame.
    const columns = table.columnWidthsPt.length;
    const rule =
      table.widthType === 'pct'
        ? modernPercentRulePt(rows, table)
        : (uniformSimpleSideRuleWidth(rows, columns) ??
          (table.widthType === 'dxa' ? continuousOuterRuleWidth(rows, columns) : undefined));
    if (rule === undefined) return null;
    // For automatic w:tblW (CT_TblWidth, §17.4.63), a single column
    // needs an aligned frame (w:tblpPr, CT_TblPPr, §17.4.57). It has
    // no interior grid line. Keep the existing insets for thin rules
    // below the measured half-point lower bound.
    if (
      table.widthType === 'auto' &&
      (rule < 0.5 || (!table.frameAligned && table.columnWidthsPt.length === 1))
    )
      return null;
    return { legacyMode: false, modernGridWidth: true, outerRuleOffsetPt: rule / 2 };
  }
  if (table.depth !== 0) return nestedSharedGridLineDecision(rows, table);
  // The legacy modes give right-to-left tables the same shared grid lines.
  if (table.bidiVisual && hasCompatibilityRule(mode, 'legacySharedGridLineSideRules'))
    return { legacyMode: true, modernGridWidth: false };
  if (table.bidiVisual) {
    const rule = uniformSimpleSideRuleWidth(rows, table.columnWidthsPt.length);
    if (
      !hasCompatibilityRule(mode, 'modernGridLineSideRules') ||
      (!MODERN_GRID_WIDTH_TYPES.includes(table.widthType) && table.widthType !== 'pct') ||
      rule === undefined
    )
      return null;
    // A right-to-left table shares its side rules with cell padding, in fixed and AutoFit
    // layout: the left-to-right geometry mirrored, then half a rule toward the visual left.
    // Leading-aligned, its grid moves by one outer rule toward the visual left; centred, by
    // half of one; trailing-aligned, its grid stays on the aligned edge.
    // In a text box it takes the mirrored text-box geometry alone (`textBoxBidiShiftPt`).
    const shift = table.textBox ? 0 : -rule / 2;
    return {
      legacyMode: false,
      modernGridWidth: true,
      outerRuleOffsetPt:
        table.alignment === 'left' ? shift - rule / 2 : table.alignment === 'center' ? shift : 0,
    };
  }
  const legacyMode = hasCompatibilityRule(mode, 'legacySharedGridLineSideRules');
  const modernGridWidth =
    (hasCompatibilityRule(mode, 'modernGridLineSideRules') &&
      MODERN_GRID_WIDTH_TYPES.includes(table.widthType)) ||
    modernPercentRulePt(rows, table) !== undefined;
  const modernCentred = modernGridWidth && table.alignment === 'center';
  const outerRuleOffsetPt = legacyMode ? undefined : modernEdgeAlignedOffsetPt(rows, table);
  const partialGrid =
    modernGridWidth &&
    !modernCentred &&
    outerRuleOffsetPt === undefined &&
    uniformSimpleSideRuleWidth(rows, table.columnWidthsPt.length) === undefined &&
    hasPartialSimpleSideGrid(rows, table.columnWidthsPt.length);
  if (!legacyMode && !modernCentred && !partialGrid && outerRuleOffsetPt === undefined) {
    if (!modernGridWidth && openPercentGridAcrossMargins(rows, table))
      return { legacyMode, modernGridWidth: true, outerRuleOffsetPt: 0, unequalSides: true };
    const lead = modernMixedLeadPt(rows, table);
    if (lead !== undefined)
      return { legacyMode, modernGridWidth, outerRuleOffsetPt: lead / 2, unequalSides: true };
    // The other mode-15 shapes with simple side rules (`w:tcBorders`, CT_TcBorders, 17.4.66)
    // and an absolute or automatic width also centre each rule on its grid line and measure
    // the cell margin (`w:tcMar`, CT_TcMar, 17.4.68; `w:tblCellMar`, CT_TblCellMar, 17.4.42)
    // from that centre: a right-aligned table with unequal rules, rows that skip grid columns
    // (`w:gridBefore`, CT_TrPrBase, 17.4.15), a row exception (`w:tblPrEx`, CT_TblPrEx,
    // 17.4.60) of wider rules, and a stated absolute width (`w:tblW`, CT_TblWidth, 17.4.63)
    // that overflows its container. These keep the full-stroke inset: a uniform grid that
    // widens past its room (above), an AutoFit grid that overflows without such a stated
    // width, an outer rule that is not simple (ST_Border, 17.18.2), and a
    // percentage width with mixed rules that does not meet the conditions above.
    const columns = table.columnWidthsPt.length;
    if (
      !hasCompatibilityRule(mode, 'modernGridLineSideRules') ||
      !MODERN_GRID_WIDTH_TYPES.includes(table.widthType) ||
      uniformSimpleSideRuleWidth(rows, columns) !== undefined ||
      !hasSimpleSideRule(rows) ||
      !outerSideRulesSimple(rows, columns)
    )
      return null;
    const left = table.alignment === 'left';
    const outerRule = firstOuterRulePt(rows, left ? 'left' : 'right', columns);
    let gridWidth = 0;
    for (const column of table.columnWidthsPt) gridWidth += column;
    const room = (width: number) =>
      (left ? table.indentPt : 0) + width + outerRule > table.containerWidthPt + 1e-6;
    // As in the uniform shape, only a stated absolute width that overflows keeps the centred
    // geometry; an automatic width, or a grid that only widens for its content, does not.
    const statedOverflow = table.statedWidthPt !== undefined && room(table.statedWidthPt);
    if (!table.layoutFixed && room(gridWidth) && !statedOverflow) return null;
    // A first cell after w:gridBefore (CT_DecimalNumber in CT_TrPrBase,
    // ECMA-376 Part 1 §17.4.15) can have no visible w:start (CT_Border,
    // §§17.4.33, 17.4.36). In measured left-aligned tables, a later border
    // still counts toward fit but does not shift the shared w:tblGrid
    // (CT_TblGrid, §17.4.48) away from w:tblInd (CT_TblWidth, §17.4.50).
    const first = rows[0]?.cells[0];
    const borderlessStart =
      left &&
      first &&
      first.gridColumn > 0 &&
      (first.contentBorders ?? first.borders).left.state !== 'edge';
    const edgeOffset = left ? outerRule / 2 : table.textBox ? undefined : -outerRule / 2;
    return {
      legacyMode,
      modernGridWidth: true,
      unequalSides: true,
      ...(edgeOffset && !borderlessStart ? { outerRuleOffsetPt: edgeOffset } : {}),
    };
  }
  // A left w:jc (CT_JcTable, ECMA-376 Part 1 §17.4.28) aligns the shared w:tblGrid
  // (CT_TblGrid, §17.4.48) to the first row's leading rule. A later row that omits
  // w:start (CT_Border, §§17.4.33 and 17.4.36) does not move that grid.
  if (partialGrid && table.alignment === 'left') {
    const lead = firstOuterRulePt(rows, 'left', table.columnWidthsPt.length);
    if (lead > 0) return { legacyMode, modernGridWidth, outerRuleOffsetPt: lead / 2 };
  }
  // The legacy modes centre a cell's simple side rules on their grid lines and measure its
  // margins from those centres when the left and right rules differ in width as well:
  // captured controls in modes 12 and 14 with 0.5/1.5, 1.5/0.5 and 3/0.5pt rules, fixed and
  // AutoFit layout, with and without a table indent (`w:tblInd`, 17.4.50).
  if (legacyMode) return { legacyMode, modernGridWidth, outerRuleOffsetPt, unequalSides: true };
  return { legacyMode, modernGridWidth, outerRuleOffsetPt };
}

/**
 * A nested table with one simple rule width on every cell side shares its grid lines with
 * the cell padding in every mode, whatever its width type. Its grid moves in by half the
 * outer rule from a leading alignment, so the rule's outer edge meets the cell's content
 * edge. A trailing alignment does the same in mode 15; the older modes keep the trailing grid
 * line on that edge. A centred grid stays centred. Captured controls cover 0.5pt rules, cell
 * margins of 0 and 5.4pt, percentage, absolute and absent widths, both directions and
 * every alignment.
 */
function nestedSharedGridLineDecision(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): ReturnType<typeof sharedGridLineDecision> {
  const columns = table.columnWidthsPt.length;
  const rule = uniformSimpleSideRuleWidth(rows, columns);
  const modern = hasCompatibilityRule(table.compatibilityMode, 'modernGridLineSideRules');
  // ECMA-376 Part 1 §17.4.48 w:tblGrid (CT_TblGrid) shares column edges across rows.
  // For automatic and absolute w:tblW (CT_TblWidth, §17.4.63), a w:tcBorders
  // override (CT_TcBorders, §17.4.66) can remove or change a w:tblBorders
  // stroke (CT_TblBorders, §17.4.38). Keep each stroke on the shared edge.
  if (
    rule === undefined &&
    (!modern ||
      table.bidiVisual ||
      !MODERN_GRID_WIDTH_TYPES.includes(table.widthType) ||
      !hasSimpleSideRule(rows) ||
      !outerSideRulesSimple(rows, columns))
  )
    return null;
  const grid = {
    legacyMode: false,
    modernGridWidth: true,
    ...(rule === undefined ? { unequalSides: true as const } : {}),
  };
  // Authored alignments; a right-to-left table leads from its visual right.
  const leading = table.alignment === 'left';
  if (!leading && (table.alignment !== 'right' || !modern)) return grid;
  // Align the first row's outer stroke at the cell edge (w:jc, CT_JcTable,
  // §17.4.28). A borderless first row leaves its grid line on that edge.
  const visualLeft = leading !== table.bidiVisual;
  const width = rule ?? firstOuterRulePt(rows, visualLeft ? 'left' : 'right', columns);
  return width ? { ...grid, outerRuleOffsetPt: visualLeft ? width / 2 : -width / 2 } : grid;
}

const rowsWithoutSharedSides = new WeakMap<SemanticTableRow, SemanticTableRow>();
function withoutSharedSides(row: SemanticTableRow): SemanticTableRow {
  const known = rowsWithoutSharedSides.get(row);
  if (known) return known;
  let changed = false;
  const cells = row.cells.map((cell) => {
    if (!cell.centeredSideRules && !cell.centeredSidePaint) return cell;
    changed = true;
    const { centeredSideRules: _rules, centeredSidePaint: _paint, ...plain } = cell;
    carryWidenedCellContentInsets(cell, plain);
    return plain;
  });
  const result = changed ? shareRowFacts(row, carryUniformRow(row, { ...row, cells })) : row;
  rowsWithoutSharedSides.set(row, result);
  return result;
}

/**
 * Reuse the flag-free cells AutoFit needs for its widened measurement in a later retarget.
 * Only prepare a whole row when every cell participates in that measurement. Other rows
 * keep per-cell measurement, so merge continuations and vertical cells add no unused copies.
 */
export function rowForWidenedMeasurement(
  row: SemanticTableRow,
  columnCount: number,
  measureSpanning: boolean
): SemanticTableRow | undefined {
  const known = rowsWithoutSharedSides.get(row);
  if (known) return known;
  if (
    !row.cells.every(
      (cell) =>
        !cell.legacyContentAlignment &&
        !cell.vMergeContinue &&
        cell.gridColumn >= 0 &&
        cell.gridColumn < columnCount &&
        cell.textDirection === 'horizontal' &&
        (cell.gridSpan === 1 || measureSpanning)
    )
  )
    return undefined;
  return withoutSharedSides(row);
}

/** Reapply only the width-dependent side rules; authored cell material stays unchanged. */
export function retargetSharedGridLineSideRules(
  rows: readonly SemanticTableRow[],
  before: SideRuleTableShape,
  widths: readonly number[]
): SharedGridLineSideRules {
  const old = sharedGridLineDecision(rows, before);
  const shape = { ...before, columnWidthsPt: widths };
  const next = sharedGridLineDecision(rows, shape);
  if (
    old === next ||
    (old &&
      next &&
      old.legacyMode === next.legacyMode &&
      old.modernGridWidth === next.modernGridWidth &&
      old.outerRuleOffsetPt === next.outerRuleOffsetPt &&
      old.unequalSides === next.unequalSides)
  )
    return {
      rows,
      ...(next?.outerRuleOffsetPt === undefined
        ? {}
        : { outerRuleOffsetPt: next.outerRuleOffsetPt }),
    };
  return withSharedGridLineSideRules(carryUniformTable(rows, rows.map(withoutSharedSides)), shape);
}

export function withSharedGridLineSideRules(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): SharedGridLineSideRules {
  const decision = sharedGridLineDecision(rows, table);
  if (!decision) return { rows };
  const { legacyMode, modernGridWidth, outerRuleOffsetPt, unequalSides = false } = decision;
  // When the same w:tcBorders sides (CT_TcBorders, ECMA-376 Part 1 §17.4.66)
  // govern the inset and the stroke, set both on one copy. A second mapping
  // depended on a weak intermediate row that could disappear between edits.
  const both = table.widthType === 'dxa' || modernGridWidth;
  const painted = both ? rows : withCentredSideRulePaint(rows, !legacyMode, unequalSides);
  // A legacy automatic-width AutoFit table whose side rules all share one simple width sizes
  // and fills its columns from the margins alone where they clear half a rule (17.4.52,
  // 17.4.63): captured controls at 0.5 to 3pt single and thick rules, with 0 to 10pt margins,
  // with and without `w:gridBefore`, in modes 12 and 14.
  const legacyAutoFit =
    legacyMode && table.widthType === 'auto' && !table.layoutFixed && sideRulesShareOneWidth(rows);
  const shared = both
    ? mapCells(rows, 'both', !legacyMode, unequalSides)
    : legacyAutoFit
      ? withLegacyTableSideRules(painted, true, unequalSides)
      : painted;
  // A legacy, nested or one-rule percentage table keeps the shared lines at any widths; a
  // mode-15 absolute or automatic width can lose them as it widens, so it does not hold.
  const holds =
    shared !== painted &&
    (legacyMode || table.depth !== 0 || modernPercentRulePt(rows, table) !== undefined);
  return {
    rows: shared,
    ...(outerRuleOffsetPt === undefined ? {} : { outerRuleOffsetPt }),
    ...(holds ? { holdsWhenWidened: true as const } : {}),
  };
}
