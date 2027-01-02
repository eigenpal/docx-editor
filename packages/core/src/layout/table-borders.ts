// Three-state table/cell borders, collapsed-edge conflict resolution, and layout-owned
// compound stroke geometry.
//
// OOXML distinguishes omitted edges (fall through to `tblBorders`), explicit `nil`/`none`
// (suppress), and styled edges. With zero cell spacing the shared grid line picks one
// winner — per grid interval, so a spanning cell may publish different winners against
// different neighbors. A compound line style (`double`, `triple`, the thin-thick styles;
// ST_Border, ECMA-376 §17.18.2) is a rule as wide as its whole band everywhere in layout.
// Layout splits that band into explicit stroke segments in points, with corner-adjusted
// endpoints for `double` and `triple`; paint only scales and draws those records.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { TableBorderStyle } from '@docx-editor.dev/core/store';
import { borderStrokeWidthPt } from './border-metrics.ts';
import { MAX_BORDER_WIDTH_PT } from './paragraph-style.ts';
import { resolveStrictHexFill } from './ooxml-shading.ts';
import { cellDiagonalRecords, type TableCellDiagonalRecord } from './table-cell-diagonals.ts';
export type { TableCellDiagonalRecord } from './table-cell-diagonals.ts';
import { effectiveBorderSide } from './table-border-cascade.ts';
import { tableRowBorderExtents } from './table-row-border-extents.ts';
import {
  compoundBandCorner,
  compoundStrokeCount,
  splitPublishedTableBands,
  tableBorderLine,
  type CompoundBandCorner,
  type TableBorderLine,
} from './table-border-lines.ts';
import {
  buildColumnOwnershipIndexes,
  ownerAt,
  type TableBorderGridResolveWork,
  type TableBorderOwnershipBudget,
} from './table-border-ownership.ts';

export type { TableBorderStyle } from '@docx-editor.dev/core/store';
export type { TableBorderLine } from './table-border-lines.ts';
export type { TableBorderGridResolveWork, TableBorderOwnershipBudget };
export { effectiveBorderSide } from './table-border-cascade.ts';
export {
  createTableBorderOwnershipBudget,
  MAX_BORDER_OWNERSHIP_INTERVALS,
} from './table-border-ownership.ts';
export {
  COMPOUND_BORDER_MIN_GAP_PT,
  COMPOUND_BORDER_MIN_STROKE_PT,
  computeDoubleBorderMetricsPt,
  type CompoundBorderMetrics,
} from './border-metrics.ts';

/** Which physical edge of a box a border sits on. */
export type TableBorderSideName = 'top' | 'right' | 'bottom' | 'left';

/**
 * One border edge in one of three states.
 *
 * Omitted edges inherit. Explicit no-border edges suppress their own inherited rule.
 * An opposing edge can still win, including a rule inherited by the neighboring cell.
 */
export type TableBorderSide =
  | { readonly state: 'omitted' }
  | { readonly state: 'none' }
  | {
      readonly state: 'edge';
      /**
       * The border category that sets the geometry and the conflict rank. Never `double`
       * or `triple`: such an edge is `single`, as wide as its band, and names its style in
       * `line`.
       */
      readonly style: TableBorderStyle;
      /** Validated RRGGBB, or null for auto/missing (paint defaults to black). */
      readonly color: string | null;
      /**
       * Painted band in points: `w:sz` (eighths of a point), or the whole band of `line`.
       * Layout reserves whole twips through borderExtentPt.
       */
      readonly widthPt: number;
      /**
       * The authored line style when it paints more than one solid band (§17.18.2). A
       * `double` or `triple` edge has the style `single` and names its strokes here.
       */
      readonly line?: TableBorderLine;
      /**
       * The authored `w:sz` in points, when the painted band has another width: a `line`, or
       * 0 for a `single` hairline that reserves no space.
       */
      readonly sizePt?: number;
    };

/** A table's six authored border edges: four outer, plus the two interior intervals. */
export interface TableBorderBox {
  readonly top: TableBorderSide;
  readonly left: TableBorderSide;
  readonly bottom: TableBorderSide;
  readonly right: TableBorderSide;
  readonly insideH: TableBorderSide;
  readonly insideV: TableBorderSide;
}

/** The four resolved edges of one cell, after conflict resolution against its neighbours. */
export interface CellBorderBox {
  readonly tl2br?: TableBorderSide;
  readonly tr2bl?: TableBorderSide;
  readonly top: TableBorderSide;
  readonly left: TableBorderSide;
  readonly bottom: TableBorderSide;
  readonly right: TableBorderSide;
}

/** Final edge winner; absent means the side/interval is not drawn. */
export interface ResolvedTableBorderEdge {
  /**
   * The border category. Never `double` or `triple`: such an edge is `single`, as wide as
   * its band, and names its style in `line`.
   */
  readonly style: TableBorderStyle;
  readonly color: string | null;
  /** Painted band in points. */
  readonly widthPt: number;
  /** The authored line style when it paints more than one solid band (§17.18.2). */
  readonly line?: TableBorderLine;
  /**
   * The authored `w:sz` in points, when the painted band has another width: a `line`, or 0 for
   * a `single` hairline that reserves no space.
   */
  readonly sizePt?: number;
}

/**
 * Conflict winner over one grid interval of a cell side.
 *
 * `gridStart`/`gridEnd` are absolute grid column indices for horizontal sides and absolute
 * row indices for vertical sides (half-open). `startPt`/`endPt` are cell-local along-axis
 * positions in layout points.
 */
export interface ResolvedTableBorderEdgeSegment {
  readonly side: TableBorderSideName;
  readonly gridStart: number;
  readonly gridEnd: number;
  readonly startPt: number;
  readonly endPt: number;
  readonly edge: ResolvedTableBorderEdge;
}

/**
 * One published stroke rectangle in cell-local layout points.
 *
 * Paint multiplies x/y/width/height by scale and draws — no metrics, gaps, or corner math.
 */
export interface TableBorderStrokeRecord {
  readonly side: TableBorderSideName;
  readonly role: 'outer' | 'inner' | 'middle' | 'edge';
  readonly color: string | null;
  /** CSS keyword for this stroke (compound strokes are always solid). */
  readonly cssStyle: 'solid' | 'dashed' | 'dotted';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Dash and gap lengths along the stroke in points, ink first, for a dashed line style. */
  readonly dashPt?: readonly number[];
  /** The stroke is the hatch of `dashDotStroked` (`DASH_DOT_STROKED_HATCH`). */
  readonly hatch?: true;
}

/**
 * Layout-owned cell borders after conflict resolution and compound expansion.
 *
 * Convenience `top`/`left`/`bottom`/`right` are set when that side has a single uniform
 * full-span winner (existing consumers / CSS simple edges). Multi-interval winners live
 * only on `edgeSegments`. Compound geometry is always on `strokes`.
 */
export interface ResolvedCellBorders {
  readonly diagonals?: readonly TableCellDiagonalRecord[];
  readonly top?: ResolvedTableBorderEdge;
  readonly left?: ResolvedTableBorderEdge;
  readonly bottom?: ResolvedTableBorderEdge;
  readonly right?: ResolvedTableBorderEdge;
  readonly edgeSegments?: readonly ResolvedTableBorderEdgeSegment[];
  readonly strokes?: readonly TableBorderStrokeRecord[];
}

/** Soft cap on published stroke rectangles per cell (security / pathological spans). */
export const MAX_TABLE_BORDER_STROKES = 256;

const OMITTED: TableBorderSide = { state: 'omitted' };
const NONE: TableBorderSide = { state: 'none' };

const EMPTY_TABLE_BORDERS: TableBorderBox = {
  top: OMITTED,
  left: OMITTED,
  bottom: OMITTED,
  right: OMITTED,
  insideH: OMITTED,
  insideV: OMITTED,
};

const EMPTY_CELL_BORDERS: CellBorderBox = {
  top: OMITTED,
  left: OMITTED,
  bottom: OMITTED,
  right: OMITTED,
};

/** Border number of a style; also the precedence rank when weighted rules tie. */
const BORDER_NUMBER: Readonly<Record<TableBorderStyle, number>> = {
  single: 1,
  thick: 2,
  double: 3,
  dotted: 4,
  dashed: 5,
  triple: 10,
};

/** The border number of an edge: a `double` or `triple` line keeps the number of its style. */
function borderNumber(edge: {
  readonly style: TableBorderStyle;
  readonly line?: TableBorderLine;
}): number {
  return edge.line === 'double' || edge.line === 'triple'
    ? BORDER_NUMBER[edge.line]
    : BORDER_NUMBER[edge.style];
}

// `double`, `triple` and the thin-thick styles have no entry: they are rules of the style
// `single` as wide as their band, and `tableBorderLine` keeps their strokes.
const STYLE_FROM_VAL = new Map<string, TableBorderStyle>([
  ['single', 'single'],
  ['thick', 'thick'],
  ['dotted', 'dotted'],
  ['dashed', 'dashed'],
  ['dashSmallGap', 'dashed'],
  ['dotDash', 'dashed'],
  ['dotDotDash', 'dashed'],
  // Common aliases → nearest CSS-representable style.
  ['wave', 'single'],
  ['hairline', 'single'],
  ['inset', 'single'],
  ['outset', 'single'],
]);

function childNamed(node: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]!;
    if (child.kind !== 'textValue' && child.localName === localName) return child;
  }
  return undefined;
}

function attributeValue(node: OoxmlElement, localName: string): string | undefined {
  return node.attributes.find((attribute) => attribute.localName === localName)?.value;
}

function integer(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * The painted width of a `single` table rule without a size, in points: the two-eighth minimum
 * of a line border (`w:sz`, CT_Border, ECMA-376 Part 1 §17.3.4).
 */
const HAIRLINE_WIDTH_PT = 0.25;

/**
 * True for a `single` table rule whose `w:sz` (ST_EighthPointMeasure, ECMA-376 Part 1
 * §17.18.23) is zero or absent; the attribute is optional and has no default. The rule paints
 * a hairline, and rows and columns reserve no space for it. Malformed text is neither, and
 * keeps the default width.
 */
function isHairline(val: string, size: string | undefined): boolean {
  return val === 'single' && (size === undefined || integer(size) === 0);
}

function clampWidthPt(eighths: number | null): number {
  if (eighths === null) return 0.5;
  const pt = eighths / 8;
  if (!Number.isFinite(pt) || pt <= 0) return 0.5;
  return pt > MAX_BORDER_WIDTH_PT ? MAX_BORDER_WIDTH_PT : pt;
}

/** Read one OOXML border child into the three-state model. */
export function readBorderSide(node: OoxmlElement | undefined): TableBorderSide {
  if (!node) return OMITTED;
  const val = attributeValue(node, 'val');
  if (!val) return OMITTED;
  if (val === 'nil' || val === 'none') return NONE;
  const style = STYLE_FROM_VAL.get(val) ?? 'single';
  const colorRaw = attributeValue(node, 'color');
  // Hostile non-hex colors become null (paint defaults to black); style/width still count.
  const color =
    colorRaw === undefined || colorRaw === 'auto' ? null : (resolveStrictHexFill(colorRaw) ?? null);
  const size = attributeValue(node, 'sz');
  if (isHairline(val, size))
    return { state: 'edge', style, color, widthPt: HAIRLINE_WIDTH_PT, sizePt: 0 };
  const widthPt = clampWidthPt(integer(size));
  const line = tableBorderLine(val);
  if (!line) return { state: 'edge', style, color, widthPt };
  const band = borderStrokeWidthPt(line, widthPt);
  return band === widthPt
    ? { state: 'edge', style, color, widthPt, line }
    : { state: 'edge', style, color, widthPt: band, line, sizePt: widthPt };
}

function readBox(
  container: OoxmlElement | undefined,
  sides: readonly TableBorderSideName[]
): CellBorderBox {
  if (!container) return EMPTY_CELL_BORDERS;
  const result: {
    top: TableBorderSide;
    left: TableBorderSide;
    bottom: TableBorderSide;
    right: TableBorderSide;
  } = {
    top: OMITTED,
    left: OMITTED,
    bottom: OMITTED,
    right: OMITTED,
  };
  for (let index = 0; index < sides.length; index += 1) {
    const side = sides[index]!;
    // `w:start`/`w:end` are the direction-relative spellings of the vertical sides, and in
    // the ISO Strict schema they are the ONLY ones `CT_TcBorders` / `CT_TblBorders` declare
    // (wml.xsd `CT_TcBorders`, `CT_TblBorders`). Reading the transitional names alone lost
    // every vertical rule in a Strict-authored document — the cell simply drew no border.
    const relative = side === 'left' ? 'start' : side === 'right' ? 'end' : undefined;
    const element =
      childNamed(container, side) ?? (relative ? childNamed(container, relative) : undefined);
    result[side] = readBorderSide(element);
  }
  return result;
}

/**
 * Read a table's `w:tblBorders`, dropping or clamping hostile values.
 *
 * Widths and colours come from a file: an out-of-range `w:sz` becomes a layout dimension, so it is
 * bounded here rather than downstream.
 */
export function readTableBorders(tblPr: OoxmlElement | undefined): TableBorderBox {
  const container = tblPr && childNamed(tblPr, 'tblBorders');
  if (!container) return EMPTY_TABLE_BORDERS;
  const cell = readBox(container, ['top', 'left', 'bottom', 'right']);
  return {
    ...cell,
    insideH: readBorderSide(childNamed(container, 'insideH')),
    insideV: readBorderSide(childNamed(container, 'insideV')),
  };
}

/**
 * One row's table borders: the sides its `w:tblPrEx` states over the table's own, or
 * undefined when the row states none. An exception replaces the table's properties for that
 * row only, so a borderless footer row in a gridded table paints no rule.
 */
export function rowExceptionBorders(
  row: OoxmlElement,
  table: TableBorderBox
): TableBorderBox | undefined {
  const exception = childNamed(row, 'tblPrEx');
  if (!exception) return undefined;
  const own = readTableBorders(exception);
  if (own === EMPTY_TABLE_BORDERS) return undefined;
  const pick = (base: TableBorderSide, over: TableBorderSide) =>
    over.state === 'omitted' ? base : over;
  return {
    top: pick(table.top, own.top),
    left: pick(table.left, own.left),
    bottom: pick(table.bottom, own.bottom),
    right: pick(table.right, own.right),
    insideH: pick(table.insideH, own.insideH),
    insideV: pick(table.insideV, own.insideV),
  };
}

/** Read one cell's `w:tcBorders`, under the same bounds {@link readTableBorders} applies. */
export function readCellBorders(tcPr: OoxmlElement | undefined): CellBorderBox {
  const container = tcPr && childNamed(tcPr, 'tcBorders');
  const box = readBox(container, ['top', 'left', 'bottom', 'right']);
  if (!container) return box;
  return {
    ...box,
    tl2br: readBorderSide(childNamed(container, 'tl2br')),
    tr2bl: readBorderSide(childNamed(container, 'tr2bl')),
  };
}

/** Weighted border selection (MS-OI29500 §2.1.169, tcBorders).
 * https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/7c791c5d-44c3-4fe8-abdd-8f136761bb93
 */
export function borderWeight(side: TableBorderSide): number {
  // A hairline without a size loses to every sized rule, and still wins over no border.
  if (side.state !== 'edge' || side.sizePt === 0) return 0;
  if (side.style === 'dotted' || side.style === 'dashed') return 1;
  return Math.max(1, Math.round((side.sizePt ?? side.widthPt) * 8)) * borderNumber(side);
}

function colorBrightness(color: string | null): readonly number[] {
  if (!color) return [0, 0, 0]; // auto resolves to black.
  const r = Number.parseInt(color.slice(0, 2), 16);
  const g = Number.parseInt(color.slice(2, 4), 16);
  const b = Number.parseInt(color.slice(4, 6), 16);
  return [r + b + 2 * g, b + 2 * g, g];
}

/**
 * Pick the winner between two candidates on a shared grid line (zero cell spacing).
 *
 * `none` loses to any edge; two `none`/omitted do not paint. Weighted widths decide;
 * equal weights rank by style, then prefer the darker color, then `preferFirst`
 * (reading-order / first candidate).
 */
export function resolveBorderConflict(
  first: TableBorderSide,
  second: TableBorderSide,
  preferFirst = true
): TableBorderSide {
  if (first.state === 'omitted') return second.state === 'omitted' ? OMITTED : second;
  if (second.state === 'omitted') return first;
  if (first.state === 'none') return second.state === 'none' ? NONE : second;
  if (second.state === 'none') return first;

  const w1 = borderWeight(first);
  const w2 = borderWeight(second);
  if (w1 > w2) return first;
  if (w2 > w1) return second;
  const s1 = borderNumber(first);
  const s2 = borderNumber(second);
  if (s1 !== s2) return s1 > s2 ? first : second;
  const b1 = colorBrightness(first.color);
  const b2 = colorBrightness(second.color);
  for (let index = 0; index < b1.length; index++) {
    if (b1[index]! < b2[index]!) return first;
    if (b2[index]! < b1[index]!) return second;
  }
  return preferFirst ? first : second;
}

function asResolved(side: TableBorderSide): ResolvedTableBorderEdge | undefined {
  if (side.state !== 'edge') return undefined;
  const { state: _state, ...edge } = side;
  return edge;
}

function tableFallback(
  table: TableBorderBox,
  side: TableBorderSideName,
  interior: boolean
): TableBorderSide {
  if (!interior) return table[side];
  if (side === 'top' || side === 'bottom') return table.insideH;
  return table.insideV;
}

export interface BorderGridCell {
  readonly gridColumn: number;
  readonly gridSpan: number;
  readonly vMergeContinue: boolean;
  readonly borders: CellBorderBox;
  /** Set on restart cells that visually span into later rows. */
  readonly mergeRowSpan?: number;
  /** The row's `w:tblPrEx` table borders, which replace the table's own for this cell. */
  readonly rowTableBorders?: TableBorderBox;
}

export interface RawInterval {
  gridStart: number;
  gridEnd: number;
  edge: ResolvedTableBorderEdge | undefined;
}

function edgesEqual(
  a: ResolvedTableBorderEdge | undefined,
  b: ResolvedTableBorderEdge | undefined
): boolean {
  if (a === undefined && b === undefined) return true;
  if (!a || !b) return false;
  return (
    a.style === b.style &&
    a.color === b.color &&
    a.widthPt === b.widthPt &&
    a.line === b.line &&
    a.sizePt === b.sizePt
  );
}

/** Append ordered intervals, merging only the unpublished contiguous winner. */
function appendInterval(
  intervals: RawInterval[],
  gridStart: number,
  gridEnd: number,
  side: TableBorderSide
): void {
  const edge = side.state === 'edge' ? side : undefined;
  const previous = intervals[intervals.length - 1];
  if (previous && previous.gridEnd === gridStart && edgesEqual(previous.edge, edge)) {
    previous.gridEnd = gridEnd;
  } else {
    intervals.push({ gridStart, gridEnd, edge: asResolved(side) });
  }
}

function convenienceEdge(
  intervals: readonly RawInterval[],
  fullStart: number,
  fullEnd: number
): ResolvedTableBorderEdge | undefined {
  const painted = intervals.filter((interval) => interval.edge !== undefined);
  if (painted.length !== 1) return undefined;
  const only = painted[0]!;
  if (only.gridStart !== fullStart || only.gridEnd !== fullEnd) return undefined;
  return only.edge;
}

/**
 * The absolute grid a table's borders are drawn on: column widths, and per-row tops and heights.
 *
 * Shared by every edge so adjacent cells resolve to the SAME line, rather than each computing its
 * own and leaving a hairline gap between them.
 */
export interface BorderGridGeometry {
  /** Center simple horizontal strokes on collapsed row boundaries. */
  readonly collapsedHorizontal?: boolean;
  /** Absolute column widths for the whole table (points). */
  readonly columnWidthsPt: readonly number[];
  /**
   * Per laid-out row: absolute top and height in the same coordinate space as cell boxes
   * (only relative differences matter for vertical edge segmentation).
   */
  readonly rowBands: readonly { readonly y: number; readonly height: number }[];
  /** Per laid-out cell: width/height after vMerge expansion (cell-local stroke space). */
  readonly cellBoxes: readonly (readonly {
    readonly width: number;
    readonly height: number;
    /** False when a split occurrence still reserves a shared bottom stroke. */
    readonly outerBottomInsetReserved?: boolean;
    /** Simple vertical strokes share the cell grid line with legacy padding. */
    readonly centeredSideRules?: boolean;
    /** Simple vertical strokes paint centered on the grid line. */
    readonly centeredSidePaint?: boolean;
  }[])[];
}

function sumRange(values: readonly number[], start: number, end: number): number {
  let total = 0;
  const last = Math.min(end, values.length);
  for (let i = Math.max(0, start); i < last; i += 1) total += values[i]!;
  return total;
}

export function cssStyleForEdge(style: TableBorderStyle): 'solid' | 'dashed' | 'dotted' {
  if (style === 'dashed') return 'dashed';
  if (style === 'dotted') return 'dotted';
  return 'solid';
}

function pushStroke(strokes: TableBorderStrokeRecord[], stroke: TableBorderStrokeRecord): void {
  if (strokes.length >= MAX_TABLE_BORDER_STROKES) return;
  if (!(stroke.width > 0) || !(stroke.height > 0)) return;
  strokes.push(stroke);
}

/** The cell-local rectangle of the band of `edge` over `startPt`..`endPt` of `side`. */
function simpleBandBox(
  side: TableBorderSideName,
  edge: ResolvedTableBorderEdge,
  startPt: number,
  endPt: number,
  cellW: number,
  cellH: number,
  centered: boolean
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const horizontal = side === 'top' || side === 'bottom';
  const w = edge.widthPt;
  // A rule starts AT its grid line and runs in the direction of flow: a shared horizontal
  // band downward into the row below, a vertical rule rightward into the column to its
  // right. Neither is drawn inward, so columns of different widths share one grid line.
  // Captured in `.cache/pdf/claude-band-mixed/` and `.cache/pdf/claude-vertical-rules/`.
  // Admitted legacy vertical rules still straddle their line, and a terminal or outer rule
  // keeps its inward geometry so it stays inside the table.
  const x = horizontal
    ? startPt
    : centered
      ? side === 'right'
        ? cellW - w / 2
        : -w / 2
      : side === 'right'
        ? cellW
        : 0;
  return {
    x,
    y: !horizontal ? startPt : side === 'bottom' ? cellH - (centered ? 0 : w) : 0,
    width: horizontal ? endPt - startPt : w,
    height: horizontal ? w : endPt - startPt,
  };
}

/** Stroke geometry for one cell from its resolved side intervals. */
export function publishFromIntervals(
  top: readonly RawInterval[],
  left: readonly RawInterval[],
  bottom: readonly RawInterval[],
  right: readonly RawInterval[],
  cellW: number,
  cellH: number,
  columnWidthsPt: readonly number[],
  gridColumn: number,
  rowOffsetsPt: readonly number[],
  rowIndex: number,
  centered = false,
  outerBottom = false,
  centeredSides = false,
  publishAllSides = false
): ResolvedCellBorders {
  const toSegments = (
    side: TableBorderSideName,
    raw: readonly RawInterval[],
    axisIsHorizontal: boolean
  ): ResolvedTableBorderEdgeSegment[] => {
    const segments: ResolvedTableBorderEdgeSegment[] = [];
    for (const interval of raw) {
      if (!interval.edge) continue;
      let startPt: number;
      let endPt: number;
      if (axisIsHorizontal) {
        startPt = sumRange(columnWidthsPt, gridColumn, interval.gridStart);
        endPt = sumRange(columnWidthsPt, gridColumn, interval.gridEnd);
      } else {
        // rowOffsetsPt[i] = offset of row (rowIndex+i) from cell top; length mergeSpan+1
        startPt = rowOffsetsPt[interval.gridStart - rowIndex] ?? 0;
        endPt = rowOffsetsPt[interval.gridEnd - rowIndex] ?? cellH;
      }
      segments.push({
        side,
        gridStart: interval.gridStart,
        gridEnd: interval.gridEnd,
        startPt,
        endPt,
        edge: interval.edge,
      });
    }
    return segments;
  };

  const topSegs = toSegments('top', top, true);
  const leftSegs = toSegments('left', left, false);
  const bottomSegs = toSegments('bottom', bottom, true);
  const rightSegs = toSegments('right', right, false);
  const edgeSegments = [...topSegs, ...rightSegs, ...bottomSegs, ...leftSegs];

  const isFull = (segments: readonly ResolvedTableBorderEdgeSegment[], extent: number): boolean =>
    segments.length === 1 &&
    Math.abs(segments[0]!.startPt) < 1e-6 &&
    Math.abs(segments[0]!.endPt - extent) < 1e-6;

  const topIsFull = isFull(topSegs, cellW);
  const leftIsFull = isFull(leftSegs, cellH);
  const bottomIsFull = isFull(bottomSegs, cellW);
  const rightIsFull = isFull(rightSegs, cellH);

  const strokes: TableBorderStrokeRecord[] = [];
  const segmentsOf = { top: topSegs, left: leftSegs, bottom: bottomSegs, right: rightSegs };
  const centeredOn = (side: TableBorderSideName): boolean =>
    side === 'left' || side === 'right'
      ? centeredSides
      : centered && side !== 'top' && !(side === 'bottom' && outerBottom);
  const boxOf = (side: TableBorderSideName, segment: ResolvedTableBorderEdgeSegment) =>
    simpleBandBox(
      side,
      segment.edge,
      segment.startPt,
      segment.endPt,
      cellW,
      cellH,
      centeredOn(side)
    );
  // The corner the band of `side` makes with a band of the same `line` (`double` or
  // `triple`) that starts (`joinsAtStart`) or ends on it. `side` must reach that corner
  // itself, at its own start (`sideAtStart`) or end.
  const compoundCorner = (
    side: TableBorderSideName,
    line: TableBorderLine | undefined,
    sideAtStart: boolean,
    joinsAtStart: boolean
  ): CompoundBandCorner | undefined => {
    const strokeCount = compoundStrokeCount(line);
    const segments = segmentsOf[side];
    const segment = sideAtStart ? segments[0] : segments[segments.length - 1];
    if (!strokeCount || !segment || segment.edge.line !== line) return undefined;
    const horizontal = side === 'top' || side === 'bottom';
    const reaches = sideAtStart
      ? Math.abs(segment.startPt) < 1e-6
      : Math.abs(segment.endPt - (horizontal ? cellW : cellH)) < 1e-6;
    if (!reaches) return undefined;
    const box = boxOf(side, segment);
    // `side` is horizontal when the band that meets it is vertical.
    return compoundBandCorner(
      horizontal ? box.y : box.x,
      horizontal ? box.height : box.width,
      strokeCount,
      joinsAtStart,
      horizontal
    );
  };
  const expandSide = (
    side: TableBorderSideName,
    segments: readonly ResolvedTableBorderEdgeSegment[],
    fullSide: boolean
  ): void => {
    const horizontal = side === 'top' || side === 'bottom';
    const extent = horizontal ? cellW : cellH;
    // A top or left band lies at the start of the sides it meets, a bottom or right band
    // at their end.
    const firstSide = side === 'top' || side === 'left';
    for (const segment of segments) {
      const { edge, startPt, endPt } = segment;
      if (
        publishAllSides ||
        edge.line !== undefined ||
        !fullSide ||
        (centered && horizontal) ||
        side === 'right' ||
        (centeredSides && side === 'left')
      ) {
        // Multi-interval simple edges cannot use CSS border-*; publish stroke geometry.
        // A full simple RIGHT edge publishes it too: CSS draws a right border INSIDE its
        // element, and every vertical rule draws from the grid line
        // rightward. A left, top or separated bottom edge already starts at its own line,
        // which is exactly what CSS border-box draws, so those stay on CSS. A patterned or
        // multi-stroke line style always publishes, split into its own strokes.
        const from = strokes.length;
        pushStroke(strokes, {
          side,
          role: 'edge',
          color: edge.color,
          cssStyle: cssStyleForEdge(edge.style),
          ...boxOf(side, segment),
        });
        // A `double` or `triple` band that reaches a corner of the cell joins the band of
        // the same style of the side it meets there, stroke to matching stroke.
        const corners = compoundStrokeCount(edge.line)
          ? {
              start:
                Math.abs(startPt) < 1e-6
                  ? compoundCorner(horizontal ? 'left' : 'top', edge.line, firstSide, true)
                  : undefined,
              end:
                Math.abs(endPt - extent) < 1e-6
                  ? compoundCorner(horizontal ? 'right' : 'bottom', edge.line, firstSide, false)
                  : undefined,
            }
          : undefined;
        splitPublishedTableBands(strokes, from, edge, MAX_TABLE_BORDER_STROKES, corners);
      }
    }
  };

  expandSide('top', topSegs, topIsFull);
  expandSide('left', leftSegs, leftIsFull);
  expandSide('bottom', bottomSegs, bottomIsFull);
  expandSide('right', rightSegs, rightIsFull);

  const result: {
    top?: ResolvedTableBorderEdge;
    left?: ResolvedTableBorderEdge;
    bottom?: ResolvedTableBorderEdge;
    right?: ResolvedTableBorderEdge;
    edgeSegments?: ResolvedTableBorderEdgeSegment[];
    strokes?: TableBorderStrokeRecord[];
  } = {};

  if (topIsFull && topSegs[0]) result.top = topSegs[0].edge;
  if (leftIsFull && leftSegs[0]) result.left = leftSegs[0].edge;
  if (bottomIsFull && bottomSegs[0]) result.bottom = bottomSegs[0].edge;
  if (rightIsFull && rightSegs[0]) result.right = rightSegs[0].edge;

  if (edgeSegments.length > 0) result.edgeSegments = edgeSegments;
  if (strokes.length > 0) result.strokes = strokes;
  return result;
}

/**
 * Resolve borders for every cell in a laid-out table fragment.
 *
 * Shared vertical edges: conflict(left.right, right.left) → assigned to the left cell,
 * segmented per row when a vMerge restart faces differing neighbors.
 * Shared horizontal edges: conflict(above.bottom, below.top) → assigned to the above cell,
 * segmented per grid column when a gridSpan cell faces differing below neighbors; vMerge
 * interior seams are suppressed per interval.
 *
 * When `geometry` is provided, compound edges expand into explicit stroke records with
 * corner-adjusted endpoints in cell-local points.
 */
export function resolveTableCellBorderGrid(
  rows: readonly (readonly BorderGridCell[])[],
  table: TableBorderBox,
  columnCount: number,
  geometry?: BorderGridGeometry,
  work?: TableBorderGridResolveWork,
  ownershipBudget?: TableBorderOwnershipBudget
): ResolvedCellBorders[][] {
  const rowCount = rows.length;
  const result: ResolvedCellBorders[][] = rows.map((row) => row.map(() => ({})));
  if (work) {
    work.ownershipSlotsWritten = 0;
    work.columnLookups = 0;
  }
  const ownership = buildColumnOwnershipIndexes(rows, columnCount, work, ownershipBudget);
  const rowExtents = tableRowBorderExtents(rows, columnCount);

  const effective = (
    cell: BorderGridCell,
    side: TableBorderSideName,
    interior: boolean
  ): TableBorderSide =>
    effectiveBorderSide(
      cell.borders[side],
      tableFallback(cell.rowTableBorders ?? table, side, interior),
      {
        interior,
      }
    );

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const row = rows[rowIndex]!;
    for (let cellIndex = 0; cellIndex < row.length; cellIndex += 1) {
      const cell = row[cellIndex]!;
      if (cell.vMergeContinue) {
        result[rowIndex]![cellIndex] = {};
        continue;
      }

      const mergeSpan = cell.mergeRowSpan ?? 1;
      const lastMergeRow = rowIndex + mergeSpan - 1;
      const isTop = rowIndex === 0;
      const isBottom = lastMergeRow === rowCount - 1;
      const lastCol = cell.gridColumn + cell.gridSpan - 1;
      // A vertically merged cell (`w:vMerge`, ECMA-376 Part 1 §17.4.84) keeps each member's
      // own `w:tcBorders` (§17.4.66): the restart cell gives the top edge, each row's member
      // gives the left and right edges beside that row, and the last member gives the bottom.
      const member = (r: number): BorderGridCell => {
        if (r === rowIndex) return cell;
        const owner = ownerAt(ownership, r, cell.gridColumn, work);
        return owner?.cell.vMergeContinue && owner.cell.gridColumn === cell.gridColumn
          ? owner.cell
          : cell;
      };
      const last = member(lastMergeRow);

      // --- top (outer; interior owned by row above) — per grid column ---
      // A column with no cell above (`gridBefore`/`gridAfter` in the row above, ECMA-376 Part 1
      // §17.4.15/§17.4.14) is an outer edge too, so the cell draws the table's top border there.
      // A row's cells are contiguous, so the row above covers exactly its extent.
      const top: RawInterval[] = [];
      const above = isTop ? undefined : rowExtents[rowIndex - 1];
      for (let col = cell.gridColumn; col <= lastCol; col += 1) {
        if (isTop || !above || col < above.start || col >= above.end) {
          appendInterval(top, col, col + 1, effective(cell, 'top', false));
        }
      }

      // Row perimeters can move inward after skipped grid columns.
      const left: RawInterval[] = [];
      for (let r = rowIndex; r <= lastMergeRow; r += 1) {
        if (cell.gridColumn !== rowExtents[r]?.start) continue;
        appendInterval(left, r, r + 1, effective(member(r), 'left', false));
      }

      // --- bottom (owned here; conflict with below.top per grid column) ---
      const bottom: RawInterval[] = [];
      for (let col = cell.gridColumn; col <= lastCol; col += 1) {
        let edge: TableBorderSide;
        if (isBottom) {
          edge = effective(last, 'bottom', false);
        } else {
          const below = ownerAt(ownership, lastMergeRow + 1, col, work);
          // Suppress only intervals whose below cell is a vMerge continue covering this col.
          if (below?.cell.vMergeContinue) {
            edge = OMITTED;
          } else if (!below) {
            // No cell below this column: an outer edge, as the top edge above.
            edge = effective(last, 'bottom', false);
          } else {
            edge = resolveBorderConflict(
              effective(last, 'bottom', true),
              effective(below.cell, 'top', true)
            );
          }
        }
        appendInterval(bottom, col, col + 1, edge);
      }

      // --- right (owned here; conflict with neighbor.left per merge row) ---
      const right: RawInterval[] = [];
      for (let r = rowIndex; r <= lastMergeRow; r += 1) {
        let edge: TableBorderSide;
        const own = member(r);
        if (lastCol >= (rowExtents[r]?.end ?? columnCount) - 1) {
          edge = effective(own, 'right', false);
        } else {
          const neighbor = ownerAt(ownership, r, lastCol + 1, work);
          edge = resolveBorderConflict(
            effective(own, 'right', true),
            neighbor
              ? effective(neighbor.cell, 'left', true)
              : (own.rowTableBorders ?? table).insideV
          );
        }
        appendInterval(right, r, r + 1, edge);
      }

      if (!geometry) {
        // Geometry-free path (unit tests of conflict only): publish convenience edges when
        // the side collapses to one uniform full-span winner.
        const resolved: {
          top?: ResolvedTableBorderEdge;
          left?: ResolvedTableBorderEdge;
          bottom?: ResolvedTableBorderEdge;
          right?: ResolvedTableBorderEdge;
          edgeSegments?: ResolvedTableBorderEdgeSegment[];
        } = {};
        const topEdge = convenienceEdge(top, cell.gridColumn, lastCol + 1);
        const leftEdge = convenienceEdge(left, rowIndex, lastMergeRow + 1);
        const bottomEdge = convenienceEdge(bottom, cell.gridColumn, lastCol + 1);
        const rightEdge = convenienceEdge(right, rowIndex, lastMergeRow + 1);
        if (topEdge) resolved.top = topEdge;
        if (leftEdge) resolved.left = leftEdge;
        if (bottomEdge) resolved.bottom = bottomEdge;
        if (rightEdge) resolved.right = rightEdge;

        const edgeSegments: ResolvedTableBorderEdgeSegment[] = [];
        const pushGeomFree = (
          side: TableBorderSideName,
          intervals: readonly RawInterval[]
        ): void => {
          for (const interval of intervals) {
            if (!interval.edge) continue;
            edgeSegments.push({
              side,
              gridStart: interval.gridStart,
              gridEnd: interval.gridEnd,
              startPt: interval.gridStart,
              endPt: interval.gridEnd,
              edge: interval.edge,
            });
          }
        };
        pushGeomFree('top', top);
        pushGeomFree('left', left);
        pushGeomFree('bottom', bottom);
        pushGeomFree('right', right);
        if (edgeSegments.length > 0) resolved.edgeSegments = edgeSegments;
        result[rowIndex]![cellIndex] = resolved;
        continue;
      }

      const cellBox = geometry.cellBoxes[rowIndex]![cellIndex]!;
      const rowOffsets: number[] = [0];
      let acc = 0;
      for (let r = rowIndex; r <= lastMergeRow; r += 1) {
        const band = geometry.rowBands[r]!;
        acc += band.height;
        rowOffsets.push(acc);
      }
      // Prefer the expanded cell height when floating-point drift appears.
      if (rowOffsets.length > 1) {
        rowOffsets[rowOffsets.length - 1] = cellBox.height;
      }

      // A diagonal's viewport must start at the physical outer cell corner. Publishing
      // every side here keeps CSS border widths at zero; otherwise an absolute SVG's
      // containing block starts inside a CSS top/left border, including pixel rounding.
      const diagonals = cellDiagonalRecords(cell.borders, cellBox.width, cellBox.height);
      const physical = publishFromIntervals(
        top,
        left,
        bottom,
        right,
        cellBox.width,
        cellBox.height,
        geometry.columnWidthsPt,
        cell.gridColumn,
        rowOffsets,
        rowIndex,
        geometry.collapsedHorizontal,
        isBottom && cellBox.outerBottomInsetReserved !== false,
        cellBox.centeredSidePaint ?? cellBox.centeredSideRules,
        diagonals.length > 0
      );
      result[rowIndex]![cellIndex] = diagonals.length ? { ...physical, diagonals } : physical;
    }
  }

  return result;
}

/**
 * Space reserved for a table or cell border (w:tblBorders, CT_TblBorders,
 * ECMA-376 Part 1 §17.4.38 and w:tcBorders, CT_TcBorders, §17.4.66).
 * Layout truncates w:sz (CT_Border, §17.3.4, ST_EighthPointMeasure,
 * §17.18.23) to whole twips before building a compound band (ST_Border,
 * §17.18.2). Conflict resolution and paint retain the authored stroke. A
 * `single` rule with a zero or absent w:sz reserves nothing and still paints.
 */
export function borderExtentPt(
  edge: ResolvedTableBorderEdge | TableBorderSide | undefined
): number {
  if (!edge || ('state' in edge && edge.state !== 'edge')) return 0;
  const stroke = edge.sizePt ?? edge.widthPt;
  if (stroke === 0) return 0;
  const reserved = Math.floor(stroke * 20 + 1e-8) / 20;
  if (reserved === stroke) return edge.widthPt;
  return edge.line && edge.sizePt !== undefined
    ? borderStrokeWidthPt(edge.line, reserved)
    : reserved;
}

/**
 * The painted width of a rule that layout reserves space for, else 0. Geometry that measures
 * the stroke itself reads this, so a rule that reserves nothing acts as an absent one.
 */
export function reservedStrokePt(
  edge: ResolvedTableBorderEdge | TableBorderSide | undefined
): number {
  if (!edge || ('state' in edge && edge.state !== 'edge')) return 0;
  return edge.sizePt === 0 ? 0 : edge.widthPt;
}

export const EMPTY_TABLE_BORDER_BOX = EMPTY_TABLE_BORDERS;
export const EMPTY_CELL_BORDER_BOX = EMPTY_CELL_BORDERS;
