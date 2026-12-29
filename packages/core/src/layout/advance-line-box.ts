// The line box of vertical ADVANCE fields (ECMA-376 Part 1, 17.16.5.2) that open a line of text.
//
// The fields are complex (`w:fldChar`, CT_FldChar, 17.16.18; `w:instrText`, CT_Text, 17.16.23) or
// simple (`w:fldSimple`, CT_SimpleField, 17.16.19). `\d` and `\u` add up, and each field sizes the
// line where it stands. With a positive drop pointing down:
//
// - Ascent: the most that a field rises above the baseline before or after its move, or that the
//   text rises after its final move.
// - Depth: the most that a field reaches below the baseline after its move, or the text after its
//   final move. A field adds no depth from before its move.
// - The paragraph mark does not size the line.
// - An `auto` multiple (`w:spacing`, CT_Spacing, 17.3.1.33) scales one band, the tallest run
//   before any move, and leaves the moves whole. Modern modes count the fields in that band;
//   the other modes count only the text.
// - A lone `\d0` or `\u0` moves nothing. In modern modes its run still counts as the tallest run
//   of an `auto` line.
//
// Every other line keeps the box that `advance-field-flow.ts` grows: exact lines, grid lines,
// lines with objects, breaks, scripts, text effects or their own `w:position`, lines beside a
// floating object, right-to-left paragraphs, and paragraphs with a list marker.
import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import { SINGLE_LINE_SPACING } from './paragraph-style.ts';
import { isHeightlessSpan, lineBandText, type PendingLine } from './pending-line.ts';
import { displayText, type ResolvedRunStyle } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';

/** One vertical field that stands before the text of its line. Drops are summed and clamped. */
export interface LeadingAdvanceField {
  readonly style: ResolvedRunStyle;
  readonly beforePt: number;
  readonly afterPt: number;
}

/** The flow values that decide whether a line takes the measured box, and its spacing band. */
export type AdvanceLineFlow = Pick<
  ParagraphFlowOptions,
  | 'lineSpacing'
  | 'advanceFieldSetsLineBand'
  | 'centersLineRuns'
  | 'firstLineMarkerAscent'
  | 'firstLineMinimumBaseline'
>;

/** A run that sits on the line's baseline, with no script, text effect, or offset of its own. */
export function isPlainRunStyle(style: ResolvedRunStyle, risePt = 0): boolean {
  return (
    style.verticalAlign === 'baseline' &&
    style.textEffectExtent === undefined &&
    // `===` treats a zero drop and its negation as equal.
    style.baselineShiftPt === risePt
  );
}

function isPlainTextSpan(span: StyleSpanRecord): boolean {
  return !(
    span.text === '\n' ||
    span.text === PAGE_BREAK_CHAR ||
    span.equation ||
    span.unsupported ||
    span.noteSeparator
  );
}

/**
 * Replace the box of a line that `fields` open, and record the band its spacing scales. The line
 * stays as it is when it is outside the rule. `lineWhole` tells whether no floating object
 * narrows the line; the test repeats with the new box, which can be taller.
 */
export function fitLeadingAdvanceLine(
  line: PendingLine,
  fields: readonly LeadingAdvanceField[],
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  flow: AdvanceLineFlow | undefined,
  lineWhole: () => boolean
): void {
  const spacing = flow?.lineSpacing ?? SINGLE_LINE_SPACING;
  if (
    spacing.rule === 'exact' ||
    spacing.gridPitch !== undefined ||
    spacing.descentAnchored ||
    flow?.centersLineRuns ||
    flow?.firstLineMarkerAscent ||
    flow?.firstLineMinimumBaseline ||
    line.drawings.length > 0 ||
    line.penMoved ||
    line.exclusionSkipBefore
  )
    return;
  const drop = fields.at(-1)!.afterPt;
  let ascent = 0;
  let depth = 0;
  let textHeight = 0;
  for (const span of line.spans) {
    if (!isPlainTextSpan(span)) return;
    if (!span.text || isHeightlessSpan(span)) continue;
    // Text that did not move with the fields: a wrapped field result, or a first break pass.
    if (!isPlainRunStyle(span.style, -drop)) return;
    const style = styleForFontSlot(span.style, span.fontSlot);
    const metrics = measurer.lineMetrics(style, lineBandText(span, displayText(span.text, style)));
    ascent = Math.max(ascent, metrics.baseline - drop);
    depth = Math.max(depth, metrics.height - metrics.baseline + drop);
    textHeight = Math.max(textHeight, metrics.height);
  }
  if (textHeight === 0) return;
  const fieldsSetBand = spacing.rule === 'auto' && flow?.advanceFieldSetsLineBand === true;
  let moves = false;
  let tallest = textHeight;
  for (const field of fields) {
    const moved = field.beforePt !== field.afterPt;
    if (!moved && !fieldsSetBand) continue;
    const metrics = measurer.lineMetrics(field.style);
    tallest = Math.max(tallest, metrics.height);
    if (!moved) continue;
    moves = true;
    ascent = Math.max(ascent, metrics.baseline - Math.min(field.beforePt, field.afterPt));
    depth = Math.max(depth, metrics.height - metrics.baseline + field.afterPt);
  }
  // Fields that neither move nor stand taller than the text leave an ordinary line.
  if (!moves && tallest === textHeight) return;
  if (!lineWhole()) return;
  const { height, baseline } = line;
  line.height = Math.max(ascent + depth, tallest);
  line.baseline = line.height - depth;
  if (!lineWhole()) {
    line.height = height;
    line.baseline = baseline;
    return;
  }
  if (spacing.rule === 'auto') line.advanceBandPt = fieldsSetBand ? tallest : textHeight;
}

/**
 * An `auto` multiple on a box from {@link fitLeadingAdvanceLine}: the multiple changes the height
 * by its share of the band alone. Below single spacing, the depth takes the multiple too.
 */
export function spacedAdvanceLine(
  multiple: number,
  naturalHeight: number,
  naturalBaseline: number,
  bandPt: number
): { readonly height: number; readonly baseline: number } {
  const height = naturalHeight + (multiple - 1) * bandPt;
  if (multiple >= 1) return { height, baseline: naturalBaseline };
  const baseline = height - multiple * (naturalHeight - naturalBaseline);
  return { height, baseline: Math.max(0, Math.min(baseline, height)) };
}
