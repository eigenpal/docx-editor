// Vertical character alignment on a line (`w:textAlignment`, CT_TextAlignment, ECMA-376 Part 1,
// 17.3.1.39; ST_TextAlignment, 17.18.91).
//
// `center` aligns the middle of each run's ascent and descent with the middle of the line's
// largest ascent and descent. The line box keeps its height: each run moves inside it, and the
// tallest run keeps its baseline. `auto` and `baseline` keep every run on the line's baseline.
// `top` and `bottom` keep that placement too: this module does not model them.

import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import { isHeightlessSpan, type PendingLine } from './pending-line.ts';
import { baselineShiftPtOf } from './run-style.ts';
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

/**
 * The ascent and descent of a run's face band. The face's line gap, which sits above the
 * ascent, is not part of the band that centers.
 */
function glyphBand(measurer: Pick<TextMeasurer, 'lineMetrics'>, span: StyleSpanRecord) {
  const box = measurer.lineMetrics(span.style, span.text);
  const gap = Math.min(lineGapOf(measurer.lineMetrics(span.style)), box.baseline);
  return { ascent: box.baseline - gap, descent: box.height - box.baseline };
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
 * A line that holds an inline object, or a run with an authored baseline position, keeps
 * every run on the baseline.
 */
export function centerLineRuns(
  line: PendingLine & { markerDrop?: number },
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  flow: { readonly centersLineRuns?: boolean; readonly firstLineMarkerCenter?: number } | undefined,
  markerAscent: number
): number {
  if (!flow?.centersLineRuns || line.drawings.length > 0) return markerAscent;
  // Spaces move with the text around them, but only the text sets the line's extent.
  const placed = line.spans.flatMap((span, index) =>
    span.text.length === 0 || span.equation
      ? []
      : [{ index, band: glyphBand(measurer, span), sizes: !isHeightlessSpan(span) }]
  );
  const sizing = placed.filter(({ sizes }) => sizes);
  if (sizing.length === 0) return markerAscent;
  if (line.spans.some((span) => baselineShiftPtOf(span.style) !== 0)) return markerAscent;
  const ascent = Math.max(...sizing.map(({ band }) => band.ascent));
  const descent = Math.max(...sizing.map(({ band }) => band.descent));
  const middle = (ascent - descent) / 2;
  for (const { index, band } of placed) {
    const rise = middle - (band.ascent - band.descent) / 2;
    const span = line.spans[index]!;
    if (Math.abs(rise) > 0.001)
      line.spans[index] = { ...span, style: { ...span.style, baselineShiftPt: rise } };
  }
  const markerCenter = flow.firstLineMarkerCenter;
  if (!(markerAscent > 0) || markerCenter === undefined) return markerAscent;
  const drop = markerCenter - middle;
  if (Math.abs(drop) > 0.001) line.markerDrop = drop;
  return markerAscent - drop;
}
