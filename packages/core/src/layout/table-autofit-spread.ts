// How an autofit table with a preferred width on every column settles: from those preferred
// widths, not from the grid the width resolver already scaled to the table's width.
import type { SemanticTableCell, SemanticTableStructure } from './semantic-table.ts';
import {
  contentSizedWidths,
  equalShareSpannedWidths,
  equalShareWidenedWidths,
  MIN_COLUMN_PT,
  spanAdjustedMinimums,
  spreadPreferredColumns,
  type SpanRequirement,
} from './table-autofit-distribution.ts';
import {
  columnsAroundCells,
  spacedCellWidths,
  spacingGapsPt,
  sumCols,
  tableBordersCollapse,
} from './table-cell-spacing.ts';
import type { AutofitColumnContent } from './table-autofit-column-content.ts';
import { floorsHoldingSpans } from './table-column-fit.ts';
import { columnsFromCellEnds, type CellWidthClaim } from './table-widths.ts';
import { cellContentInsets } from './table-cell-geometry.ts';
import { contentAlignedReachPt, leadingIndentPt } from './table-origin.ts';

/**
 * The cell's horizontal insets after widening. A narrow table may share its grid lines or
 * keep legacy content alignment, and widening can end either; the larger insets of the two
 * geometries keep the word that widened the column whole in both.
 */
export function widenedCellInsets(
  cell: SemanticTableCell,
  collapsed: boolean,
  current: { readonly left: number; readonly right: number }
) {
  if (!cell.centeredSideRules && !cell.legacyContentAlignment) return current;
  const { centeredSideRules: _centered, legacyContentAlignment: _legacy, ...plain } = cell;
  const fullStroke = cellContentInsets(plain, collapsed);
  return {
    left: Math.max(current.left, fullStroke.left),
    right: Math.max(current.right, fullStroke.right),
  };
}

/**
 * How far a resolved column may stray from its scaled preferred width: one twip, the unit
 * both the authored grid and the cell preferences are stated in, so their rounding agrees.
 */
const ONE_TWIP_PT = 1 / 20;

/** How the cells that span several columns were measured. */
interface SpanMeasurement {
  /** Whether the minimums are those of the widened geometry. */
  readonly widened: boolean;
  /** The same table with every insertion and deletion shown, when the view hides some. */
  readonly markup?: SemanticTableStructure;
}

/** The largest need of each range of columns, so equal or smaller needs share out once. */
function widestSpans(spans: readonly SpanRequirement[]): readonly SpanRequirement[] {
  const widest = new Map<string, SpanRequirement>();
  for (const span of spans) {
    const range = `${span.from}:${span.count}`;
    const known = widest.get(range);
    if (!known || span.minimum > known.minimum) widest.set(range, span);
  }
  return [...widest.values()];
}

/**
 * What the columns ask for when the cells that end at every column edge settle them, and what
 * each one keeps; `undefined` when they do not.
 *
 * In an AutoFit w:tblLayout (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) with an automatic
 * w:tblW (CT_TblWidth, §17.4.63), a column that only w:gridSpan cells (CT_DecimalNumber,
 * §17.4.17) cover has no content minimum of its own (ST_TblLayoutType, §17.18.87). It gives way
 * as far as the cells across it allow, instead of holding the width its w:tcW preferences
 * (CT_TblWidth, §17.4.71) gave it. Measured in modes 12, 14 and 15 past the text column, and in
 * mode 15 beside a picture wider than its column.
 *
 * A spanning cell whose content needs more than its columns ask for raises their minimums to
 * hold it, each by its preference plus its own content minimum (see {@link spanAdjustedMinimums}).
 * A column without a cell of its own has no such minimum. Text that can wrap in a column does not
 * add to its part, however long its lines are: only a longer word or a wider picture does.
 * Measured in modes 14 and 15, and in mode 15 for text that wraps.
 *
 * Every row must fill the grid with absolute preferences. A row revision keeps the ordinary fit.
 */
function spannedColumnNeeds(
  structure: SemanticTableStructure,
  content: Pick<AutofitColumnContent, 'markupSpans' | 'measured' | 'spans'>,
  minimums: readonly number[],
  { widened, markup }: SpanMeasurement
) {
  const count = structure.columnWidthsPt.length;
  if (
    structure.tableWidth.type !== 'auto' ||
    content.measured.every(Boolean) ||
    (markup && !content.markupSpans) ||
    (markup ?? structure).rows.some((row) => row.revisionKind)
  )
    return undefined;
  const claims: CellWidthClaim[] = [];
  for (const row of structure.rows) {
    let end = 0;
    for (const { gridColumn, gridSpan: span, preferredWidth, vMergeContinue } of row.cells) {
      // Cells keep document order, so a right-to-left row counts from its right edge.
      const start = structure.bidiVisual ? count - gridColumn - span : gridColumn;
      if (start !== end) return undefined;
      end += span;
      // A merged cell states its width where the merge starts.
      if (vMergeContinue) continue;
      if (preferredWidth.type !== 'dxa' || !(preferredWidth.value > 0)) return undefined;
      claims.push({ start, span, preferred: preferredWidth });
    }
    if (end !== count) return undefined;
  }
  const preferred = columnsFromCellEnds(claims, count);
  if (!preferred) return undefined;
  if (structure.bidiVisual) preferred.reverse();
  // Hidden insertions and deletions keep their room too (w:ins and w:del, CT_RunTrackChange,
  // ECMA-376 Part 1 §17.13.5.18 and §17.13.5.14).
  const spans = [...content.spans, ...(content.markupSpans ?? [])].map((span) =>
    widened ? span : { ...span, minimum: span.current ?? span.minimum }
  );
  const own = preferred.map((_, column) => (content.measured[column] ? minimums[column]! : 0));
  const asked = preferred.map((width, column) => Math.max(width, own[column]!));
  const fitting = floorsHoldingSpans(asked, own, spans);
  if (fitting) return { preferred, floors: fitting, spans, raised: false };
  const widest = widestSpans(spans);
  // The content minimums stand in for the widest lines, which do not count here.
  const raised = spanAdjustedMinimums(preferred, own, own, widest);
  const floors = floorsHoldingSpans(
    asked.map((width, column) => Math.max(width, raised[column]!)),
    raised,
    // The raised columns hold a span up to a rounding hair, which has no room to share.
    widest.filter(
      ({ from, count: covered, minimum }) => sumCols(raised, from, from + covered) + 1e-8 < minimum
    )
  );
  return floors && { preferred, floors, spans, raised: true };
}

/**
 * Column widths for a top-level autofit table whose every column has an absolute preferred
 * width, or `undefined` when another rule settles the table. A column without a cell of its
 * own can take that width from the cells across it (see {@link spannedColumnNeeds}).
 *
 * A percentage table settles at the width the resolver gave it, which is its share of its
 * reference box. A table without a width of its own takes its preferred widths, and gives
 * way only where they do not fit its room. Either way the columns start at their preferred
 * widths raised to their minimums (see {@link spreadPreferredColumns}). A nested table keeps
 * the proportional geometry the resolver gives it.
 */
export function preferredSpreadWidths(
  structure: SemanticTableStructure,
  content: Pick<
    AutofitColumnContent,
    'insets' | 'markupSpans' | 'measured' | 'preferredWidths' | 'spans' | 'verticalHolds'
  >,
  ownMinimums: readonly number[],
  contentWidthPt: number,
  depth: number,
  measurement: SpanMeasurement
): readonly number[] | undefined {
  const { tableWidth, columnWidthsPt } = structure;
  const count = columnWidthsPt.length;
  if (
    depth > 0 ||
    structure.layoutFixed ||
    !tableBordersCollapse(structure) ||
    structure.float ||
    content.verticalHolds.length > 0 ||
    (tableWidth.type !== 'pct' && tableWidth.type !== 'auto') ||
    count === 0 ||
    ownMinimums.length !== count
  )
    return undefined;
  const spanned =
    content.spans.length > 0
      ? spannedColumnNeeds(structure, content, ownMinimums, measurement)
      : undefined;
  if (content.spans.length > 0 && !spanned) return undefined;
  const preferredWidths = spanned?.preferred ?? content.preferredWidths;
  const minimums = spanned?.floors ?? ownMinimums;
  if (preferredWidths.length !== count) return undefined;
  const preferred: number[] = [];
  for (let column = 0; column < count; column++) {
    const width = preferredWidths[column];
    if (width === undefined || !Number.isFinite(width) || width <= 0) return undefined;
    preferred.push(width);
  }
  // The preferred widths must share the shape of the resolved grid; a grid that disagrees
  // with them keeps the resolver's geometry.
  let totalPt = 0;
  let preferredPt = 0;
  for (let column = 0; column < count; column++) {
    totalPt += columnWidthsPt[column]!;
    preferredPt += preferred[column]!;
  }
  const scale = totalPt / preferredPt;
  if (!(scale > 0) || !Number.isFinite(scale)) return undefined;
  const slack = ONE_TWIP_PT * Math.max(1, scale);
  for (let column = 0; column < count; column++)
    if (Math.abs(columnWidthsPt[column]! - preferred[column]! * scale) > slack) return undefined;
  // A table without a width of its own keeps a grid wider than its cells ask for.
  if (tableWidth.type === 'auto' && scale > 1)
    for (let column = 0; column < count; column++) preferred[column] = columnWidthsPt[column]!;
  // A legacy content-aligned table spans the text column plus its outer content insets.
  const outerMargins = contentAlignedReachPt(structure);
  // Fit w:tcW (CT_TblWidth, ECMA-376 Part 1, 17.4.71) to the same room
  // as w:tblGrid (CT_TblGrid, 17.4.48). For automatic w:tblW (CT_TblWidth,
  // 17.4.63), keep the sign of a left indent (w:tblInd, CT_TblWidth, 17.4.50).
  const indent = leadingIndentPt(structure);
  const reserved =
    tableWidth.type === 'auto' && !structure.bidiVisual ? indent : Math.max(0, indent);
  const roomPt = Math.max(0, contentWidthPt + outerMargins - reserved);
  // Minimums wider than the table keep their width, up to its room or the width it already
  // has, whichever is wider: an indent can leave the text column no room.
  const fitPt = Math.max(roomPt, totalPt);
  // Raised minimums that overflow it keep the ordinary fit.
  if (
    spanned?.raised &&
    minimums.reduce((sum, minimum) => sum + Math.max(minimum, MIN_COLUMN_PT), 0) > fitPt
  )
    return undefined;
  if (tableWidth.type === 'auto') {
    const spread = spreadPreferredColumns(preferred, minimums, roomPt, fitPt, {
      stretch: false,
      insets: content.insets,
    });
    if (!spread || !structure.autoOuterRulePt || !(preferredPt > roomPt)) return spread;
    const fitted = fitGridEdges(spread, minimums);
    // Rounding an edge must not break a word of a spanning cell either.
    return spanned?.spans.some(
      ({ from, count: covered, minimum }) => sumCols(fitted, from, from + covered) + 1e-8 < minimum
    )
      ? spread
      : fitted;
  }
  return tableWidth.value > 0
    ? spreadPreferredColumns(preferred, minimums, totalPt, fitPt, {
        stretch: true,
        insets: content.insets,
      })
    : undefined;
}

/**
 * Column widths for a top-level percentage autofit table whose every column has a
 * percentage preferred width and no absolute one, once a column widens to its minimum, or
 * `undefined` when another rule settles the table. The other columns give way in equal
 * parts (see {@link equalShareWidenedWidths}), so their content does not change the split.
 */
export function percentShareWidths(
  structure: SemanticTableStructure,
  content: Pick<
    AutofitColumnContent,
    'percentColumns' | 'preferredWidths' | 'spans' | 'verticalHolds'
  >,
  widths: readonly number[],
  minimums: readonly number[],
  targetPt: number,
  depth: number
): readonly number[] | undefined {
  if (
    content.spans.length > 0 ||
    minimums.length !== widths.length ||
    !sharesSettledPercentWidth(structure, content, widths, targetPt, depth)
  )
    return undefined;
  for (let column = 0; column < widths.length; column++) {
    if (content.percentColumns[column] !== true) return undefined;
    if (content.preferredWidths[column] !== undefined) return undefined;
  }
  return equalShareWidenedWidths(widths, minimums);
}

/** Whether a table is a top-level percentage autofit table that sits at its settled width. */
function sharesSettledPercentWidth(
  structure: SemanticTableStructure,
  content: Pick<AutofitColumnContent, 'verticalHolds'>,
  widths: readonly number[],
  targetPt: number,
  depth: number
): boolean {
  return (
    depth === 0 &&
    !structure.layoutFixed &&
    tableBordersCollapse(structure) &&
    !structure.float &&
    structure.tableWidth.type === 'pct' &&
    structure.tableWidth.value > 0 &&
    content.verticalHolds.length === 0 &&
    widths.length > 0 &&
    // Only a table that already sits at its settled width shares out what its columns gain.
    Math.abs(sumCols(widths, 0, widths.length) - targetPt) <= ONE_TWIP_PT
  );
}

/**
 * {@link percentShareWidths} for a table with w:gridSpan cells (CT_DecimalNumber, ECMA-376
 * Part 1 §17.4.17), where every w:tcW (CT_TblWidth, §17.4.71) and the w:tblW (§17.4.63) are
 * percentages (ST_TblWidth, §17.18.90).
 *
 * AutoFit enlarges the columns of a spanning cell to its minimum (ST_TblLayoutType, §17.18.87).
 * The clause describes a proportional reduction of the other columns; measured in modes 14 and
 * 15, they give up equal parts instead, as they do without spans. A column that only spanning
 * cells cover has no minimum of its own, so it gives way with the others. `minimums` are the
 * columns' own, before any span raises them.
 */
export function spannedPercentShareWidths(
  structure: SemanticTableStructure,
  content: Pick<
    AutofitColumnContent,
    'maximums' | 'measured' | 'percentOnly' | 'spans' | 'verticalHolds'
  >,
  widths: readonly number[],
  minimums: readonly number[],
  targetPt: number,
  depth: number
): readonly number[] | undefined {
  if (
    structure.textBox ||
    !content.percentOnly ||
    content.spans.length === 0 ||
    minimums.length !== widths.length ||
    !sharesSettledPercentWidth(structure, content, widths, targetPt, depth)
  )
    return undefined;
  return equalShareSpannedWidths(
    widths,
    minimums.map((minimum, column) => (content.measured[column] ? minimum : 0)),
    content.maximums,
    widestSpans(content.spans)
  );
}

const WIDTH_EPSILON_PT = 0.01;

/**
 * A nested fixed table's columns once they give way to fit the cell's room: each down to its
 * own content, measured as cells with any spacing gaps outside them. An explicit absolute width or a percentage above 100 can extend beyond the host cell.
 */
export function fixedNestedWidths(
  structure: SemanticTableStructure,
  contentWidthPt: number,
  minimumsOf: () => readonly number[]
): readonly number[] {
  const { tableWidth } = structure;
  // With fixed w:tblLayout (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52), a positive
  // absolute w:tblW (CT_TblWidth, §17.4.63) already sized the grid. Keep
  // it inside a narrower cell, including for w:tblpPr (CT_TblPPr, §17.4.57).
  if (tableWidth.type === 'dxa' && tableWidth.value > 0) return structure.columnWidthsPt;
  const overflow =
    tableWidth.type === 'pct' && tableWidth.value > 100
      ? (contentWidthPt * tableWidth.value) / 100
      : 0;
  const roomPt = Math.max(0, contentWidthPt - Math.max(0, leadingIndentPt(structure)), overflow);
  const columns = structure.columnWidthsPt;
  let total = 0;
  for (const width of columns) total += width;
  if (!(roomPt > 0) || total <= roomPt + WIDTH_EPSILON_PT) return columns;
  const minimums = minimumsOf();
  const gaps = spacingGapsPt(structure);
  const room = Math.max(0, roomPt - gaps);
  // No column is sized by content here: every one gives way from its stated width.
  const sizedByContent = columns.map(() => false);
  const cells = contentSizedWidths(
    spacedCellWidths(structure),
    sizedByContent,
    minimums,
    minimums,
    room,
    room,
    // No overflow evidence covers a nested fixed table: its columns keep only hairlines.
    { currentPt: room, insets: [] }
  );
  return gaps > 0 ? columnsAroundCells(cells, gaps) : cells;
}

/**
 * An automatic w:tblW (CT_TblWidth, ECMA-376 Part 1 §17.4.63) that shrinks
 * w:tcW preferences (CT_TblWidth, §17.4.71) for its outer rules resolves
 * shared w:gridCol edges (CT_TblGridCol, §17.4.16) in twips. Keep the
 * outer width and never round through a word's AutoFit minimum (§17.18.87).
 */
function fitGridEdges(widths: readonly number[], minimums: readonly number[]): readonly number[] {
  let edge = 0;
  let last = 0;
  const result: number[] = [];
  for (const [index, width] of widths.entries()) {
    edge += width;
    const next = index === widths.length - 1 ? edge : Math.round(edge * 20) / 20;
    const fitted = next - last;
    if (fitted + 1e-8 < minimums[index]! || fitted <= 0) return widths;
    result.push(fitted);
    last = next;
  }
  return result;
}

/**
 * A legacy automatic w:tblW (CT_TblWidth, ECMA-376 Part 1 §17.4.63)
 * can leave the proportions of the widest lines in w:tblGrid
 * (CT_TblGrid, §17.4.48). Keep those w:gridCol values (CT_TblGridCol,
 * §17.4.16) only when they still agree with the measured content. A
 * column at its word minimum is already fixed. The other columns share
 * what remains in proportion to their maximums (ST_TblLayoutType, §17.18.87).
 */
export function legacyProportionalGrid(
  table: SemanticTableStructure,
  content: AutofitColumnContent,
  minimums: readonly number[],
  available: number
): readonly number[] | undefined {
  const grid = table.columnWidthsPt;
  if (
    !table.legacyContentAlignment ||
    table.tableWidth.type !== 'auto' ||
    table.bidiVisual ||
    table.textBox ||
    table.alignment !== 'left' ||
    grid.length < 2 ||
    !content.sizedByContent.every(Boolean) ||
    content.verticalHolds.length ||
    content.spans.some((span) => span.count !== grid.length) ||
    Math.abs(grid.reduce((sum, w) => sum + w, 0) - available) > 0.025
  )
    return;
  // Short content must still shrink the table. A merged row can fill it
  // even when the individual columns together would be narrower.
  if (
    content.maximums.reduce((sum, w) => sum + w, 0) < available &&
    !content.spans.some((span) => (span.maximum ?? 0) >= available)
  )
    return;
  // Rounding to twips can leave one twip above a word minimum, or two
  // at a shared edge after the proportional distribution.
  let room = available;
  let total = 0;
  for (const [i, width] of grid.entries()) {
    if (width < minimums[i]! - 0.025) return;
    if (width <= minimums[i]! + 0.05) room -= width;
    else total += content.maximums[i]!;
  }
  if (!(total > 0)) return;
  for (const [i, width] of grid.entries()) {
    const share = (room * content.maximums[i]!) / total;
    if (Math.abs(width - Math.max(minimums[i]!, share)) > 0.1) return;
  }
  return grid;
}
