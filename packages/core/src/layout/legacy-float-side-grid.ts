// Which floating tables measure their cells from the centers of the grid lines before
// compatibility mode 15.
//
// Captured tables in modes 12 and 14, and without a stated mode, have an absolute w:tblW
// (CT_TblWidth, ECMA-376 Part 1 §17.4.63), single w:tblBorders (CT_TblBorders, §17.4.38) or
// w:tcBorders (CT_TcBorders, §17.4.66), and page, margin, and text anchors in w:tblpPr
// (CT_TblPPr, §17.4.57). Each cell side takes the larger of its margin (w:tblCellMar,
// CT_TblCellMar, §17.4.42; w:tcMar, CT_TcMar, §17.4.68) and half its resolved rule. Rules of
// 0.5, 1, and 1.5pt can differ inside one table. A `nil` or omitted side (CT_Border, §17.3.4)
// has no rule, so that side takes its margin alone. The standard does not define this inset.
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { SideRuleTableShape } from './legacy-table-side-rules.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { borderExtentPt, reservedStrokePt, type TableBorderSide } from './table-borders.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

/** A plain single rule that reserves space. `line` marks a dashed or compound pattern. */
function plainRule(side: TableBorderSide): boolean {
  return (
    side.state === 'edge' && side.style === 'single' && !side.line && reservedStrokePt(side) > 0
  );
}

/** A cell side's margin, or half its rule where the margin is narrower. */
function sideInsetPt(marginPt: number, rule: TableBorderSide): number {
  return Math.max(marginPt, borderExtentPt(rule) / 2);
}

interface PlainSideGrid {
  /** The table shows at least one side rule. */
  readonly ruled: boolean;
  /** The smallest right inset of the cells that end each row. */
  readonly trailingInsetPt: number;
}

/**
 * The side facts of rows that cover the whole w:tblGrid (CT_TblGrid, §17.4.48) with only plain
 * side rules, else `null`. A w:gridSpan cell (§17.4.17) counts once. A w:vMerge continuation
 * (CT_VMerge, §17.4.84) shows the sides of the cell that starts the merge.
 */
function plainSideGrid(rows: readonly SemanticTableRow[], columns: number): PlainSideGrid | null {
  let ruled = false;
  let trailingInsetPt = Infinity;
  for (const row of rows) {
    let next = 0;
    for (const cell of row.cells) {
      if (cell.gridColumn !== next) return null;
      next += cell.gridSpan;
      if (cell.vMergeContinue) continue;
      const { left, right } = cell.contentBorders ?? cell.borders;
      for (const side of [left, right]) {
        if (side.state !== 'edge') continue;
        if (!plainRule(side)) return null;
        ruled = true;
      }
      if (next === columns)
        trailingInsetPt = Math.min(trailingInsetPt, sideInsetPt(cell.margins.right, right));
    }
    if (next !== columns) return null;
  }
  return { ruled, trailingInsetPt };
}

/**
 * True for a legacy left-to-right floating table that shares its grid lines with its cell
 * margins. The caller has excluded separated borders. A dashed, thick, compound, or zero-width
 * side rule, a skipped grid column, a text box, and a w:framePr position (CT_FramePr,
 * §17.3.1.11) keep the full-rule inset, for want of evidence. A table without side rules
 * has no inset to share.
 */
export function legacyFloatSharesGrid(
  rows: readonly SemanticTableRow[],
  table: SideRuleTableShape
): boolean {
  return (
    table.floating &&
    table.depth === 0 &&
    table.widthType === 'dxa' &&
    !table.bidiVisual &&
    !table.textBox &&
    !table.textFrame &&
    hasCompatibilityRule(table.compatibilityMode, 'legacySharedGridLineSideRules') &&
    plainSideGrid(rows, table.columnWidthsPt.length)?.ruled === true
  );
}

/** One walk per resolved row list: every page break and wrap test asks for the origin again. */
const centeredGrids = new WeakMap<readonly SemanticTableRow[], PlainSideGrid | null>();

/**
 * How far a legacy centered floating table moves right of its centered grid, in points.
 *
 * Captured tables in modes 12 and 14 with w:tblpXSpec="center" (ST_XAlign, §22.9.2.18), a text
 * or page vertical anchor (ST_VAnchor, §17.18.100), and a margin or page horizontal anchor
 * (ST_HAnchor, §17.18.35) center their content between two insets. The leading inset is the
 * first row's first cell's. The trailing inset is the smallest one of the cells that end a
 * row. A w:gridSpan cell (§17.4.17) ends a row where its span does, and a w:vMerge cell
 * (CT_VMerge, §17.4.84) counts once, by the cell that starts it. Each inset is the larger of
 * the margin and half the side rule. The column widths do not change.
 *
 * The captured tables have a fixed w:tblLayout (CT_TblLayoutType, §17.4.52), an absolute or
 * automatic w:tblW (CT_TblWidth, §17.4.63), and no w:jc (CT_JcTable, §17.4.28) or a centered
 * one. Other tables, such as those with a table indent, keep their grid centered.
 */
export function legacyCenteredContentShiftPt(
  structure: SemanticTableStructure,
  compatibilityMode: number | undefined
): number {
  const { float, rows } = structure;
  if (
    float?.xSpec !== 'center' ||
    float.horzAnchor === 'text' ||
    (float.vertAnchor !== 'text' && float.vertAnchor !== 'page') ||
    float.fromTextFrame ||
    float.frameIndentPt ||
    !structure.layoutFixed ||
    (structure.tableWidth.type !== 'dxa' && structure.tableWidth.type !== 'auto') ||
    (structure.alignment !== 'left' && structure.alignment !== 'center') ||
    structure.bidiVisual ||
    structure.textBox ||
    !tableBordersCollapse(structure) ||
    !hasCompatibilityRule(compatibilityMode, 'floatingTableContentOrigin')
  )
    return 0;
  const first = rows[0]?.cells[0];
  if (!first) return 0;
  let grid = centeredGrids.get(rows);
  if (grid === undefined) {
    grid = plainSideGrid(rows, structure.columnWidthsPt.length);
    centeredGrids.set(rows, grid);
  }
  if (!grid) return 0;
  const leadingInsetPt = sideInsetPt(
    first.margins.left,
    (first.contentBorders ?? first.borders).left
  );
  return (grid.trailingInsetPt - leadingInsetPt) / 2;
}
