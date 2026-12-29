/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The device grid the writer puts painted baselines on, and the baseline rules over it.
import { centersLineRuns, type SemanticSpanVisit } from '@docx-editor.dev/core/layout';
import type { EmbeddedFace } from './fonts.ts';

/** Grid that painted baselines sit on. Paint only; layout never sees it. */
export const PDF_PAINT_GRID_PT = 0.24;

// Measured paint positions use 16 fractional bits per point to break ties.
export const FIXED_UNITS_PER_PT = 65536;
export const fixed = (pt: number): number => Math.round(pt * FIXED_UNITS_PER_PT);

/**
 * A device-unit count with its accumulated representation error removed.
 *
 * Positions reach here as a sum of points that are exact in decimal and not in binary, so a
 * count that is mathematically a whole or half unit can arrive a part in 1e12 away from it.
 * That is invisible everywhere except at a tie, where it silently reverses the tie rule.
 */
export function snapToGrid(units: number): number {
  const snapped = Math.round(units * 2) / 2;
  return Math.abs(units - snapped) < 1e-9 ? snapped : units;
}

/** Nearest device unit; an exact half takes the larger count, the unit farther down the page. */
const roundUnits = (units: number): number => Math.floor(snapToGrid(units) + 0.5);
/** Nearest device unit; an exact half takes the smaller count, the unit toward the page top. */
const roundUnitsTowardTop = (units: number): number => Math.ceil(snapToGrid(units) - 0.5);
const fraction = (units: number): number => units - Math.floor(units);

/** Slack in points under which a line box counts as the face's own single-spaced box. */
const NATURAL_BOX_TOLERANCE_PT = 0.01;
/** Two fractions of a device unit closer than this are one fraction. */
const FRACTION_TOLERANCE = 1e-6;
/**
 * The share of an `exact` line box that layout puts above the baseline (`applyLineSpacing` in
 * core). A line with this split and no slack below is an `exact` line.
 */
const EXACT_LINE_ASCENT_SHARE = 0.8;

type Line = SemanticSpanVisit['line'];
type Page = SemanticSpanVisit['page'];

function isExactLine(line: Line): boolean {
  return (
    (line.trailingSpacing ?? 0) === 0 &&
    Math.abs(line.baseline - EXACT_LINE_ASCENT_SHARE * line.box.height) <= FRACTION_TOLERANCE
  );
}

const exactTops = new WeakMap<Page, WeakMap<Line, number>>();

/**
 * For an exact w:spacing (CT_Spacing, ECMA-376 Part 1 §17.3.1.33,
 * ST_LineSpacingRule, §17.18.48), measured exports add each line height
 * and paragraph gap separately from w:pgMar (CT_PageMar, §17.6.11).
 * Keep the fixed-point sum only for ties. Stop at the first break in
 * exact body flow, where a different rule can set the next line's top.
 */
function exactLineTops(page: Page): WeakMap<Line, number> {
  const known = exactTops.get(page);
  if (known) return known;
  const tops = new WeakMap<Line, number>();
  let position = fixed(page.contentBox.y - page.box.y);
  let previous = 0;
  const advance = (y: number) => {
    position += fixed(y - previous);
    previous = y;
  };
  for (const block of page.fragments) {
    if (
      block.kind !== 'paragraph' ||
      block.outOfFlow ||
      Math.abs(block.box.y - previous) > FRACTION_TOLERANCE
    )
      break;
    if (!block.lines.every(isExactLine)) break;
    for (const line of block.lines) {
      advance(line.box.y);
      tops.set(line, position);
      advance(line.box.y + line.box.height);
    }
    advance(block.box.y + block.box.height);
  }
  exactTops.set(page, tops);
  return tops;
}

function gridEdge(units: number, page: Page | undefined, line: Line, offsetPt: number): number {
  const edge = snapToGrid(units);
  if (!page || fraction(edge) !== 0.5) return edge;
  const top = exactLineTops(page).get(line);
  if (top === undefined) return edge;
  return snapToGrid((top + fixed(offsetPt)) / FIXED_UNITS_PER_PT / PDF_PAINT_GRID_PT);
}

/**
 * For an exact pitch (w:spacing, CT_Spacing, ECMA-376 Part 1 §17.3.1.33,
 * w:lineRule, ST_LineSpacingRule, §17.18.48), the descent comes from the
 * line box alone. At a half unit, measured exports match the ratio of the
 * two single-precision lengths in points. This rounds 1.8pt to seven units
 * and 3pt to thirteen. Keep the usual tie rule for an aligned baseline.
 * Never reduce the precision of the accumulated page position.
 */
function exactDescentUnits(
  line: SemanticSpanVisit['line'],
  baseline: number,
  descent: number
): number {
  if (fraction(snapToGrid(descent)) !== 0.5 || Number.isInteger(snapToGrid(baseline)))
    return roundUnits(descent);
  return Math.round(Math.fround(line.box.height - line.baseline) / Math.fround(PDF_PAINT_GRID_PT));
}

/**
 * w:textAlignment (CT_TextAlignment, ECMA-376 Part 1 §17.3.1.39;
 * ST_TextAlignment, §17.18.91) centers the characters, excluding external
 * leading. In measured exports, if the lower half of the glyph band rounds
 * down, the baseline rounds away from its center toward the page bottom.
 * A half that rounds up leaves the usual descent intact.
 */
function centeredDescentUnits(
  paragraph: SemanticSpanVisit['paragraph'],
  glyphAscent: number,
  descent: number,
  descentUnits: number
): number {
  const half = snapToGrid((glyphAscent + descent) / 2);
  const center = roundUnits(half);
  if (center >= half || !centersLineRuns(paragraph.props)) return descentUnits;
  const belowCenter = Math.ceil(snapToGrid((glyphAscent - descent) / 2));
  return Math.max(0, center - belowCenter);
}

/**
 * The device unit a line's baseline is painted on, counted from the page top.
 *
 * The line box comes from layout: `w:spacing` `w:line` and `w:lineRule` set its height, and
 * `w:before` and `w:after` set the space around the paragraph (ECMA-376 §17.3.1.33,
 * CT_Spacing; ST_LineSpacingRule, §17.18.48). The standard does not say how a renderer puts
 * that box on a device grid. Everything below is measured export behavior: reference exports
 * of generated controls over four metric families, sizes from 7pt to 48pt, and the three line
 * rules. It is not a rule of the standard.
 *
 * Each PART of a line rounds to whole device units, not the baseline position:
 * the ascent (line top to baseline), the descent, and any slack. The parts must then fit the
 * rounded line. Which part gives way decides the baseline, and it depends on where the line
 * has slack:
 *
 * - **Slack below** (an `auto` multiple above single spacing, or the after-spacing of a
 *   paragraph's last line). Round the room above the glyphs with any paragraph spacing
 *   before the line. Add the rounded glyph ascent. Also count back from the frame bottom
 *   by the rounded descent and slack. Use the midpoint, rounding a tie down the page.
 * - **Slack above only** (space that layout reports above the glyphs, such as `atLeast`
 *   growth, or the before-spacing of a first line). The baseline stands on the bottom: the
 *   rounded descent above the line's device bottom.
 * - **No slack** (a single-spaced line inside a paragraph, or a line with an `exact` pitch).
 *   The rounded descent stands on the device bottom too. When ascent and descent both round
 *   up and the box rounds down, the part with the smaller fraction loses the unit. With equal
 *   fractions the descent loses it. Wrapped lines with vertically centered characters
 *   keep their rounded ascent unless the pitch is exact.
 *
 * A line's device bottom is its rounded top plus its rounded height, but never below the
 * rounded position of its real bottom edge. That clamp is why a later line of a paragraph can
 * sit one unit above where the first line's offset alone puts it. The line HEIGHT that
 * positions the next line is never rounded: layout keeps exact metrics.
 *
 * A before-space belongs to the first line's frame, so the frame starts at the paragraph top.
 *
 * The ascent is the line's own: `line.baseline`. The descent is what the line box leaves
 * under the baseline, less the slack below. An `exact` line has no slack: its parts are the
 * two shares of the pitch, whatever the face. On any other line whose box is the
 * single-spaced box of `face`, the descent comes from the face's descent-to-ascent ratio
 * instead, because layout stores the box in thousandths of a point and the ratio is exact.
 *
 * A line has ONE baseline. `face` enters only through that refinement, which can move the
 * result by one unit at most, so a caller that paints several faces on one line computes the
 * unit once and reuses it. `TextWriter` does: the first run it paints on a line gives the face.
 *
 * Layout does not publish the line rule. An `exact` line is recognized by its split: no slack
 * below and {@link EXACT_LINE_ASCENT_SHARE} of the box above the baseline. Another line with
 * that same split is treated alike, which costs it one unit at most.
 */
export function paintedBaselineUnits(
  lineTop: number,
  line: SemanticSpanVisit['line'],
  face: Pick<EmbeddedFace, 'font'>,
  paragraph: SemanticSpanVisit['paragraph'],
  page?: Page
): number {
  const top = lineTop / PDF_PAINT_GRID_PT;
  const height = line.box.height / PDF_PAINT_GRID_PT;
  const ascent = line.baseline / PDF_PAINT_GRID_PT;
  const trailing = (line.trailingSpacing ?? 0) / PDF_PAINT_GRID_PT;
  const box = roundUnits(height);
  const ascentUnits = roundUnits(ascent);
  const exact = isExactLine(line);
  const exactPage = exact ? page : undefined;
  const bottom = roundUnits(gridEdge(top + height, exactPage, line, line.box.height));
  // Layout centers the glyphs of an `exact` line and reports the space above them as leading.
  // That space is not slack on the device grid. Neither is the room a text effect takes above
  // the glyphs: it is part of the line's ascent.
  // The difference of two sums of points: a remainder below the tolerance is no slack.
  const slackAbove = ((line.leading ?? 0) - (line.effectRise ?? 0)) / PDF_PAINT_GRID_PT;
  const leading = exact || slackAbove < FRACTION_TOLERANCE ? 0 : slackAbove;
  const faceAbove = Math.abs(face.font.ascent) + Math.abs(face.font.lineGap);
  const faceDescent =
    faceAbove > 0 ? (Math.abs(face.font.descent) / faceAbove) * (ascent - leading) : 0;
  const natural =
    !exact &&
    faceDescent > 0 &&
    Math.abs(ascent + faceDescent + trailing - height) <=
      NATURAL_BOX_TOLERANCE_PT / PDF_PAINT_GRID_PT;
  const descent = natural ? faceDescent : height - trailing - ascent;
  // No room under the baseline: keep the authored baseline offset under the bottom clamp.
  if (!(descent > 0)) return Math.min(roundUnitsTowardTop(top) + box, bottom) - (box - ascentUnits);

  const descentUnits = exact ? exactDescentUnits(line, top + ascent, descent) : roundUnits(descent);
  const beforePt = spaceBeforeLine(line, paragraph);
  const before = beforePt / PDF_PAINT_GRID_PT;
  const after = spaceAfterLine(line, paragraph) / PDF_PAINT_GRID_PT;
  const slackBelow = trailing + after;
  const origin = gridEdge(top - before, exactPage, line, -beforePt);
  if (slackBelow > 0) {
    // With room below, the extra height of a minimum line joins the space
    // before it. Round the glyph ascent separately. See w:spacing (CT_Spacing,
    // ECMA-376 Part 1 §17.3.1.33) and ST_LineSpacingRule (§17.18.48).
    const fromTop = roundUnits(before + leading) + roundUnits(ascent - leading);
    const fromBottom = roundUnits(before + height + after) - descentUnits - roundUnits(slackBelow);
    // Four separately rounded parts can miss the frame by two units.
    // Split that difference equally. A single unit still favors the lower baseline.
    const offset = (fromTop + fromBottom) / 2;
    // With a closing rule on a single-spaced line, two half units form
    // one whole unit. Rounding both up would shift the text past its baseline.
    if (
      paragraph.bottomBorder &&
      trailing === 0 &&
      fraction(origin) === 0.5 &&
      fraction(offset) === 0.5
    )
      return Math.round(origin + offset);
    return roundUnits(origin) + Math.round(offset);
  }
  const frameBottom = Math.min(roundUnits(origin) + roundUnits(before + height), bottom);
  // Only a face that sets the line height can supply its glyph center.
  // Resolve a surplus or a shortfall using the line rules below.
  if (natural && ascentUnits + descentUnits === box) {
    const glyphAscent = (ascent - leading) * (Math.abs(face.font.ascent) / faceAbove);
    return frameBottom - centeredDescentUnits(paragraph, glyphAscent, descent, descentUnits);
  }
  if (leading + before > 0) return frameBottom - descentUnits;
  // w:textAlignment (CT_TextAlignment, ECMA-376 Part 1 §17.3.1.39;
  // ST_TextAlignment, §17.18.91) centers characters within the line.
  // Measured exports take the surplus unit from the descent on continuation
  // lines. First lines and exact pitches keep the usual fraction comparison.
  const descentGivesWay =
    ascentUnits + descentUnits > box &&
    (fraction(snapToGrid(descent)) <= fraction(snapToGrid(ascent)) + FRACTION_TOLERANCE ||
      (!exact && paragraph.lines[0] !== line && centersLineRuns(paragraph.props)));
  return frameBottom - descentUnits + (descentGivesWay ? 1 : 0);
}

/**
 * ECMA-376 Part 1 §17.3.1.24 w:pBdr (CT_PBdr) adds a rule and a gap
 * outside the text. Count the stroke that layout placed, including the
 * full band of a compound rule. A clipped fragment can hold less space.
 */
function withBorder(
  spacing: number,
  border: NonNullable<SemanticSpanVisit['paragraph']['bottomBorder']>,
  available: number
): number {
  const extent = border.box.height + border.edge.spacePt;
  return available >= extent - NATURAL_BOX_TOLERANCE_PT
    ? Math.min(available, spacing + extent)
    : spacing;
}

/**
 * A w:top (CT_Border, §17.3.1.42) or w:between (CT_Border, §17.3.1.5)
 * opens the first line. Only count w:spacing (CT_Spacing, §17.3.1.33)
 * when the paragraph kept its space above that line. A `none` edge draws
 * no rule but keeps its gap.
 */
function spaceBeforeLine(
  line: SemanticSpanVisit['line'],
  paragraph: SemanticSpanVisit['paragraph']
): number {
  if (paragraph.lines[0] !== line) return 0;
  const available = line.box.y - paragraph.box.y;
  const { before } = paragraph.spacing;
  const gap = before > 0 && available >= before - NATURAL_BOX_TOLERANCE_PT ? before : 0;
  const opening = paragraph.borders?.find(
    (stroke) => stroke.side === 'top' || stroke.side === 'between'
  );
  if (opening) return withBorder(gap, opening, available);
  return gap + (paragraph.undrawnBorderSpace?.above ?? 0);
}

/**
 * Only the final line has the applied space after the paragraph and its
 * w:bottom rule (CT_Border, ECMA-376 Part 1 §17.3.1.7). A `none` edge
 * keeps its gap, also before an identical paragraph.
 */
function spaceAfterLine(
  line: SemanticSpanVisit['line'],
  paragraph: SemanticSpanVisit['paragraph']
): number {
  if (!paragraph.paragraphEnd || paragraph.lines.at(-1) !== line) return 0;
  const gap = Math.max(0, paragraph.spacing.after);
  if (!paragraph.bottomBorder) return gap + (paragraph.undrawnBorderSpace?.below ?? 0);
  const available = paragraph.box.y + paragraph.box.height - line.box.y - line.box.height;
  return withBorder(gap, paragraph.bottomBorder, available);
}

/**
 * The baseline of a run in points from the page top, given the unit of its line
 * ({@link paintedBaselineUnits}) and the run's baseline shift in points.
 *
 * A shifted run (superscript, subscript, raised or lowered text) sits a whole number of units
 * from the baseline of its line: the shift is rounded by itself, and an exact half-unit rounds
 * toward the page top. Measured: a run raised 3pt (12.5 units) paints 13 units above the
 * baseline of its line wherever that line falls on the grid.
 */
export function shiftedBaselinePt(lineUnits: number, baselineShiftPt = 0): number {
  return (
    (lineUnits + roundUnitsTowardTop(-baselineShiftPt / PDF_PAINT_GRID_PT)) * PDF_PAINT_GRID_PT
  );
}

/**
 * The painted baseline of a run, in points from the page top.
 * Pass the page so diagnostics resolve exact line spacing ties like the writer.
 */
export function paintedBaselineFromTop(
  lineTop: number,
  line: SemanticSpanVisit['line'],
  face: Pick<EmbeddedFace, 'font'>,
  paragraph: SemanticSpanVisit['paragraph'],
  baselineShiftPt = 0,
  page?: Page
): number {
  return shiftedBaselinePt(
    paintedBaselineUnits(lineTop, line, face, paragraph, page),
    baselineShiftPt
  );
}
