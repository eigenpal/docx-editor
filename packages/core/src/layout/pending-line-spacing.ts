// Paragraph line spacing (`w:spacing`, CT_Spacing, ECMA-376 Part 1, 17.3.1.33), applied once to
// a finished line box: the band it scales, the baseline it moves, and the inline drawings that
// move with that baseline.

import { setCharacterFillBand } from './character-fill-band.ts';
import { inlineExtentSpacing, lineSpacingBand } from './equation-line-spacing.ts';
import { applyLineSpacing, type ParagraphLineSpacing } from './paragraph-style.ts';
import {
  clipLineDrawingsAtTop,
  growPendingLineDrawingExtent,
  type PendingLine,
} from './pending-line.ts';
import { repositionPendingDrawings } from './pending-line-drawings.ts';
import { spacedLine } from './positioned-run-spacing.ts';
import { fitTextEffectRoom } from './run-text-effect-extent.ts';
import type { TextMeasurer } from './semantic-records.ts';

export interface PendingLineSpacingInputs {
  /** The band of the line's picture runs, or of its paragraph mark without one. */
  readonly fallbackBand: number;
  readonly pageBreaksIgnored: boolean;
  /** The line holds no content and takes the paragraph mark's band. */
  readonly empty: boolean;
  /** How far a list marker raised the line, which the multiple leaves out. */
  readonly markerRise: number;
  /** The least baseline that the paragraph's first line keeps for its marker. */
  readonly markerFloor: number;
  /** The baseline of the visible glyph band, before spacing. */
  readonly glyphBaseline: number;
}

/** Apply line spacing and return the height of the content that must clear floating objects. */
export function spacePendingLine(
  line: PendingLine,
  lineSpacing: ParagraphLineSpacing,
  measurer: TextMeasurer,
  inputs: PendingLineSpacingInputs
): number {
  const naturalHeight = line.height;
  const naturalBaseline = line.baseline;
  // `auto` scales the text band only beside an inline drawing or equation (ECMA-376 17.3.1.33).
  const { gridFitsDrawing, scalesTextBandOnly, addsTextBandExtra, removesTextBand } =
    inlineExtentSpacing(line, lineSpacing);
  const band = scalesTextBandOnly
    ? lineSpacingBand(line, lineSpacing, measurer, inputs.fallbackBand, inputs.pageBreaksIgnored)
    : undefined;
  const equationBand = band?.equation ? band : undefined;
  const spacingBase = band?.height ?? naturalHeight;
  const bandBaseline = band?.baseline ?? line.baseline;
  const spaced = spacedLine(lineSpacing, spacingBase, bandBaseline, line.spans, measurer, {
    unscaledRise: band || inputs.empty ? 0 : inputs.markerRise,
    advanceBandPt: line.advanceBandPt,
  });
  if (line.advanceBandPt !== undefined) delete line.advanceBandPt;
  // Below single spacing, scale the descent of a mixed picture
  // and text line, including a drop from w:position (CT_SignedHpsMeasure,
  // ECMA-376 Part 1 §17.3.2.24). Only the text band loses height under
  // w:spacing (CT_Spacing, §17.3.1.33). Keep the picture on its shifted
  // baseline, even when its lower edge extends into the next line.
  const compressDescent =
    removesTextBand &&
    !lineSpacing.descentAnchored &&
    line.spans.some((span) => span.text.trim().length > 0) &&
    line.drawings.every(
      (drawing) => drawing.distB === 0 && !drawing.textboxStory && !drawing.vectorShape
    );
  if (compressDescent) {
    const descent = naturalHeight - naturalBaseline;
    line.baseline = Math.max(
      0,
      naturalHeight + spaced.height - spacingBase - (descent * lineSpacing.value) / 240
    );
  } else if (!scalesTextBandOnly) line.baseline = spaced.baseline;
  else if (equationBand) line.baseline += spaced.baseline - bandBaseline;
  const markerFloor = Math.max(0, inputs.markerFloor - line.baseline);
  line.baseline += markerFloor;
  // Space ABOVE the glyph band only (exact baseline placement, not auto/atLeast). Never negative.
  line.leading = Math.max(0, line.baseline - inputs.glyphBaseline);
  if (lineSpacing.rule === 'atLeast' && spaced.height > naturalHeight) {
    // The same line without its minimum still snaps to the grid and still holds its marker.
    const free = applyLineSpacing({ ...lineSpacing, value: 0 }, naturalHeight, naturalBaseline);
    const rise = line.baseline - Math.max(free.baseline, inputs.markerFloor);
    if (rise > 0.001) line.minimumRise = rise;
  }
  const textBandExtra = equationBand
    ? spaced.height - spacingBase
    : addsTextBandExtra
      ? Math.max(0, spaced.height - spacingBase)
      : removesTextBand
        ? Math.min(0, spaced.height - spacingBase)
        : 0;
  line.height = scalesTextBandOnly
    ? Math.max(spaced.height, naturalHeight + textBandExtra)
    : spaced.height;
  // A baseline below the shortened line's foot moves up to it, so a picture ends there.
  if (removesTextBand) line.baseline = Math.min(line.baseline, line.height);
  // Like a text line's auto extra, the depth below the drawing may cross the bottom margin.
  const drawingLineTrailing = addsTextBandExtra ? Math.max(0, line.height - naturalHeight) : 0;
  const spacedExtent = equationBand ? line.height : spaced.height;
  line.height += markerFloor;
  // Baseline shifts from line spacing must move inline drawings too, or authored distT/distB
  // and the text baseline drift apart. For `exact`, keep the authored box — tall drawings
  // clip/overflow per content-clip policy; auto/atLeast still grow to contain distB.
  repositionPendingDrawings(line);
  // A picture taller than a shortened line paints only below the line's top.
  if (removesTextBand) clipLineDrawingsAtTop(line);
  if (lineSpacing.rule !== 'exact' && !compressDescent) growPendingLineDrawingExtent(line);
  // A grid line's centring below its content may hang past the page foot, picture or not.
  line.trailingSpacing =
    (line.drawings.length === 0 || gridFitsDrawing) && lineSpacing.rule !== 'exact'
      ? Math.max(0, Math.min(spaced.trailing ?? Infinity, spacedExtent - naturalHeight))
      : drawingLineTrailing;
  fitTextEffectRoom(line, naturalHeight);
  setCharacterFillBand(line, lineSpacing.rule === 'exact', {
    height: naturalHeight,
    baseline: naturalBaseline,
  });
  // A picture marker (w:lvlPicBulletId, CT_DecimalNumber, ECMA-376 Part 1 §17.9.9)
  // raises the baseline after w:spacing (CT_Spacing, §17.3.1.33). That rise belongs
  // to the content, even when the extra space below the line can cross a table.
  return naturalHeight + markerFloor;
}
