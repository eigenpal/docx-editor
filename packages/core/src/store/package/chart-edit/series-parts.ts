// The parts of a series that a chart type change carries over: data points, data labels,
// trendlines, error bars, and the type's own options. Each series type of ECMA-376 Part 1,
// 21.2.2 allows a different set of children (§21.2.2.167 scatter `CT_ScatterSer`, §21.2.2.168
// area `CT_AreaSer`, §21.2.2.169 radar `CT_RadarSer`, §21.2.2.170 bar `CT_BarSer`, §21.2.2.171
// line `CT_LineSer`, §21.2.2.172 pie and doughnut `CT_PieSer`). A part the new series type
// allows stays; a part it cannot hold goes. DOM-free.

import { NS, type Element } from './tree.ts';
import { cChild, cChildren, cVal, chartElement, placeChild, without } from './xml.ts';

/** The plot elements a type change writes (see `type.ts`). */
type Plot =
  | 'barChart'
  | 'lineChart'
  | 'areaChart'
  | 'pieChart'
  | 'doughnutChart'
  | 'radarChart'
  | 'scatterChart';

/** The new plot: its element, its grouping, and whether it plots X by Y values. */
export interface SeriesTarget {
  readonly plot: string;
  readonly grouping?: string;
  /** The plot has X and Y value axes: `c:xVal` and `c:yVal`, error bars in both directions. */
  readonly xy: boolean;
}

/**
 * Trendlines (§21.2.2.211 `CT_Trendline`) belong to bar, line, area, and scatter series. Pie,
 * doughnut, and radar series have none.
 */
const TRENDLINES: ReadonlySet<string> = new Set<Plot>([
  'barChart',
  'lineChart',
  'areaChart',
  'scatterChart',
]);

/**
 * The most error bars (§21.2.2.55 `CT_ErrBars`) a series holds: one for bar and line series,
 * two (one per direction) for area and scatter series, none for pie, doughnut, and radar.
 */
const MAX_ERROR_BARS: Readonly<Record<string, number>> = {
  barChart: 1,
  lineChart: 1,
  areaChart: 2,
  scatterChart: 2,
};

/** `CT_ErrBars` (§21.2.2.55). */
const ERROR_BARS_ORDER = [
  'errDir',
  'errBarType',
  'errValType',
  'noEndCap',
  'plus',
  'minus',
  'val',
  'spPr',
  'extLst',
];

/**
 * The data label positions (§21.2.2.48 `dLblPos`, §21.2.3.11 `ST_DLblPos`) that each plot can
 * draw. A label at another position falls back to the plot's default position. Stacked bars
 * have no outside end. Area, doughnut, and radar labels have no position of their own.
 */
function labelPositions(target: SeriesTarget): ReadonlySet<string> {
  switch (target.plot) {
    case 'barChart':
      return new Set(
        target.grouping === 'clustered'
          ? ['ctr', 'inEnd', 'inBase', 'outEnd']
          : ['ctr', 'inEnd', 'inBase']
      );
    case 'lineChart':
    case 'scatterChart':
      return new Set(['ctr', 'l', 'r', 't', 'b']);
    case 'pieChart':
      return new Set(['ctr', 'inEnd', 'outEnd', 'bestFit']);
    default:
      return new Set();
  }
}

/** `el` without a `c:dLblPos` child that `allowed` does not name. */
function withAllowedPosition(el: Element, allowed: ReadonlySet<string>): Element {
  const pos = cVal(el, 'dLblPos');
  if (pos === undefined || allowed.has(pos)) return el;
  return without(el, (e) => e.namespaceUri === NS.c && e.localName === 'dLblPos');
}

/**
 * Data labels (§21.2.2.49 `CT_DLbls`) for the new plot: the same labels, with a position the
 * plot cannot draw removed from the labels and from each label of a single point (§21.2.2.47).
 * Every series type and every plot allows data labels.
 */
export function labelsFor(dLbls: Element, target: SeriesTarget): Element {
  const allowed = labelPositions(target);
  const next = withAllowedPosition(dLbls, allowed);
  return {
    ...next,
    children: next.children.map((k) =>
      k.kind !== 'textValue' && k.namespaceUri === NS.c && k.localName === 'dLbl'
        ? withAllowedPosition(k, allowed)
        : k
    ),
  };
}

/**
 * The error bars of a series that the new series type holds. A category plot draws error bars
 * only along its values, so bars in the X direction (§21.2.2.57 `errDir`, §21.2.3.13
 * `ST_ErrDir`) go. A scatter plot needs the direction, so a bar without one gets `y`.
 */
function errorBarsFor(ser: Element, target: SeriesTarget): Element[] {
  const max = MAX_ERROR_BARS[target.plot] ?? 0;
  const bars: Element[] = [];
  for (const bar of cChildren(ser, 'errBars')) {
    if (bars.length >= max) break;
    const dir = cVal(bar, 'errDir');
    if (target.xy) {
      if (bars.some((b) => cVal(b, 'errDir') === (dir ?? 'y'))) continue;
      bars.push(dir ? bar : placeChild(bar, chartElement('<c:errDir val="y"/>'), ERROR_BARS_ORDER));
    } else if (dir === undefined || dir === 'y') bars.push(bar);
  }
  return bars;
}

/** The parts of a series around its look, each group in the schema order of the new type. */
export interface CarriedParts {
  /** Between `c:spPr` (or `c:marker`) and `c:dPt`: `c:explosion`, `c:invertIfNegative`, `c:pictureOptions`. */
  readonly options: Element[];
  /** `c:dPt`, `c:dLbls`, `c:trendline`, and `c:errBars`, before the data. */
  readonly beforeData: Element[];
  /** `c:shape` of a bar series, after the data. */
  readonly afterData: Element[];
}

/**
 * The parts of `ser` that the new series type holds, in its schema order. `keepPoints` is
 * false when the points of the old plot were colored one by one (pie and doughnut) and the new
 * plot colors the series instead: those point colors go with the plot's own colors.
 */
export function carriedParts(
  ser: Element,
  target: SeriesTarget,
  keepPoints: boolean
): CarriedParts {
  const pie = target.plot === 'pieChart' || target.plot === 'doughnutChart';
  const bar = target.plot === 'barChart';
  const options: Element[] = [];
  const explosion = cChild(ser, 'explosion');
  // §21.2.2.61: a slice moved out from the center. Only pie series (`CT_PieSer`) hold it.
  if (pie && explosion) options.push(explosion);
  // §21.2.2.86: a bar series always gets `c:invertIfNegative`; an old bar keeps its own value.
  if (bar)
    options.push(cChild(ser, 'invertIfNegative') ?? chartElement('<c:invertIfNegative val="0"/>'));
  // §21.2.2.138: picture fills stack or stretch in bar and area series.
  const picture = cChild(ser, 'pictureOptions');
  if (picture && (bar || target.plot === 'areaChart')) options.push(picture);

  const beforeData: Element[] = [];
  // §21.2.2.52: every series type holds data points. A series can have a point of its own for
  // each of thousands of points: a loop, no spread.
  if (keepPoints) for (const dPt of cChildren(ser, 'dPt')) beforeData.push(dPt);
  const dLbls = cChild(ser, 'dLbls');
  if (dLbls) beforeData.push(labelsFor(dLbls, target));
  if (TRENDLINES.has(target.plot))
    for (const trendline of cChildren(ser, 'trendline')) beforeData.push(trendline);
  for (const errBars of errorBarsFor(ser, target)) beforeData.push(errBars);

  // §21.2.2.177: the 3-D shape of a bar series.
  const shape = cChild(ser, 'shape');
  const afterData = bar && shape ? [shape] : [];
  return { options, beforeData, afterData };
}
