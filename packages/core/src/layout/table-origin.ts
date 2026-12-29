import type {
  SemanticTableStructure,
  TableAnchorFrames,
  TableFloatPosition,
} from './semantic-table.ts';
import { legacyCenteredContentShiftPt } from './legacy-float-side-grid.ts';
import { legacyOuterHalfPt } from './legacy-table-border-insets.ts';
import { borderExtentPt } from './table-borders.ts';
import { cellContentInsets, contentInsets, simpleRulePt } from './table-cell-geometry.ts';
import {
  hasCompatibilityRule,
  spacedFloatingTableContentOrigin,
} from './compatibility/compatibility-rules.ts';
import { cellSpacingGapPt, tableBordersCollapse } from './table-cell-spacing.ts';

/**
 * ECMA-376 Part 1 §17.4.57, w:tblpPr (CT_TblPPr). The horizontal anchor
 * (ST_XAlign, §22.9.2.18) positions the frame. The table's own w:jc
 * (CT_JcTable, §17.4.28) aligns its grid inside that frame.
 *
 * With left alignment, equal outer w:tcMar margins (CT_TcMar, §17.4.68)
 * and no opening w:tcBorders side rules (CT_TcBorders, §17.4.66),
 * measured right and center positions put 15 twips after the grid.
 * Include this space only in placement. It never widens the columns.
 */
function trailingFrameSpacePt(structure: SemanticTableStructure, mode?: number): number {
  const spec = structure.float?.xSpec;
  if (
    (spec !== 'center' && spec !== 'right' && spec !== 'outside') ||
    structure.alignment !== 'left' ||
    structure.bidiVisual ||
    !tableBordersCollapse(structure) ||
    structure.outerRuleOffsetPt ||
    !hasCompatibilityRule(mode, 'floatingTableTrailingSpace')
  )
    return 0;
  const cells = structure.rows[0]?.cells;
  const first = cells?.[0];
  const last = cells?.at(-1);
  if (!first || !last || first.margins.left !== last.margins.right) return 0;
  const left = (first.contentBorders ?? first.borders).left;
  const right = (last.contentBorders ?? last.borders).right;
  return borderExtentPt(left) > 0 || borderExtentPt(right) > 0 ? 0 : 15 / 20;
}

/**
 * How far the first cell's content sits in from the left edge of a mode-14 floating table that
 * keeps its borders apart, or 0 where the table keeps its outer edge on its position.
 *
 * Captured tables have a fixed w:tblLayout (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52), an
 * absolute or automatic w:tblW (CT_TblWidth, §17.4.63), and a w:tblpX offset from the page or
 * margin (CT_TblPPr, §17.4.57). Their w:tblCellSpacing (CT_TblWidth, §17.4.43 in a row,
 * §17.4.45 in a table) is 0 to 120 twips. In all of them the first text starts at the offset:
 * the frame, the gap, the cell's own rule, and its margin all sit before it. This is where row
 * layout puts the content of a cell in grid column 0 (`cellSpacingGeometry`). Other shapes
 * have no captured output. The standard does not define this inset.
 */
function spacedFloatContentInsetPt(structure: SemanticTableStructure, mode?: number): number {
  const { float, tableWidth } = structure;
  const row = structure.rows[0];
  const first = row?.cells[0];
  if (
    !spacedFloatingTableContentOrigin(mode) ||
    !first ||
    first.gridColumn !== 0 ||
    !float ||
    float.xSpec ||
    float.horzAnchor === 'text' ||
    float.fromTextFrame ||
    float.frameIndentPt ||
    !structure.layoutFixed ||
    (tableWidth.type !== 'dxa' && tableWidth.type !== 'auto') ||
    structure.alignment !== 'left' ||
    structure.bidiVisual ||
    structure.textBox
  )
    return 0;
  return (
    (row.spacingFrame?.leftPt ?? 0) +
    cellSpacingGapPt(structure.cellSpacingPt) +
    cellContentInsets(first, false).left
  );
}

/**
 * Where a table's left edge sits, floated or not.
 *
 * Before mode 15 a floating table aligns its cell content, not its outer edges. A numeric
 * offset or a left or inside alignment, against any anchor, positions the first row's leading
 * cell content edge. A centered table centers its grid, and a fixed table with a margin or page
 * anchor then moves to center its content (`legacyCenteredContentShiftPt`). A right or outside
 * alignment, against any anchor, moves the table right by its own right cell margin, so its
 * content ends at the frame edge. A table whose wrap band already covers the text column's
 * leading edge keeps its outer edge, and so its place across the column. A table with separated
 * borders keeps its outer edge too, except in mode 14 (`spacedFloatContentInsetPt`).
 */
export function positionedTableOriginX(
  structure: SemanticTableStructure,
  frames: TableAnchorFrames,
  compatibilityMode?: number
): number {
  const float = structure.float;
  if (!float) return frames.text.left + tableOriginX(structure, frames.text.width);
  const width = structure.columnWidthsPt.reduce((sum, column) => sum + column, 0);
  // w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57) positions the outside
  // of the frame. Its grid starts half a side rule inside that frame.
  const frameWidth = width + trailingFrameSpacePt(structure, compatibilityMode);
  const origin = tableFloatOriginX(float, frameWidth, frames, structure.outerRuleOffsetPt);
  // A shared w:framePr (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) places
  // its leading edge before the w:tblCellMar (CT_TblCellMar, §17.4.42)
  // inset. The inside alignment (ST_XAlign, §22.9.2.18) uses the left
  // edge here, as it does in tableFloatOriginX.
  if (float.fromTextFrame && (!float.xSpec || float.xSpec === 'left' || float.xSpec === 'inside'))
    return origin;
  const first = structure.rows[0]?.cells[0];
  if (
    !hasCompatibilityRule(compatibilityMode, 'floatingTableContentOrigin') ||
    structure.bidiVisual
  )
    return origin;
  if (!tableBordersCollapse(structure))
    return origin - spacedFloatContentInsetPt(structure, compatibilityMode);
  // A right alignment moves by the table's own right cell margin, not a cell's `w:tcMar`.
  if (float.xSpec === 'right' || float.xSpec === 'outside') {
    // The band is the frame's: the left distance holds the frame indent.
    if (origin - (float.distances?.left ?? 0) <= frames.text.left) return origin;
    return origin + structure.defaultMargins.right;
  }
  if (float.xSpec === 'center')
    return origin + legacyCenteredContentShiftPt(structure, compatibilityMode);
  if (!first || first.gridColumn !== 0) return origin;
  // Any anchor (17.18.35, 17.18.100), with a `w:tblpX` offset or a left or inside alignment: the
  // leading cell content edge takes the position, and the outer edge may leave the sheet.
  // A cell that shares its grid lines (`legacyFloatSharesGrid`) measures its margin from the
  // center of its rule. Where `outerRuleOffsetPt` is set, the grid already moved by that half.
  const shared = first.centeredSideRules === true && structure.outerRuleOffsetPt === undefined;
  const borders = first.contentBorders ?? first.borders;
  return origin - contentInsets(first.margins, borders, false, true, false, shared).left;
}

/**
 * The content inset of a legacy content-aligned table on its visual left: the margin of that
 * cell, or its centred outer rule's inner half where the margin is narrower. The content edge
 * of the reading-order leading side meets the text edge; the trailing side of a right-to-left
 * table places by its margin alone, so `placement` gives the margin there.
 */
export function legacyLeadingInsetPt(
  structure: SemanticTableStructure,
  use: 'width' | 'placement' = 'width'
): number {
  // Right-to-left rows keep document order with physical sides: the last cell is visual left.
  const cell = structure.bidiVisual ? structure.rows[0]?.cells.at(-1) : structure.rows[0]?.cells[0];
  const margin = cell?.margins.left ?? 0;
  if (structure.bidiVisual && use === 'placement') return margin;
  const rule = (cell?.contentBorders ?? cell?.borders)?.left;
  const half = simpleRulePt(rule) / 2;
  return Math.max(
    margin,
    use === 'placement' && !structure.float && tableBordersCollapse(structure)
      ? legacyOuterHalfPt(rule, half)
      : half
  );
}

/**
 * The visual right counterpart of {@link legacyLeadingInsetPt}. A right-to-left table's
 * leading side is its visual right, so its content edge meets the text edge there.
 */
export function legacyTrailingInsetPt(structure: SemanticTableStructure): number {
  const cell = structure.bidiVisual ? structure.rows[0]?.cells[0] : structure.rows[0]?.cells.at(-1);
  const margin = cell?.margins.right ?? 0;
  return Math.max(margin, simpleRulePt((cell?.contentBorders ?? cell?.borders)?.right) / 2);
}

/**
 * How far a table reaches past the text column, both sides together, when it puts the content
 * of its outer cells on the text edges: its outer content insets. Other tables reach nothing.
 */
export function contentAlignedReachPt(structure: SemanticTableStructure): number {
  if (!structure.legacyContentAlignment && structure.legacyContentOffsetPt === undefined) return 0;
  return legacyLeadingInsetPt(structure) + legacyTrailingInsetPt(structure);
}

/** The table indent of an autofit table, which moves only a table aligned to its leading edge. */
export function leadingIndentPt(structure: SemanticTableStructure): number {
  const leading = structure.bidiVisual ? 'right' : 'left';
  // A negative indent moves a top-level table into the margin, which adds room. A floating
  // table is placed by its own position (`table-float-frame.ts`), so its indent takes no room
  // from the text column.
  if (structure.float) return 0;
  return structure.alignment === leading ? structure.indentPt : 0;
}

/**
 * Where a table's left edge sits inside the box that contains it.
 *
 * Ordinary left-aligned tables start at their indent, which may be negative and is not
 * limited to the remaining width. Centered and right-aligned left-to-right tables use the
 * remaining width and ignore the indent. `outerRuleOffsetPt` then moves the grid inward by
 * half the outer side rule where the table puts that rule's outer edge on the aligned edge.
 * For a supported mode-14 fixed table, that offset instead aligns the first cell's content.
 * A legacy content-aligned table instead puts the content edge of its leading or trailing
 * cell on the aligned edge of the text column; its indent still applies from the leading edge.
 */
export function tableOriginX(structure: SemanticTableStructure, containerWidthPt: number): number {
  return alignedOriginX(structure, containerWidthPt) + (structure.textBoxBidiShiftPt ?? 0);
}

function alignedOriginX(structure: SemanticTableStructure, containerWidthPt: number): number {
  const width = structure.columnWidthsPt.reduce((sum, column) => sum + column, 0);
  const slack = containerWidthPt - width;
  if (!Number.isFinite(slack)) return 0;
  if (structure.legacyContentAlignment && structure.alignment !== 'center') {
    // The leading or trailing cell's content edge sits on the aligned text edge. The indent
    // moves the table from its leading edge.
    const last = structure.rows[0]?.cells.at(-1)?.margins.right ?? 0;
    const first = legacyLeadingInsetPt(structure, 'placement');
    // A text box puts the trailing outer edge on the trailing text edge, in either direction.
    if (structure.alignment === 'left' && structure.bidiVisual)
      return structure.legacyTrailingOuterEdge ? 0 : -first;
    if (structure.alignment === 'left') return structure.indentPt - first;
    if (structure.bidiVisual) return slack + legacyTrailingInsetPt(structure) - structure.indentPt;
    return structure.legacyTrailingOuterEdge ? slack : slack + last;
  }
  const ruleOffset = structure.outerRuleOffsetPt ?? 0;
  if (structure.alignment === 'center') {
    // w:jc (CT_JcTable, ECMA-376 Part 1 §17.4.28) centers the outside
    // borders. An inline percentage grid can have unequal outer strokes.
    const inlinePercent =
      structure.tableWidth.type === 'pct' && !structure.float && !structure.legacyContentAlignment;
    return (
      slack / 2 +
      (structure.bidiVisual || !tableBordersCollapse(structure) || inlinePercent ? ruleOffset : 0)
    );
  }
  // A bidiVisual table aligned to its leading (right) edge measures the indent from that edge.
  if (structure.alignment === 'right')
    return structure.bidiVisual ? slack - structure.indentPt + ruleOffset : slack + ruleOffset;
  if (structure.bidiVisual) return ruleOffset;
  // Captured controls apply the whole indent whatever the table width: a negative indent
  // pulls the table into the leading margin, and a positive one can push it past the
  // trailing edge. `readTableIndentPt` bounds the value. A legacy table moves out further
  // for a conditional left cell margin (`legacyConditionalLeadingShiftPt`).
  return structure.indentPt + ruleOffset - (structure.legacyConditionalShiftPt ?? 0);
}

/**
 * Where a floated table's left edge sits, in the coordinates layout reports boxes in.
 *
 * `w:tblpXSpec` aligns the table inside its anchor box; `w:tblpX` offsets it from that
 * box's leading edge instead. `inside`/`outside` are the mirrored-margin spellings of
 * `left`/`right` and render as those — the odd/even page flip they ask for only exists in
 * a document with mirrored margins, which this layout does not model.
 *
 * `float.frameIndentPt` is the table indent that the table's positioning frame holds
 * (`table-float-frame.ts`): the alignment or offset places a frame that much wider than the
 * table, and the table starts that far after the frame's left edge.
 *
 * A `w:tblpX` offset or an indent keeps the table's leading edge between the two edges of the
 * sheet whatever the file states, so a hostile value cannot place the table an unbounded way
 * off. A centered or right-aligned table can be wider than the space before its anchor edge.
 * `w:tblpPr` (CT_TblPPr, ECMA-376 Part 1 §17.4.57) then still aligns the entire frame to its
 * anchor (ST_XAlign, §22.9.2.18; ST_HAnchor, §17.18.35), so the table can start before the
 * sheet. Its own width bounds that position. A shared `w:framePr` keeps the sheet edge.
 */
export function tableFloatOriginX(
  float: TableFloatPosition,
  tableWidthPt: number,
  frames: TableAnchorFrames,
  insetPt = 0
): number {
  const frame = frames[float.horzAnchor];
  const frameIndentPt = float.frameIndentPt ?? 0;
  const slack = frame.width - (tableWidthPt + frameIndentPt + 2 * insetPt);
  let minimum = frames.page.left;
  let x: number;
  if (float.xSpec === 'center') x = frame.left + slack / 2;
  else if (float.xSpec === 'right' || float.xSpec === 'outside') x = frame.left + slack;
  else if (float.xSpec) x = frame.left;
  else x = frame.left + float.xPt;
  x += frameIndentPt + insetPt;
  if (!Number.isFinite(x)) return frame.left;
  if (!float.fromTextFrame && float.xSpec && float.xSpec !== 'left' && float.xSpec !== 'inside') {
    // Where the alignment alone puts the grid. A negative indent moves it no further out.
    const room = slack + frameIndentPt;
    const aligned = frame.left + (float.xSpec === 'center' ? room / 2 : room) + insetPt;
    minimum = Math.min(minimum, aligned);
  }
  const pageRight = frames.page.left + frames.page.width;
  return Math.max(minimum, Math.min(x, pageRight));
}

/**
 * How far a centered top-level AutoFit table with an absolute width may reach past the text
 * column, both sides together, before compatibility mode 15: its outer content insets. Its
 * stated width still decides while its columns fit; columns that need more than the text
 * column fill it with their content edges on the text edges, and the table stays centered.
 *
 * Measured with 5.4pt cell margins in a 468pt column: a 450pt table whose columns need 531pt
 * spans 479pt, from 5.5pt before the column to 5.5pt past it, in modes 11 to 14. Mode 15 keeps
 * the 468pt column. Right-to-left, spaced, fixed, floating and text-box tables reach nothing,
 * for want of evidence.
 */
export function centeredLegacyReachPt(
  structure: SemanticTableStructure,
  compatibilityMode: number | undefined,
  depth: number
): number {
  if (
    !hasCompatibilityRule(compatibilityMode, 'fixedTableContentEdgeOrigin') ||
    depth !== 0 ||
    structure.alignment !== 'center' ||
    structure.tableWidth.type !== 'dxa' ||
    structure.layoutFixed ||
    structure.float ||
    structure.textBox ||
    structure.bidiVisual ||
    !tableBordersCollapse(structure)
  )
    return 0;
  return legacyLeadingInsetPt(structure) + legacyTrailingInsetPt(structure);
}
