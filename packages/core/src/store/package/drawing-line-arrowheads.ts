import {
  recordArc,
  transformPath,
  visitStrokeSegments,
  type VectorShapePoint,
} from './drawing-vector-point.ts';
import { schemaAttributeValue } from './ooxml-drawing-rules.ts';
import { DRAWINGML_MAIN_NAMESPACE_URI, type OoxmlElement } from './ooxml-tree.ts';

type Point = VectorShapePoint;
type EndType = 'triangle' | 'stealth' | 'diamond' | 'oval' | 'arrow';
type End = { type: EndType; width: Size; length: Size };
type Size = 'sm' | 'med' | 'lg';

const END_TYPES: ReadonlySet<string> = new Set(['triangle', 'stealth', 'diamond', 'oval', 'arrow']);
/** Samples of an oval line end for bounds and hit testing. */
const OVAL_POINTS = 16;
/** Segments of the round cap on each arm of an open arrow. */
const CAP_SEGMENTS = 6;
/** Line ends never scale below the size they have on a 2 pt line (25,400 EMU). */
const MIN_END_UNIT_EMU = 25_400;
/** Full width and length of a line end, in end units. */
const END_SIZE: Readonly<Record<Size, number>> = { sm: 2, med: 3, lg: 5 };
/** How far a stealth end's notch sits behind its tip, by length, in end units. */
const STEALTH_NOTCH: Readonly<Record<Size, number>> = { sm: 1, med: 2, lg: 3 };
/** An open arrow's arm reach behind its apex, by length, in end units. */
const ARROW_REACH: Readonly<Record<Size, number>> = { sm: 2, med: 3, lg: 4.5 };
/** An open arrow's arm spread from the line axis, by width, in end units. */
const ARROW_SPREAD: Readonly<Record<Size, number>> = { sm: 1.25, med: 1.75, lg: 2.5 };

/**
 * The filled outline of one line end at `tip`, pointing along unit vector (ux, uy), in the
 * stroke colour. Sizes are in end units: the line width, but never less than 2 pt.
 *
 * Every outline starts at the line end, which the paint clip and group transforms read.
 * A centred outline then starts with a zero-width cut from its centre to its front point
 * on the line axis, so the second point gives the line direction.
 *
 * - `triangle`: a solid triangle whose tip is the line end.
 * - `stealth`: a triangle with its back notched in toward the tip.
 * - `diamond` and `oval`: centred on the line end.
 * - `arrow`: an open V stroked at the line width with round arm ends, its outer point on
 *   the line end.
 */
function endOutline(tip: Point, ux: number, uy: number, end: End, strokeWidth: number): Point[] {
  const unit = Math.max(strokeWidth, MIN_END_UNIT_EMU);
  const length = END_SIZE[end.length] * unit;
  const half = (END_SIZE[end.width] * unit) / 2;
  const at = (along: number, across: number): Point => ({
    x: tip.x + ux * along - uy * across,
    y: tip.y + uy * along + ux * across,
  });
  switch (end.type) {
    case 'triangle':
      return [tip, at(-length, half), at(-length, -half)];
    case 'stealth':
      return [tip, at(-length, half), at(-STEALTH_NOTCH[end.length] * unit, 0), at(-length, -half)];
    case 'diamond':
      return [
        tip,
        at(length / 2, 0),
        at(0, half),
        at(-length / 2, 0),
        at(0, -half),
        at(length / 2, 0),
      ];
    case 'oval': {
      // ECMA-376 Part 1, a:headEnd (20.1.8.38) and a:tailEnd (20.1.8.57),
      // CT_LineEndProperties. Draw the oval (20.1.10.33, ST_LineEndType)
      // about the line end, then turn its samples and controls together.
      const points: Point[] = [{ x: 0, y: 0 }];
      const step = (2 * Math.PI) / OVAL_POINTS;
      for (let index = 0; index <= OVAL_POINTS; index += 1) {
        const angle = index * step;
        points.push({ x: (Math.cos(angle) * length) / 2, y: Math.sin(angle) * half });
        if (index && index % 2 === 0)
          recordArc(points, 2, length / 2, half, angle - 2 * step, angle);
      }
      return transformPath(points, ({ x, y }) => at(x, y));
    }
    case 'arrow':
      return openArrow(
        at,
        ARROW_REACH[end.length] * unit,
        ARROW_SPREAD[end.width] * unit,
        strokeWidth
      );
  }
}

/**
 * How far the line stops short of its end under a line end, so a wide line does not show
 * past the end's narrow tip: at the triangle's base less half the line width, at the stealth
 * notch, or at an open arrow's apex. Centred ends cover the line end and keep it.
 */
function endSetback(end: End, strokeWidth: number): number {
  const unit = Math.max(strokeWidth, MIN_END_UNIT_EMU);
  switch (end.type) {
    case 'triangle':
      return Math.max(0, END_SIZE[end.length] * unit - strokeWidth / 2);
    case 'stealth':
      return STEALTH_NOTCH[end.length] * unit;
    case 'arrow': {
      const reach = ARROW_REACH[end.length] * unit;
      const spread = ARROW_SPREAD[end.width] * unit;
      return ((strokeWidth / 2) * Math.hypot(reach, spread)) / spread;
    }
    case 'diamond':
    case 'oval':
      return 0;
  }
}

/**
 * The path with its first point moved `distance` along it, dropping the points it passes.
 * A path no longer than the distance stays whole: it still paints under its line end.
 */
function shortenStart(points: readonly Point[], distance: number): readonly Point[] {
  if (!(distance > 0)) return points;
  let left = distance;
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!;
    const to = points[index]!;
    const segment = Math.hypot(to.x - from.x, to.y - from.y);
    if (segment > left) {
      const share = left / segment;
      return [
        { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share },
        ...points.slice(index),
      ];
    }
    left -= segment;
  }
  return points;
}

/**
 * An open arrow: two arms of thickness `thickness` whose centre lines run `reach` back and
 * `spread` out from an apex. The apex sits behind the line end by the outer miter, so the
 * outer edges meet on the line end; the inner edges meet one miter further back.
 */
function openArrow(
  at: (along: number, across: number) => Point,
  reach: number,
  spread: number,
  thickness: number
): Point[] {
  const arm = Math.hypot(reach, spread);
  const radius = thickness / 2;
  const miter = (radius * arm) / spread;
  // Unit vectors in (along, across): the upper arm's direction away from the apex, and its
  // normal away from the line axis.
  const dAlong = -reach / arm;
  const dAcross = spread / arm;
  const nAlong = spread / arm;
  const nAcross = reach / arm;
  const cap = (sign: 1 | -1, outerFirst: boolean): Point[] => {
    // ECMA-376 Part 1, ST_LineEndType (20.1.10.33). The open arrow has two
    // round arm ends. Trace each semicircle in the direction of its outline.
    const centreAlong = -miter - reach;
    const centreAcross = sign * spread;
    const points: Point[] = [];
    const step = (outerFirst ? 1 : -1) * (Math.PI / CAP_SEGMENTS);
    for (let index = 0; index <= CAP_SEGMENTS; index += 1) {
      const angle = ((outerFirst ? index : CAP_SEGMENTS - index) / CAP_SEGMENTS) * Math.PI;
      points.push({ x: Math.cos(angle), y: Math.sin(angle) });
      if (index) recordArc(points, 1, 1, 1, angle - step, angle);
    }
    return transformPath(points, ({ x, y }) =>
      at(
        centreAlong + radius * (x * nAlong + y * dAlong),
        centreAcross + sign * radius * (x * nAcross + y * dAcross)
      )
    );
  };
  return [at(0, 0), ...cap(1, true), at(-2 * miter, 0), ...cap(-1, false)];
}

/** Line-end outlines and the stroked paths shortened under them. */
export interface LineEndProjection {
  readonly arrows: readonly (readonly Point[])[];
  /** The input paths, each open one stopping short of its line ends. */
  readonly paths: readonly (readonly Point[])[];
}

/**
 * Bounded line ends of the supported types. Unknown visible decorations refuse the shape.
 * Only a stroke-only path stops short. A filled path keeps its own outline.
 */
export function projectLineArrowheads(
  paths: readonly (readonly Point[])[],
  closed: readonly boolean[],
  line: OoxmlElement | null,
  strokeWidth: number,
  strokeOnly: boolean
): LineEndProjection | null {
  const ends: { head?: End; tail?: End } = {};
  const size = (value: string | undefined): Size | null =>
    value === 'sm' || value === 'lg' || value === 'med'
      ? value
      : value === undefined
        ? 'med'
        : null;
  for (const child of line?.children ?? []) {
    if (
      child.kind !== 'generic' ||
      child.namespaceUri !== DRAWINGML_MAIN_NAMESPACE_URI ||
      (child.localName !== 'headEnd' && child.localName !== 'tailEnd')
    )
      continue;
    const type = schemaAttributeValue(child.attributes, 'type') ?? 'none';
    if (type === 'none') continue;
    if (!END_TYPES.has(type)) return null;
    const width = size(schemaAttributeValue(child.attributes, 'w'));
    const length = size(schemaAttributeValue(child.attributes, 'len'));
    if (width === null || length === null) return null;
    ends[child.localName === 'headEnd' ? 'head' : 'tail'] = {
      type: type as EndType,
      width,
      length,
    };
  }
  const arrows: Point[][] = [];
  if (!(strokeWidth > 0) || (!ends.head && !ends.tail)) return { arrows, paths };
  const stroked: (readonly Point[])[] = [];
  for (const [index, points] of paths.entries()) {
    if (closed[index] || points.length < 2) {
      stroked.push(points);
      continue;
    }
    let trimmed = points;
    if (strokeOnly && ends.head)
      trimmed = shortenStart(trimmed, endSetback(ends.head, strokeWidth));
    const tailSetback = strokeOnly && ends.tail ? endSetback(ends.tail, strokeWidth) : 0;
    if (tailSetback > 0) {
      const reversed = [...trimmed].reverse();
      const shortened = shortenStart(reversed, tailSetback);
      if (shortened !== reversed) trimmed = [...shortened].reverse();
    }
    // ECMA-376 Part 1, a:headEnd (20.1.8.38) and a:tailEnd (20.1.8.57),
    // CT_LineEndProperties. Follow the painted tangent at each end. A shortened
    // shaft uses samples. Its original curve no longer ends at the trimmed point.
    const normals: { head?: Point; tail?: Point } = {};
    visitStrokeSegments(points, false, trimmed === points, (_a, _b, entry, exit) => {
      normals.head ??= entry;
      normals.tail = exit;
    });
    for (const side of ['head', 'tail'] as const) {
      const end = ends[side];
      const normal = normals[side];
      if (!end || !normal) continue;
      const point = side === 'head' ? points[0]! : points[points.length - 1]!;
      const sign = side === 'head' ? -1 : 1;
      // The tip starts a separate path. Never copy a shaft's curve onto it.
      const tip = { x: point.x, y: point.y };
      const outline = endOutline(tip, sign * normal.y, -sign * normal.x, end, strokeWidth);
      if (!outline.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)))
        return null;
      arrows.push(outline);
    }
    stroked.push(trimmed);
  }
  return { arrows, paths: stroked };
}
