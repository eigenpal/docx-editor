// Table edges whose `ST_Border` line style (ECMA-376 §17.18.2) is more than one solid band.
//
// A table edge in one of these styles takes the geometry of a single rule as wide as its
// painted band: the band sits where a single rule of that width would, and the cell content
// and the rows clear it the same way. For `double` the band is three times `w:sz`
// (CT_Border, §17.3.4) and for `triple` five times; a thin-thick style adds its fixed
// strokes and gaps. Reference renders of `w:tcBorders` (§17.4.66), `w:tblBorders` (§17.4.38)
// and a row's `w:tblPrEx` borders (§17.4.39) in every compatibility mode place each band so.
// Layout then splits the band into the strokes of its style; paint only draws them.

import {
  borderDashPatternPt,
  borderLineStrokesPt,
  DASH_DOT_STROKED_BAND_PT,
} from './border-line-styles.ts';
import { computeDoubleBorderMetricsPt } from './border-metrics.ts';
import type { TableBorderStrokeRecord } from './table-borders.ts';

/**
 * An authored line style a table edge draws beyond its border category: a dash pattern, the
 * `dashDotStroked` hatch, a three-dimensional band, or a `double`, `triple` or thin-thick
 * compound band.
 */
export type TableBorderLine =
  | 'double'
  | 'triple'
  | 'dotDash'
  | 'dotDotDash'
  | 'dashSmallGap'
  | 'dashDotStroked'
  | 'threeDEmboss'
  | 'threeDEngrave'
  | 'thinThickSmallGap'
  | 'thickThinSmallGap'
  | 'thinThickThinSmallGap'
  | 'thinThickMediumGap'
  | 'thickThinMediumGap'
  | 'thinThickThinMediumGap'
  | 'thinThickLargeGap'
  | 'thickThinLargeGap'
  | 'thinThickThinLargeGap';

/** The line styles a table edge paints as a pattern or as parallel strokes. */
const TABLE_BORDER_LINES: readonly TableBorderLine[] = [
  'double',
  'triple',
  'dotDash',
  'dotDotDash',
  'dashSmallGap',
  'dashDotStroked',
  'threeDEmboss',
  'threeDEngrave',
  'thinThickSmallGap',
  'thickThinSmallGap',
  'thinThickThinSmallGap',
  'thinThickMediumGap',
  'thickThinMediumGap',
  'thinThickThinMediumGap',
  'thinThickLargeGap',
  'thickThinLargeGap',
  'thinThickThinLargeGap',
];

const LINES: ReadonlySet<string> = new Set(TABLE_BORDER_LINES);

/** The line style of `val` when a table edge must remember it, else `undefined`. */
export function tableBorderLine(val: string): TableBorderLine | undefined {
  return LINES.has(val) ? (val as TableBorderLine) : undefined;
}

/** The edge fields the stroke split reads. */
interface LineEdge {
  readonly style: string;
  readonly color: string | null;
  readonly widthPt: number;
  readonly line?: TableBorderLine;
  readonly sizePt?: number;
}

/**
 * Where the two strokes of a `double` band end at one corner of its cell, along the band:
 * the stroke away from the cell content ends at `outerPt`, the stroke next to it at
 * `innerPt`. Both are cell-local points.
 */
export interface DoubleBandCorner {
  readonly outerPt: number;
  readonly innerPt: number;
}

/** The corners a `double` band meets another `double` band of its own cell at. */
export interface DoubleBandCorners {
  readonly start?: DoubleBandCorner;
  readonly end?: DoubleBandCorner;
}

/**
 * The corner a `double` band makes for the bands that meet it at their start
 * (`atStart`) or at their end. `fromPt` is where the band begins across its width, in the
 * cell-local axis the other bands run along, and `bandPt` is its painted width.
 *
 * The outer strokes of the two bands join, and so do their inner strokes. A horizontal band
 * owns the corner: its outer stroke runs to the outer edge of the vertical band it meets and
 * its inner stroke to the inner stroke of that band. A vertical band (`vertical`) stops at
 * the matching stroke of the horizontal band, so no two strokes overlap.
 */
export function doubleBandCorner(
  fromPt: number,
  bandPt: number,
  atStart: boolean,
  vertical: boolean
): DoubleBandCorner {
  const strokePt = bandPt / 3;
  if (vertical)
    return atStart
      ? { outerPt: fromPt + strokePt, innerPt: fromPt + bandPt }
      : { outerPt: fromPt + bandPt - strokePt, innerPt: fromPt };
  return atStart
    ? { outerPt: fromPt, innerPt: fromPt + 2 * strokePt }
    : { outerPt: fromPt + bandPt, innerPt: fromPt + strokePt };
}

/**
 * The two strokes of the `double` band `stroke`, each a third of the band (ECMA-376
 * §17.18.2). The stroke away from the cell content has the role `outer`. At a corner in
 * `corners` each stroke ends where the matching stroke of the other band is.
 */
function splitDoubleBand(
  stroke: TableBorderStrokeRecord,
  edge: LineEdge,
  corners: DoubleBandCorners | undefined
): readonly TableBorderStrokeRecord[] {
  const horizontal = stroke.side === 'top' || stroke.side === 'bottom';
  const across = horizontal ? stroke.height : stroke.width;
  // A clipped band keeps its own size; a whole one keeps the authored stroke.
  const strokePt = Math.min(
    across / 3,
    computeDoubleBorderMetricsPt(edge.sizePt ?? edge.widthPt / 3).strokePt
  );
  const outerFirst = stroke.side === 'top' || stroke.side === 'left';
  return (['outer', 'inner'] as const).map((role) => {
    const first = (role === 'outer') === outerFirst;
    const offsetPt = first ? 0 : across - strokePt;
    const from = horizontal ? stroke.x : stroke.y;
    const to = from + (horizontal ? stroke.width : stroke.height);
    const start = corners?.start ? corners.start[`${role}Pt`] : from;
    const end = corners?.end ? corners.end[`${role}Pt`] : to;
    return {
      ...stroke,
      role,
      cssStyle: 'solid' as const,
      ...(horizontal
        ? { x: start, width: end - start, y: stroke.y + offsetPt, height: strokePt }
        : { y: start, height: end - start, x: stroke.x + offsetPt, width: strokePt }),
    };
  });
}

/**
 * Split the band `stroke` of `edge` into the strokes its line style paints.
 *
 * A compound or three-dimensional band becomes parallel solid strokes, ordered top to bottom
 * or left to right in page space on every side. A `double` band becomes an outer and an inner
 * stroke that follow `corners`. A dash-family band keeps its rectangle and gains its dash
 * lengths; a `dashDotStroked` band is marked as a hatch. Any other band is returned as it is.
 */
export function splitTableBorderBand(
  stroke: TableBorderStrokeRecord,
  edge: LineEdge,
  corners?: DoubleBandCorners
): readonly TableBorderStrokeRecord[] {
  const val = edge.line ?? edge.style;
  const sizePt = edge.sizePt ?? edge.widthPt;
  if (val === 'double') return splitDoubleBand(stroke, edge, corners);
  if (val === 'dashDotStroked') {
    const horizontal = stroke.side === 'top' || stroke.side === 'bottom';
    const across = horizontal ? stroke.height : stroke.width;
    // A narrower published band (a clipped corner) keeps its own size.
    const band = Math.min(across, DASH_DOT_STROKED_BAND_PT);
    return [
      {
        ...stroke,
        cssStyle: 'dashed',
        hatch: true,
        ...(horizontal ? { height: band } : { width: band }),
      },
    ];
  }
  const dashPt = borderDashPatternPt(val, sizePt);
  if (dashPt) return [{ ...stroke, dashPt }];
  const strokes = borderLineStrokesPt(val, sizePt, edge.color);
  if (!strokes) return [stroke];
  const horizontal = stroke.side === 'top' || stroke.side === 'bottom';
  const roles: readonly TableBorderStrokeRecord['role'][] =
    strokes.length === 2
      ? ['outer', 'inner']
      : strokes.length === 3
        ? ['outer', 'middle', 'inner']
        : strokes.map((_, index) =>
            index === 0 ? 'outer' : index === strokes.length - 1 ? 'inner' : 'middle'
          );
  return strokes.map((part, index) => ({
    ...stroke,
    role: roles[index]!,
    color: part.color,
    cssStyle: 'solid' as const,
    ...(horizontal
      ? { y: stroke.y + part.offsetPt, height: part.widthPt }
      : { x: stroke.x + part.offsetPt, width: part.widthPt }),
  }));
}

/**
 * Replace the bands `strokes` holds from index `from` on with their split strokes, within
 * the `limit` on published strokes. `corners` are the corners a `double` band follows.
 */
export function splitPublishedTableBands(
  strokes: TableBorderStrokeRecord[],
  from: number,
  edge: LineEdge,
  limit: number,
  corners?: DoubleBandCorners
): void {
  if (!edge.line && edge.style !== 'dotted' && edge.style !== 'dashed') return;
  const split = strokes
    .splice(from)
    .flatMap((stroke) => splitTableBorderBand(stroke, edge, corners));
  for (const stroke of split) {
    if (strokes.length >= limit) return;
    if (!(stroke.width > 0) || !(stroke.height > 0)) continue;
    strokes.push(stroke);
  }
}
