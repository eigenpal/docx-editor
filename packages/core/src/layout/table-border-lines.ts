// Table edges whose `ST_Border` line style (ECMA-376 §17.18.2) is more than one solid band.
//
// A table edge in one of these styles takes the geometry of a single rule as wide as its
// painted band: the band sits where a single rule of that width would, and the cell content
// and the rows clear it the same way. The standard names the styles and leaves their
// geometry open. Here the band of `double` is three times `w:sz` (CT_Border, §17.3.4) and
// that of `triple` five times; a thin-thick style adds its fixed strokes and gaps.
// Reference renders of `w:tcBorders` (§17.4.66), `w:tblBorders` (§17.4.38) and a row's
// `w:tblPrEx` borders (§17.4.39) in every compatibility mode place each band so.
// Layout then splits the band into the strokes of its style; paint only draws them.

import {
  borderDashPatternPt,
  borderLineStrokesPt,
  DASH_DOT_STROKED_BAND_PT,
} from './border-line-styles.ts';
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
 * Where the strokes of a `double` or `triple` band end at one corner of its cell, along the
 * band: the stroke away from the cell content ends at `outerPt`, the stroke next to it at
 * `innerPt`, and the middle stroke of a `triple` band at `middlePt`. All are cell-local
 * points.
 */
export interface CompoundBandCorner {
  readonly outerPt: number;
  readonly middlePt: number;
  readonly innerPt: number;
}

/** The corners a `double` or `triple` band meets a band of the same style of its own cell at. */
export interface CompoundBandCorners {
  readonly start?: CompoundBandCorner;
  readonly end?: CompoundBandCorner;
}

/** The count of strokes of a `double` (2) or `triple` (3) band, else `undefined`. */
export function compoundStrokeCount(line: string | undefined): 2 | 3 | undefined {
  return line === 'double' ? 2 : line === 'triple' ? 3 : undefined;
}

/**
 * The corner a `double` or `triple` band of `strokeCount` strokes makes for the bands that
 * meet it at their start (`atStart`) or at their end. `fromPt` is where the band begins
 * across its width, in the cell-local axis the other bands run along, and `bandPt` is its
 * painted width. Its strokes and the gaps between them are equally wide.
 *
 * Matching strokes of the two bands join: outer to outer, middle to middle, inner to inner.
 * A horizontal band owns the corner: each of its strokes runs to the far side of the
 * matching stroke of the vertical band it meets. A vertical band (`vertical`) stops at the
 * matching stroke of the horizontal band, so no two strokes overlap.
 */
export function compoundBandCorner(
  fromPt: number,
  bandPt: number,
  strokeCount: 2 | 3,
  atStart: boolean,
  vertical: boolean
): CompoundBandCorner {
  const strokePt = bandPt / (2 * strokeCount - 1);
  // The matching stroke of role `index` (0 is outer) lies `2 * index` strokes into the band.
  const at = (index: number): number => {
    const depthPt = (2 * index + (vertical ? 1 : 0)) * strokePt;
    return atStart ? fromPt + depthPt : fromPt + bandPt - depthPt;
  };
  return { outerPt: at(0), middlePt: at(1), innerPt: at(strokeCount - 1) };
}

/**
 * The strokes of the `double` or `triple` band `stroke`: `strokeCount` strokes and the gaps
 * between them, all equally wide. The stroke away from the cell content has the role
 * `outer`. The strokes are ordered top to bottom or left to right. At a corner in `corners`
 * each stroke ends where the matching stroke of the other band is.
 */
function splitCompoundBand(
  stroke: TableBorderStrokeRecord,
  strokeCount: 2 | 3,
  corners: CompoundBandCorners | undefined
): readonly TableBorderStrokeRecord[] {
  const horizontal = stroke.side === 'top' || stroke.side === 'bottom';
  const across = horizontal ? stroke.height : stroke.width;
  const strokePt = across / (2 * strokeCount - 1);
  const outerFirst = stroke.side === 'top' || stroke.side === 'left';
  const roles = strokeCount === 2 ? (['outer', 'inner'] as const) : COMPOUND_ROLES;
  const from = horizontal ? stroke.x : stroke.y;
  const to = from + (horizontal ? stroke.width : stroke.height);
  return (outerFirst ? roles : [...roles].reverse()).map((role, index) => {
    const offsetPt = 2 * index * strokePt;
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

const COMPOUND_ROLES = ['outer', 'middle', 'inner'] as const;

/**
 * Split the band `stroke` of `edge` into the strokes its line style paints.
 *
 * A compound or three-dimensional band becomes parallel solid strokes, ordered top to bottom
 * or left to right in page space on every side. A `double` or `triple` band becomes strokes
 * that follow `corners`. A dash-family band keeps its rectangle and gains its dash
 * lengths; a `dashDotStroked` band is marked as a hatch. Any other band is returned as it is.
 */
export function splitTableBorderBand(
  stroke: TableBorderStrokeRecord,
  edge: LineEdge,
  corners?: CompoundBandCorners
): readonly TableBorderStrokeRecord[] {
  const val = edge.line ?? edge.style;
  const sizePt = edge.sizePt ?? edge.widthPt;
  const strokeCount = compoundStrokeCount(val);
  if (strokeCount) return splitCompoundBand(stroke, strokeCount, corners);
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
 * the `limit` on published strokes. `corners` are the corners a `double` or `triple` band
 * follows.
 */
export function splitPublishedTableBands(
  strokes: TableBorderStrokeRecord[],
  from: number,
  edge: LineEdge,
  limit: number,
  corners?: CompoundBandCorners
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
