// Automatic spacing for mixed fonts, raised or lowered runs, and list markers.

import { spacedAdvanceLine } from './advance-line-box.ts';
import { applyLineSpacing, type ParagraphLineSpacing } from './paragraph-style.ts';
import { isHeightlessSpan, lineBandText } from './pending-line.ts';
import { lineBoxMetrics } from './run-text-effect-extent.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';

/**
 * ECMA-376 Part 1 §17.3.1.33, w:spacing (CT_Spacing) and §17.18.48
 * (ST_LineSpacingRule). For different single-line heights, measured layouts
 * use the tallest run to set extra spacing. The line still holds the full
 * ascent and descent, even when different runs supply them. Equal-height
 * runs retain their shared baseline-aligned band.
 *
 * A positioned run uses its unshifted metrics for the multiple. Its authored
 * offset adds height once (w:position, CT_SignedHpsMeasure, §17.3.2.24).
 */
function withTextRunSpacing(
  spaced: ReturnType<typeof applyLineSpacing>,
  spacing: ParagraphLineSpacing,
  naturalHeight: number,
  spans: readonly StyleSpanRecord[],
  measurer: Pick<TextMeasurer, 'lineMetrics'>
): { readonly height: number; readonly baseline: number; readonly trailing?: number } {
  if (spacing.rule !== 'auto' || spacing.gridPitch !== undefined || spacing.value <= 240) {
    return spaced;
  }
  const visible = spans.filter((span) => span.text && !isHeightlessSpan(span));
  const positioned = visible.some((span) => span.style.baselineShiftPt);
  // Most lines have a single run that already fills the box. Use the measured
  // span heights to skip a second metrics pass on those lines.
  if (
    !positioned &&
    (visible.length < 2 ||
      visible.some(
        (span) =>
          span.box.height >= naturalHeight - 0.001 ||
          span.style.verticalAlign !== 'baseline' ||
          span.text === '\n'
      ))
  )
    return spaced;
  let tallest = 0;
  let shortest = Infinity;
  let ascent = 0;
  let descent = 0;
  for (const span of visible) {
    const unshifted = positioned ? { ...span.style, baselineShiftPt: 0 } : span.style;
    const metrics = lineBoxMetrics(
      measurer,
      styleForFontSlot(unshifted, span.fontSlot),
      lineBandText(span, span.text)
    );
    tallest = Math.max(tallest, metrics.height);
    shortest = Math.min(shortest, metrics.height);
    ascent = Math.max(ascent, metrics.baseline);
    descent = Math.max(descent, metrics.height - metrics.baseline);
  }
  if (!positioned) {
    // A picture, border, or list marker can enlarge the box independently.
    if (tallest - shortest <= 0.001 || Math.abs(ascent + descent - naturalHeight) > 0.001)
      return spaced;
    return withUnscaledRise(spaced, spacing, naturalHeight - tallest);
  }
  const band = Math.min(naturalHeight, ascent + descent);
  if (!(band > 0)) return spaced;
  return { ...spaced, height: naturalHeight + band * (spacing.value / 240 - 1) };
}

/**
 * Raise a first line whose list marker ascends above its text: the baseline moves down to the
 * marker's ascent and the line grows by the same amount. Returns that rise, or 0.
 */
export function raiseLineToMarker(
  line: { height: number; baseline: number },
  markerAscent: number
): number {
  const rise = markerAscent - line.baseline;
  if (!(rise > 0)) return 0;
  line.baseline = markerAscent;
  line.height += rise;
  return rise;
}

/**
 * Apply an auto multiple to a line that a list marker's taller face raised by `rise`: the
 * multiple scales the text band, and the rise adds once, above or below single. A 22pt bullet on
 * 11pt text at 1.5 spacing grows the line by half of the 11pt band plus the bullet's extra
 * ascent; at 0.9 spacing it shrinks the 11pt band alone. Grid lines keep `spaced` as is.
 *
 * `w:spacing` (`CT_Spacing`, ECMA-376 Part 1 17.3.1.33) with `w:lineRule` `auto`
 * (`ST_LineSpacingRule`, 17.18.48).
 */
function withUnscaledRise(
  spaced: ReturnType<typeof applyLineSpacing>,
  spacing: ParagraphLineSpacing,
  rise: number
): ReturnType<typeof applyLineSpacing> {
  if (!(rise > 0) || spacing.rule !== 'auto' || spacing.gridPitch !== undefined) return spaced;
  const extra = rise * (spacing.value / 240 - 1);
  if (extra === 0) return spaced;
  const height = spaced.height - extra;
  // Above single the baseline stays put unless the growth goes above the band. Below single
  // `applyLineSpacing` scales the baseline, so the unscaled rise moves it back down.
  const movesBaseline = spacing.descentAnchored || extra < 0;
  const baseline = movesBaseline ? spaced.baseline - extra : spaced.baseline;
  return { ...spaced, height, baseline: Math.max(0, Math.min(baseline, height)) };
}

/**
 * {@link applyLineSpacing} for a laid-out line, with {@link withTextRunSpacing} applied,
 * or else the list marker's `unscaledRise`. A caller passes no rise for a line without text:
 * the marker is then the line's only band, and the multiple scales all of it. A line that ADVANCE
 * fields open states its band in `advanceBandPt`, which replaces both adjustments.
 */
export function spacedLine(
  spacing: ParagraphLineSpacing,
  naturalHeight: number,
  naturalBaseline: number,
  spans: readonly StyleSpanRecord[],
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  options: { readonly unscaledRise?: number; readonly advanceBandPt?: number | undefined } = {}
): ReturnType<typeof applyLineSpacing> {
  if (options.advanceBandPt !== undefined && spacing.rule === 'auto')
    return spacedAdvanceLine(
      spacing.value / 240,
      naturalHeight,
      naturalBaseline,
      options.advanceBandPt
    );
  const spaced = applyLineSpacing(spacing, naturalHeight, naturalBaseline);
  const adjusted = withTextRunSpacing(spaced, spacing, naturalHeight, spans, measurer);
  // A positioned line's band already leaves the marker out of the multiple.
  if (adjusted !== spaced) return adjusted;
  return withUnscaledRise(spaced, spacing, options.unscaledRise ?? 0);
}
