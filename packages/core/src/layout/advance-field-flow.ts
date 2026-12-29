// Line layout of the ADVANCE field (ECMA-376 Part 1, 17.16.5.2). The marker piece comes from the
// field projection (`advance-field.ts`). `breakParagraph` calls the helpers here.
//
// The rule:
//
// - The moves of all ADVANCE fields on a line add up. They end at the end of the line, at a
//   wrap or a manual break, so the next line starts unmoved. A field that ends its line moves
//   the text that wraps after it down or up on the next line; its pen move stays on its line.
// - `\r` and `\l` move the pen. After a pen move, a word that does not fit wraps whole. `\x`
//   puts the pen at a distance from the left edge of the column or table cell, not from the
//   paragraph indent. The move takes line width, so it counts in line breaking and in
//   alignment. A pen target past the line end is not modeled.
// - `\d` and `\u` move the baseline of the text after the field, as a `w:position` offset
//   (`CT_SignedHpsMeasure`, 17.3.2.24) does, and the line box grows the same way. The field
//   itself keeps its run's ascent on the line, with no descent: lowered text keeps the line top,
//   and text raised from the line start gives up the descent. The paragraph mark or the manual
//   line break that ends the line moves too, so a field at the line end still makes it taller.
//   A line that opens with vertical fields takes a measured box instead, where each field of a
//   sequence counts and the mark does not (`advance-line-box.ts`).
// - A field result after the field moves with the text while it fits on the line. A result that
//   wraps is one model unit that cannot split at the wrap, so it does not move.
// - Pictures and other objects after the field do not move: the field moves text only.
// - A right-to-left paragraph keeps its pen: horizontal moves there are not modeled.
//
// The vertical move needs the line ends. `breakParagraph` breaks the paragraph once, takes the
// line ranges from that result (`advanceShiftsOf`), and breaks it again with the text after
// each field moved (`withAdvanceShifts`). The move changes no width, but a taller line can meet
// a float and wrap earlier. So each pass takes the ranges again from its own lines, and the
// breaks stop when the ranges hold (`advanceRebreakFlow`). When they still change after
// MAX_ADVANCE_BREAK_PASSES passes, one last pass applies no vertical move at all: no shifted
// text, no field ascent, and no moved line end.
//
// The summed moves of a line, and the pen, stay within MAX_ADVANCE_PT of their start, so no
// number of fields makes geometry without a bound.
import { MAX_ADVANCE_PT } from './advance-field.ts';
import {
  fitLeadingAdvanceLine,
  isPlainRunStyle,
  type AdvanceLineFlow,
  type LeadingAdvanceField,
} from './advance-line-box.ts';
import type { CellAnchorScope } from './cell-anchor-layout.ts';
import { ignoreCellColumnBreaks } from './table-cell-column-breaks.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { growLineMetrics, type PendingLine } from './pending-line.ts';
import type { ResolvedRunStyle } from './run-style.ts';
import { lineBoxMetrics } from './run-text-effect-extent.ts';
import type { TextMeasurer } from './semantic-records.ts';

/** Text in `[start, end)` moves up by `risePt` (negative moves down), as `w:position` does. */
export interface AdvanceShift {
  readonly start: number;
  readonly end: number;
  readonly risePt: number;
}

/** A vertical field that ended its line: its move and its ascent go to the next line. */
export interface CarriedAdvance {
  /** Model offset where the next line starts. */
  readonly lineStart: number;
  /** The field run's style, whose ascent the next line keeps. */
  readonly style: ResolvedRunStyle;
}

/** The shift ranges of one break pass, and how many passes made them. */
export interface AdvanceShiftPlan {
  readonly ranges: readonly AdvanceShift[];
  readonly carried: readonly CarriedAdvance[];
  readonly pass: number;
}

/**
 * Extra break passes with moves after the first, at most. A pass whose ranges hold ends the loop
 * sooner, and a last pass without vertical moves follows when the ranges never hold.
 */
export const MAX_ADVANCE_BREAK_PASSES = 3;

const clampPt = (value: number): number =>
  Math.max(-MAX_ADVANCE_PT, Math.min(MAX_ADVANCE_PT, value));

/** The placement of ADVANCE markers on the line being built. */
export interface AdvancePlacement {
  /**
   * Apply a marker piece to the open line, and tell whether the pen moved. `indentFromColumn`
   * is the paragraph indent from the column or cell edge, plus the first-line offset. Other
   * pieces are left alone.
   */
  readonly place: (
    piece: FieldAwarePiece,
    indentFromColumn: number,
    lineAvailable: () => number
  ) => boolean;
  /**
   * Grow the open line by its moved end: the paragraph mark on the last line, or a manual line
   * break. Call it just before the line closes.
   */
  readonly growLineEnd: (endStyle: ResolvedRunStyle) => void;
  /**
   * Before the open line closes: keep the ascent of a field that ended the line before, or fit
   * the line to the fields that open it. `lineWhole` tells whether no float narrows the line.
   */
  readonly closeLine: (lineWhole?: () => boolean) => void;
}

/**
 * The placement for one break pass. It holds the line it last saw, the summed drop of the fields
 * on that line, and the fields that open it. A new line object resets them. Everything that crosses
 * lines or passes comes in `flow.advanceShifts`: the shift ranges and the carried fields from
 * the pass before, and the pass number, which turns the vertical move off for the last pass.
 */
export function createAdvancePlacement(
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  openLine: () => PendingLine,
  rtl: boolean,
  flow: ({ readonly advanceShifts?: AdvanceShiftPlan } & AdvanceLineFlow) | undefined
): AdvancePlacement {
  let tracked: PendingLine | null = null;
  let dropPt = 0;
  // The vertical fields before the line's text; null when another field excludes the line.
  let leading: LeadingAdvanceField[] | null = null;
  // The last pass, after the passes are spent, moves nothing vertically (see the header).
  const vertical = (flow?.advanceShifts?.pass ?? 0) <= MAX_ADVANCE_BREAK_PASSES;
  const growAscent = (line: PendingLine, style: ResolvedRunStyle) => {
    const ascent = measurer.lineMetrics(style).baseline;
    growLineMetrics(line, { height: ascent, baseline: ascent });
  };
  return {
    place(piece, indentFromColumn, lineAvailable) {
      const spec = piece.advance;
      if (!spec) return false;
      const line = openLine();
      if (tracked !== line) {
        // A new line object: the moves of the line before end with it.
        tracked = line;
        dropPt = 0;
        leading = [];
      }
      const beforePt = dropPt;
      if (vertical && spec.dropPt !== 0) {
        dropPt = clampPt(dropPt + spec.dropPt);
        growAscent(line, piece.style);
      }
      const opens = line.spans.length === 0 && line.drawings.length === 0;
      if (spec.rightPt !== 0 || spec.columnXPt !== undefined) leading = null;
      else if (spec.dropPt !== 0 || (spec.zeroDrop && opens)) {
        if (opens && isPlainRunStyle(piece.style))
          leading?.push({ style: piece.style, beforePt, afterPt: dropPt });
        else leading = null;
      }
      if (rtl || (spec.rightPt === 0 && spec.columnXPt === undefined)) return false;
      const target =
        spec.columnXPt === undefined
          ? line.width + spec.rightPt
          : spec.columnXPt - indentFromColumn;
      // A target past the line end is not modeled: the move does not apply.
      if (target > line.width && target > lineAvailable()) return false;
      line.width = Math.max(-MAX_ADVANCE_PT, target);
      line.penMoved = true;
      return true;
    },
    growLineEnd(endStyle) {
      const line = openLine();
      if (tracked !== line || dropPt === 0) return;
      const mark = lineBoxMetrics(measurer, endStyle);
      growLineMetrics(line, { height: mark.height, baseline: mark.baseline - dropPt });
    },
    closeLine(lineWhole = () => true) {
      const line = openLine();
      const carried = flow?.advanceShifts?.carried.find((entry) => entry.lineStart === line.start);
      if (vertical && carried && line.spans.length > 0) growAscent(line, carried.style);
      else if (vertical && !carried && !rtl && tracked === line && leading?.length)
        fitLeadingAdvanceLine(line, leading, measurer, flow, lineWhole);
    },
  };
}

/**
 * The text ranges that the vertical ADVANCE moves shift on each line of a break, or undefined
 * when no line has one. A marker belongs to the line whose range holds its offset.
 *
 * A field result is one model unit. When it wraps, its later lines show spans that start
 * before their line, and the unit cannot split at the wrap: such a unit is left out of the
 * ranges, so the result does not move. A result that fits on its line moves with the text.
 */
export function advanceShiftsOf(
  lines: readonly Pick<PendingLine, 'start' | 'end' | 'spans'>[],
  pieces: readonly FieldAwarePiece[]
): Pick<AdvanceShiftPlan, 'ranges' | 'carried'> | undefined {
  const markers = pieces
    .filter((piece) => piece.advance && piece.advance.dropPt !== 0)
    .sort((a, b) => a.start - b.start);
  if (markers.length === 0) return undefined;
  const wrappedUnits = new Set<number>();
  for (const line of lines) {
    for (const span of line.spans) {
      if (span.range.start < line.start) wrappedUnits.add(span.range.start);
    }
  }
  const shifts: AdvanceShift[] = [];
  const push = (start: number, end: number, risePt: number) => {
    // Cut every wrapped unit out of the range.
    let from = start;
    for (const unit of [...wrappedUnits]
      .filter((u) => u >= start && u < end)
      .sort((a, b) => a - b)) {
      if (unit > from) shifts.push({ start: from, end: unit, risePt });
      from = unit + 1;
    }
    if (end > from) shifts.push({ start: from, end, risePt });
  };
  const carriedFields: CarriedAdvance[] = [];
  let next = 0;
  let carried = 0;
  let carriedStyle: ResolvedRunStyle | undefined;
  lines.forEach((line, index) => {
    while (next < markers.length && markers[next]!.start < line.start) next += 1;
    let drop = carried;
    // The drop of the fields after the line's last text: it carries when the line ends there.
    let trailing = carried;
    if (carried !== 0 && carriedStyle)
      carriedFields.push({ lineStart: line.start, style: carriedStyle });
    carried = 0;
    let from = line.start;
    while (next < markers.length && markers[next]!.start < line.end) {
      const marker = markers[next]!;
      next += 1;
      if (marker.start > from) {
        if (drop !== 0) push(from, marker.start, -drop);
        trailing = 0;
      }
      drop = clampPt(drop + marker.advance!.dropPt);
      trailing = clampPt(trailing + marker.advance!.dropPt);
      carriedStyle = marker.style;
      from = marker.end;
    }
    if (from < line.end) {
      if (drop !== 0) push(from, line.end, -drop);
    } else if (index + 1 < lines.length) {
      carried = trailing;
    }
  });
  return shifts.length > 0 ? { ranges: shifts, carried: carriedFields } : undefined;
}

/** A paragraph's pieces for one break pass: cell column breaks dropped, ADVANCE moves applied. */
export function paragraphPieces(
  pieces: readonly FieldAwarePiece[],
  flow:
    | {
        readonly cellAnchorScope?: Pick<CellAnchorScope, 'inTableCell'>;
        readonly advanceShifts?: AdvanceShiftPlan;
      }
    | undefined
): readonly FieldAwarePiece[] {
  const inTableCell = flow?.cellAnchorScope?.inTableCell === true;
  return withAdvanceShifts(
    ignoreCellColumnBreaks(pieces, inTableCell),
    flow?.advanceShifts?.ranges
  );
}

function sameRanges(
  a: readonly AdvanceShift[] | undefined,
  b: readonly AdvanceShift[] | undefined
): boolean {
  if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0);
  return (
    a.length === b.length &&
    a.every((x, i) => x.start === b[i]!.start && x.end === b[i]!.end && x.risePt === b[i]!.risePt)
  );
}

/**
 * The flow for one more break pass, or undefined when the ranges of these lines are the ranges
 * the pass used (none at all for a paragraph without a vertical move), or the passes are spent.
 */
export function advanceRebreakFlow<F extends { readonly advanceShifts?: AdvanceShiftPlan }>(
  flow: F,
  lines: readonly Pick<PendingLine, 'start' | 'end' | 'spans'>[],
  pieces: readonly FieldAwarePiece[]
): F | undefined {
  const used = flow?.advanceShifts;
  const found = advanceShiftsOf(lines, pieces);
  if (sameRanges(found?.ranges, used?.ranges)) return undefined;
  const pass = (used?.pass ?? 0) + 1;
  if (pass <= MAX_ADVANCE_BREAK_PASSES)
    return { ...flow, advanceShifts: { ranges: [], carried: [], ...found, pass } };
  // The passes are spent and the ranges still move with the lines: a last pass moves nothing
  // vertically, so no move lands on a line that does not hold its field.
  if (!used?.ranges.length) return undefined;
  return { ...flow, advanceShifts: { ranges: [], carried: [], pass } };
}

/**
 * A flow for a break that starts its own pass count, from the ranges of the last pass. A
 * rebreak for another reason (an own wrap band) uses it, so it does not start out of passes.
 */
export function withFreshAdvancePasses<F extends { readonly advanceShifts?: AdvanceShiftPlan }>(
  flow: F
): F {
  const used = flow.advanceShifts;
  return used && used.pass !== 0 ? { ...flow, advanceShifts: { ...used, pass: 0 } } : flow;
}

/** Whether ADVANCE moves this piece. Pictures, equations, and other objects keep their place. */
function shiftsWithText(piece: FieldAwarePiece): boolean {
  return !(
    piece.advance ||
    piece.inlineDrawing ||
    piece.anchoredAtom ||
    piece.equation ||
    piece.unsupported ||
    piece.noteSeparator
  );
}

function shifted(piece: FieldAwarePiece, risePt: number): FieldAwarePiece {
  if (risePt === 0) return piece;
  const style = { ...piece.style, baselineShiftPt: piece.style.baselineShiftPt + risePt };
  return { ...piece, style };
}

/**
 * The pieces with the text in each shift range moved. A plain text piece splits at the range
 * edges. A projected piece (a field result, a symbol) moves whole, by the range at its start.
 */
export function withAdvanceShifts(
  pieces: readonly FieldAwarePiece[],
  shifts: readonly AdvanceShift[] | undefined
): readonly FieldAwarePiece[] {
  if (!shifts || shifts.length === 0) return pieces;
  // The ranges are sorted and do not overlap: find the first one that ends after an offset.
  const firstEndingAfter = (offset: number): number => {
    let low = 0;
    let high = shifts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (shifts[middle]!.end <= offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const riseAt = (offset: number): number => {
    const shift = shifts[firstEndingAfter(offset)];
    return shift && shift.start <= offset ? shift.risePt : 0;
  };
  const result: FieldAwarePiece[] = [];
  for (const piece of pieces) {
    if (!shiftsWithText(piece)) {
      result.push(piece);
      continue;
    }
    if (piece.projected || piece.text.length !== piece.end - piece.start) {
      result.push(shifted(piece, riseAt(piece.start)));
      continue;
    }
    // Cut at every shift edge inside the piece; each part takes the rise at its start.
    const cuts: number[] = [];
    for (let i = firstEndingAfter(piece.start); i < shifts.length; i += 1) {
      const shift = shifts[i]!;
      if (shift.start >= piece.end) break;
      for (const edge of [shift.start, shift.end]) {
        if (edge > piece.start && edge < piece.end) cuts.push(edge);
      }
    }
    let from = piece.start;
    for (const to of [...cuts, piece.end]) {
      if (to <= from) continue;
      const text = piece.text.slice(from - piece.start, to - piece.start);
      result.push(shifted({ ...piece, text, start: from, end: to }, riseAt(from)));
      from = to;
    }
  }
  return result;
}
