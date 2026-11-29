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
// a text box stays in flow whatever its `w:tblpPr` states, so no frame positions it.
//
// Floating tables in a row with the same `w:tblpPr` stack as one table
// (`table-float-stack.ts`). One frame positions the stack, and it holds the indent of the
// first table: each later table of the stack takes that indent and not its own.
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { TableFloatPosition } from './table-float-properties.ts';

/**
 * A later table of a stack of floating tables, to the first table of that stack.
 *
 * This is a record of the last block walk, not a cache: a table node alone does not say what
 * stands before it. It is correct while each walk that places floating tables records every
 * floating table it meets, in document order, before it reads a frame indent. The body walk
 * (`positionedTableAnchors`) and the cell walk (`cell-float-tables.ts`) do so. Floating tables
 * of a header or a footer do not stack, and never get a record.
 */
const stackLeaders = new WeakMap<object, object>();

/**
 * Record whether `table` stacks below `above`, the floating table right before it with the
 * same `w:tblpPr`. The code that walks a block list calls this for each floating table, in
 * document order, before it reads the table's structure. A table that stacks no longer loses
 * its record the same way.
 */
export function noteFloatStack(table: object, above: object | undefined): void {
  const leader = above && (stackLeaders.get(above) ?? above);
  // A table is never its own leader, whatever an earlier walk left behind.
  if (leader && leader !== table) stackLeaders.set(table, leader);
  else stackLeaders.delete(table);
}

/** The first table of the stack that `table` is a later table of, else `undefined`. */
export function floatStackLeader<Table extends object>(table: Table): Table | undefined {
  return stackLeaders.get(table) as Table | undefined;
}

/** The parts of a table structure that hold the frame indent. */
interface FramedStructure {
  readonly float?: TableFloatPosition;
  readonly floatFrameIndentPt?: number;
}

const stackFramed = new WeakMap<object, { readonly indentPt: number; readonly framed: object }>();

/**
 * `structure` with the frame indent of the first table of its stack in place of its own. The
 * result for one structure and one indent is one object, so a second read compares equal by
 * identity.
 */
export function withStackFrameIndent<Structure extends FramedStructure>(
  structure: Structure,
  leaderIndentPt: number
): Structure {
  const own = structure.floatFrameIndentPt ?? 0;
  if (own === leaderIndentPt) return structure;
  const known = stackFramed.get(structure);
  if (known?.indentPt === leaderIndentPt) return known.framed as Structure;
  const { float, floatFrameIndentPt: _own, ...rest } = structure;
  const authored = float && authoredFloat(float);
  const framed = {
    ...rest,
    ...(authored ? { float: withFrameIndent(authored, leaderIndentPt) } : {}),
    ...(leaderIndentPt === 0 ? {} : { floatFrameIndentPt: leaderIndentPt }),
  } as Structure;
  stackFramed.set(structure, { indentPt: leaderIndentPt, framed });
  return framed;
}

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

/** The float as the file states it: without a frame indent. */
function authoredFloat(float: TableFloatPosition): TableFloatPosition {
  const { frameIndentPt: _indent, ...authored } = float;
  if (!float.distances) return authored;
  return { ...authored, distances: { ...float.distances, left: authoredLeftDistancePt(float) } };
}

/** `w:leftFromText` as the file states it: the left distance without the frame indent. */
export function authoredLeftDistancePt(float: TableFloatPosition): number {
  return (float.distances?.left ?? 0) - (float.frameIndentPt ?? 0);
}
