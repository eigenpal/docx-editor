// How an autofit table with a preferred width on every column settles: from those preferred
// widths, not from the grid the width resolver already scaled to the table's width.
import type { SemanticTableCell, SemanticTableStructure } from './semantic-table.ts';
import {
  contentSizedWidths,
  equalShareWidenedWidths,
  spreadPreferredColumns,
} from './table-autofit-distribution.ts';
import { columnsAroundCells, spacedCellWidths, spacingGapsPt } from './table-cell-spacing.ts';
import type { AutofitColumnContent } from './table-autofit-column-content.ts';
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

/**
 * Column widths for a top-level autofit table whose every column has an absolute preferred
 * width, or `undefined` when another rule settles the table.
 *
 * A percentage table settles at the width the resolver gave it, which is its share of its
 * reference box. A table without a width of its own takes its preferred widths, and gives
 * way only where they do not fit its room. Either way the columns start at their preferred
 * widths raised to their minimums (see {@link spreadPreferredColumns}). A nested table keeps
 * the proportional geometry the resolver gives it.
 */
export function preferredSpreadWidths(
  structure: SemanticTableStructure,
  content: Pick<AutofitColumnContent, 'insets' | 'preferredWidths' | 'spans' | 'verticalHolds'>,
  minimums: readonly number[],
  contentWidthPt: number,
  depth: number
): readonly number[] | undefined {
  const { tableWidth, columnWidthsPt } = structure;
  const { preferredWidths } = content;
  const count = columnWidthsPt.length;
  if (
    depth > 0 ||
    structure.layoutFixed ||
    structure.cellSpacingPt !== 0 ||
    structure.float ||
    content.spans.length > 0 ||
    content.verticalHolds.length > 0 ||
    (tableWidth.type !== 'pct' && tableWidth.type !== 'auto') ||
    count === 0 ||
    preferredWidths.length !== count ||
    minimums.length !== count
  )
    return undefined;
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
  if (tableWidth.type === 'auto') {
    const spread = spreadPreferredColumns(preferred, minimums, roomPt, fitPt, {
      stretch: false,
      insets: content.insets,
    });
    return spread && structure.autoOuterRulePt && preferredPt > roomPt
      ? fitGridEdges(spread, minimums)
      : spread;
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
  const count = widths.length;
  if (
    depth > 0 ||
    structure.layoutFixed ||
    structure.cellSpacingPt !== 0 ||
    structure.float ||
    structure.tableWidth.type !== 'pct' ||
    !(structure.tableWidth.value > 0) ||
    content.spans.length > 0 ||
    content.verticalHolds.length > 0 ||
    count === 0 ||
    minimums.length !== count
  )
    return undefined;
  let totalPt = 0;
  for (let column = 0; column < count; column++) {
    if (content.percentColumns[column] !== true) return undefined;
    if (content.preferredWidths[column] !== undefined) return undefined;
    totalPt += widths[column]!;
  }
  // Only a table that already sits at its settled width shares out what its columns gain.
  if (Math.abs(totalPt - targetPt) > ONE_TWIP_PT) return undefined;
  return equalShareWidenedWidths(widths, minimums);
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
