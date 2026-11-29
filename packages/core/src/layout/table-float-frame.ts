// The positioning frame of a floating table that states a table indent.
//
// `w:tblpPr` (17.4.57, CT_TblPPr) positions a floating table, and "for relative positioning
// (e.g. center), the positioning of the table is relative to its entire frame". Before
// compatibility mode 15 that frame also holds the table indent (`w:tblInd`, 17.4.50,
// CT_TblWidth): the frame is the indent wider than the table, the table starts the indent
// after the frame's left edge, and text wraps around the frame. So, for a positive indent:
//
// - a left or inside alignment, or a `w:tblpX` offset, moves the table right by the indent;
// - a right or outside alignment keeps the table, and text on its left ends the indent
//   sooner;
// - a centered table moves right by half the indent, and text clears it by half the indent
//   more on each side.
//
// A negative indent does the reverse: the frame is narrower than the table, so text on the
// left of the table ends inside the table's left edge. From mode 15 on, and for a
// right-to-left table (`w:bidiVisual`, 17.4.1) in every mode, the indent of a floating table
// does nothing.
//
// In a table cell only a positive indent widens the frame. A negative indent does nothing
// there, for a floating table as for a table in flow: a nested table never starts before the
// place a zero indent gives it (`readIndentPt` in `semantic-table.ts` reads it so). A table in
// a text box is a top-level table of that story, so its indent keeps its sign.
//
// Two floating tables in a row with the same `w:tblpPr` stack as one group. Each table here
// takes its own indent; the indents of such a group are not resolved together.
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { TableFloatPosition } from './table-float-properties.ts';

/**
 * How far a floating table starts after the left edge of its positioning frame: its table
 * indent where the frame holds one, else `0`. `indentPt` is the stated indent, direct, from
 * the first row's exception (17.4.51) or from the table style, already bounded by its reader.
 *
 * A frame is never narrower than nothing: an indent more negative than the table is wide
 * counts as the table width.
 */
export function floatFrameIndentPt(table: {
  readonly indentPt: number;
  readonly tableWidthPt: number;
  readonly bidiVisual: boolean;
  readonly compatibilityMode: number | undefined;
}): number {
  if (table.bidiVisual || !Number.isFinite(table.indentPt)) return 0;
  if (!hasCompatibilityRule(table.compatibilityMode, 'floatingTableIndentFrame')) return 0;
  const widthPt = Number.isFinite(table.tableWidthPt) ? Math.max(0, table.tableWidthPt) : 0;
  // `+ 0` turns `-0` into zero.
  return Math.max(-widthPt, table.indentPt) + 0;
}

/**
 * The float with its left text distance measured from the table grid rather than from the
 * frame: `w:leftFromText` plus the frame indent. Every wrap band and overlap test reads the
 * distances from the grid, so they follow the frame without a second term.
 */
export function withFrameIndent(
  float: TableFloatPosition,
  frameIndentPt: number
): TableFloatPosition {
  if (frameIndentPt === 0) return float;
  const distances = float.distances ?? { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    ...float,
    distances: { ...distances, left: distances.left + frameIndentPt },
    frameIndentPt,
  };
}

/** `w:leftFromText` as the file states it: the left distance without the frame indent. */
export function authoredLeftDistancePt(float: TableFloatPosition): number {
  return (float.distances?.left ?? 0) - (float.frameIndentPt ?? 0);
}
