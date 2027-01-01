// Vertical character alignment on a line (`w:textAlignment`, CT_TextAlignment, ECMA-376 Part 1,
// 17.3.1.39; ST_TextAlignment, 17.18.91).
//
// `center` aligns the middle of each run's ascent and descent with the middle of the line's
// largest ascent and descent. The line box keeps its height: each run moves inside it, and the
// tallest run keeps its baseline. A picture taller than the text (`wp:inline`, CT_Inline,
// 20.4.2.8) is the tallest object of its line: its box is the line's ascent, with no descent, so
// the runs center on the picture. In modern compatibility modes (`w:compatSetting`,
// CT_CompatSetting, 17.15.3.4), the run that holds the picture also sets the least height of a
// single-spaced line, and a shorter picture centers on the text. An exact line of text
// (`w:spacing`, CT_Spacing, 17.3.1.33, with `w:lineRule` `exact`, ST_LineSpacingRule, 17.18.48)
// keeps its box, and each run centers in it. `auto` and `baseline` keep every run on the line's
// baseline. `top` and `bottom` keep that placement too: this module does not model them.

import { PAGE_BREAK_CHAR, type OoxmlProperty } from '@docx-editor.dev/core/store';
import type { InlineDrawingRecord } from './drawing-layout.ts';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import { SINGLE_LINE_SPACING } from './paragraph-style.ts';
import { isHeightlessSpan, lineBandText, type PendingLine } from './pending-line.ts';
import { baselineShiftPtOf, displayText, type ResolvedRunStyle } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import { lineGapOf } from './shaped-line-metrics.ts';
import type { StyleSpanRecord } from './semantic-records.ts';
import type { TextMeasurer } from './text-measurer.ts';

/** Where a line places the list marker it holds, against the line's baseline. */
export interface LineMarkerDrop {
  /**
   * How far below the baseline of the line's text the list marker's baseline sits, in points.
   * Negative values raise the marker. Absent when the marker sits on the text's baseline.
   */
  readonly markerDrop?: number;
}

/** The marker field of a line, to copy into its line record. */
export function lineMarkerDrop(line: LineMarkerDrop): LineMarkerDrop {
  return line.markerDrop ? { markerDrop: line.markerDrop } : {};
}

/**
 * Whether the resolved paragraph properties center characters on each line
 * (w:textAlignment, CT_TextAlignment, ECMA-376 Part 1 §17.3.1.39).
 * @internal
 */
export function centersLineRuns(props: readonly OoxmlProperty[]): boolean {
  let center = false;
  for (const property of props)
    if (property.localName === 'textAlignment') center = property.attributes?.val === 'center';
  return center;
}

// An enumerable symbol survives style copies without adding a public style field.
const layoutRise = Symbol('layout-text-alignment-rise');
type RaisedStyle = ResolvedRunStyle & { readonly [layoutRise]?: true };

/**
 * The run style that the format painter copies. Only a run without an authored `w:position`
 * (CT_SignedHpsMeasure, 17.3.2.24) gets a rise here, so its authored position is zero. A copied
 * format must not write the rise into the document. The caret keeps the raised style.
 */
export function layoutRiseStyleForEditing(style: ResolvedRunStyle): ResolvedRunStyle {
  if (!(style as RaisedStyle)[layoutRise]) return style;
  const result = { ...style, baselineShiftPt: 0 } as RaisedStyle;
  delete (result as { [layoutRise]?: true })[layoutRise];
  return result;
}

/** How far each run moves above the line's baseline, by span index. */
type RunRises = readonly { readonly index: number; readonly rise: number }[];

/**
 * Move the runs of a line without changing its box. Runs that share a style and a rise share the
 * raised style too, so an East Asian clause still merges into one span.
 */
function applyRises(line: Pick<PendingLine, 'spans'>, rises: RunRises): void {
  const raised = new Map<ResolvedRunStyle, ResolvedRunStyle>();
  for (const { index, rise } of rises) {
    if (Math.abs(rise) <= 0.001) continue;
    const span = line.spans[index]!;
    let style = raised.get(span.style);
    if (style?.baselineShiftPt !== rise) {
      style = { ...span.style, baselineShiftPt: rise, [layoutRise]: true } as RaisedStyle;
      raised.set(span.style, style);
    }
    line.spans[index] = { ...span, style };
  }
}

/** The flow values that decide whether a line centers its runs, and in which box. */
type CenteringFlow = Pick<
  ParagraphFlowOptions,
  | 'centeredPictureKeepsRunFont'
  | 'centersLineRuns'
  | 'firstLineMarkerAscent'
  | 'firstLineMarkerCenter'
  | 'firstLineMinimumBaseline'
  | 'lineSpacing'
>;

/**
 * Whether each run of a line centers in the line's exact height. Only text on the baseline does.
 * An object, an authored position (`w:position`, CT_SignedHpsMeasure, 17.3.2.24) or script
 * (`w:vertAlign`, CT_VerticalAlignRun, 17.3.2.42), and a paragraph with a list marker do not.
 */
function centersInExactLine(line: PendingLine, flow: CenteringFlow | undefined): boolean {
  const spacing = flow?.lineSpacing;
  return (
    flow?.centersLineRuns === true &&
    spacing?.rule === 'exact' &&
    !spacing.preserveExactBaseline &&
    !flow.firstLineMarkerAscent &&
    !flow.firstLineMinimumBaseline &&
    line.drawings.length === 0 &&
    line.spans.every(
      ({ style, equation, unsupported, noteSeparator }) =>
        !equation &&
        unsupported === undefined &&
        !noteSeparator &&
        style.verticalAlign === 'baseline' &&
        style.baselineShiftPt === 0
    )
  );
}

/**
 * Move the runs of a spaced line: by `pictureRises` from {@link fitLineToCenteredPicture}, or to
 * the middle of an exact line of text. The line keeps its height and baseline.
 *
 * On an exact line, the run's own single-spaced box centers, with the line gap of its face, so
 * runs of different sizes keep separate baselines. The clauses do not state which box centers;
 * this is measured output.
 */
export function raiseRuns(
  line: PendingLine,
  pictureRises: RunRises | false | undefined,
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  flow: CenteringFlow | undefined
): void {
  if (pictureRises) return applyRises(line, pictureRises);
  if (!centersInExactLine(line, flow)) return;
  const rises = line.spans.flatMap((span, index) => {
    if (span.text.length === 0) return [];
    const style = styleForFontSlot(span.style, span.fontSlot);
    const box = measurer.lineMetrics(style, lineBandText(span, displayText(span.text, style)));
    const baseline = line.height / 2 + box.baseline - box.height / 2;
    return [{ index, rise: line.baseline - baseline }];
  });
  applyRises(line, rises);
}

/**
 * The ascent and descent of a run's face band. The face's line gap, which sits above the
 * ascent, is not part of the band that centers.
 */
function glyphBand(
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  { style, text }: { readonly style: ResolvedRunStyle; readonly text: string | undefined }
) {
  const box = measurer.lineMetrics(style, text);
  const gap = Math.min(lineGapOf(measurer.lineMetrics(style)), box.baseline);
  return { ascent: box.baseline - gap, descent: box.height - box.baseline, height: box.height };
}

/**
 * Center the runs of one closed line, and return the ascent that the list marker it holds
 * takes above the line's baseline.
 *
 * The list marker is painted as furniture, but it sits on this line's baseline, so its face
 * reserves space above it like the run the marker is in. The descent is the text's alone.
 * Under `center` the marker is one more run to center: it moves by the difference of its
 * middle and the text's, and only the ascent it keeps above the text raises the line.
 *
 * A line that holds a run with an authored baseline position keeps every run on the baseline.
 * So does a line that holds an inline object, unless {@link fitLineToCenteredPicture} takes it.
 * An exact line of text waits for its height: see {@link raiseRuns}.
 */
export function centerLineRuns(
  line: PendingLine & { markerDrop?: number },
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  flow: CenteringFlow | undefined,
  markerAscent: number
): number {
  if (!flow?.centersLineRuns || line.drawings.length > 0) return markerAscent;
  if (centersInExactLine(line, flow)) return markerAscent;
  // Spaces move with the text around them, but only the text sets the line's extent.
  const placed = line.spans.flatMap((span, index) =>
    span.text.length === 0 || span.equation || span.ruby
      ? []
      : [{ index, band: glyphBand(measurer, span), sizes: !isHeightlessSpan(span) }]
  );
  const sizing = placed.filter(({ sizes }) => sizes);
  if (sizing.length === 0) return markerAscent;
  if (line.spans.some((span) => baselineShiftPtOf(span.style) !== 0)) return markerAscent;
  const ascent = Math.max(...sizing.map(({ band }) => band.ascent));
  const descent = Math.max(...sizing.map(({ band }) => band.descent));
  const middle = (ascent - descent) / 2;
  applyRises(
    line,
    placed.map(({ index, band }) => ({ index, rise: middle - (band.ascent - band.descent) / 2 }))
  );
  const markerCenter = flow.firstLineMarkerCenter;
  if (!(markerAscent > 0) || markerCenter === undefined) return markerAscent;
  const drop = markerCenter - middle;
  if (Math.abs(drop) > 0.001) line.markerDrop = drop;
  return markerAscent - drop;
}

/** A picture that sits upright on the baseline and paints only its own box. */
function isPlainPicture(drawing: InlineDrawingRecord): boolean {
  return (
    drawing.placeholderGraphicKind === null &&
    !drawing.textboxStory &&
    !drawing.vectorShape &&
    !drawing.textArt &&
    !drawing.chart &&
    !drawing.groupPicture &&
    !drawing.frameEffects &&
    !drawing.runPositionPt &&
    drawing.transform.rotationDegrees === 0 &&
    drawing.distB === 0
  );
}

/** Whether a run can center on a picture: plain text on the baseline, without added extent. */
function centersOnPicture({ style, equation, unsupported, noteSeparator }: StyleSpanRecord) {
  return (
    !equation &&
    unsupported === undefined &&
    !noteSeparator &&
    !style.border &&
    !style.textEffectExtent &&
    baselineShiftPtOf(style) === 0
  );
}

/** The box of a run's font, with its line gap above the ascent. */
type FontBox = ReturnType<TextMeasurer['lineMetrics']>;
/** A run of a picture line. Only text that `sizes` the line counts in its box. */
type PictureLineRun = {
  readonly index: number;
  readonly band: ReturnType<typeof glyphBand>;
  readonly sizes: boolean;
};

/**
 * Give a single-spaced line of text and one picture the largest of three heights: the text's
 * font boxes, the picture, and `runBox`, the font (`w:sz`, CT_HpsMeasure, 17.3.2.38) of the run
 * that holds the picture. The taller of the picture and the text's ascent and descent stands on
 * the bottom of the line, and the other one centers on it. All other room is above them.
 *
 * The clauses do not state this height; it is measured output. False, with the line unchanged,
 * when an effect of the picture, a paragraph mark, or an ADVANCE field sizes the line too.
 */
function fitLineToPictureRun(
  line: PendingLine,
  picture: InlineDrawingRecord,
  runs: readonly PictureLineRun[],
  runBox: FontBox
): boolean {
  const { top, bottom } = picture.geometry.effectInsets;
  if (top !== 0 || bottom !== 0 || line.advanceBandPt !== undefined) return false;
  const text = runs.filter(({ sizes }) => sizes).map(({ band }) => band);
  const above = Math.max(
    picture.height,
    runBox.baseline,
    ...text.map((band) => band.height - band.descent)
  );
  const below = Math.max(runBox.height - runBox.baseline, ...text.map((band) => band.descent));
  if (line.baseline > above + 0.001 || line.height - line.baseline > below + 0.001) return false;
  const content = Math.max(picture.height, ...text.map((band) => band.ascent + band.descent));
  line.height = Math.max(picture.height, runBox.height, ...text.map((band) => band.height));
  line.baseline = line.height - (content - picture.height) / 2;
  return true;
}

/**
 * Under `center`, give a line of text and one taller picture the picture's height
 * (`wp:extent`, CT_PositiveSize2D, 20.4.2.7), and return the rise that centers each run on the
 * picture. The runs move up from the picture's bottom, so their descent takes no room below it.
 * With `centeredPictureKeepsRunFont`, a single-spaced line also holds the font of the picture's
 * run (`runBox`), and its picture can be shorter than the text: see {@link fitLineToPictureRun}.
 *
 * Call this before line spacing (`w:spacing`, CT_Spacing, 17.3.1.33), and apply the rises with
 * {@link raiseRuns} after it: a multiple scales the text band at its unmoved position.
 *
 * Undefined, with the line unchanged, for every other line: no visible text, a picture that is
 * not taller than the text or not plain, a run that is not plain, or exact or below-single
 * spacing. The caller leaves out a line that holds a list marker or an underlined object.
 */
export function fitLineToCenteredPicture(
  line: PendingLine,
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  flow: CenteringFlow | undefined,
  runBox: FontBox | undefined
): RunRises | undefined {
  if (!flow?.centersLineRuns || line.drawings.length !== 1) return undefined;
  const { rule, value, gridPitch } = flow.lineSpacing ?? SINGLE_LINE_SPACING;
  if (rule === 'exact' || (rule === 'auto' && value < 240)) return undefined;
  const picture = line.drawings[0]!;
  if (!isPlainPicture(picture)) return undefined;
  if (!line.spans.some(({ text }) => /\S/.test(text)) || !line.spans.every(centersOnPicture))
    return undefined;
  const runs = line.spans.flatMap((span, index): PictureLineRun[] => {
    if (span.text.length === 0) return [];
    const style = styleForFontSlot(span.style, span.fontSlot);
    const band = glyphBand(measurer, { style, text: lineBandText(span, span.text) });
    return [{ index, band, sizes: !isHeightlessSpan(span) }];
  });
  const rises = runs.map(({ index, band }) => ({
    index,
    rise: (picture.height - (band.ascent - band.descent)) / 2,
  }));
  const single = rule === 'auto' && value === 240 && gridPitch === undefined;
  if (flow.centeredPictureKeepsRunFont && single && runBox) {
    // `w:br` (CT_Br, 17.3.3.1) adds no box after text or a picture (`breakLineBox`).
    const text = runs.filter(({ index }) => {
      const source = line.spans[index]!.text;
      return source !== '\n' && source !== PAGE_BREAK_CHAR;
    });
    if (fitLineToPictureRun(line, picture, text, runBox)) return rises;
  }
  // Clearance or an effect above the picture, or a taller run, puts the baseline elsewhere.
  if (Math.abs(line.baseline - picture.height) > 0.001) return undefined;
  const text = runs.filter(({ sizes }) => sizes).map(({ band }) => band);
  if (text.some((band) => band.height > picture.height)) return undefined;
  // Something other than the text reaches below the baseline.
  if (line.height - line.baseline > Math.max(0, ...text.map((band) => band.descent)) + 0.001)
    return undefined;
  line.height = line.baseline;
  return rises;
}
