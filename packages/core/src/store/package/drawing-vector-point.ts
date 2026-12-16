/** A sampled point and optional curve in the coordinate space of their path. @public */
export interface VectorShapePoint {
  /** Horizontal coordinate. */
  readonly x: number;
  /** Vertical coordinate. */
  readonly y: number;
  /**
   * Draw a cubic to the point `steps` indices ahead using these two controls.
   * The intervening samples remain available for polygon operations.
   */
  readonly cubicTo?: Readonly<{
    steps: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }>;
}

/**
 * Keep the curve alongside its bounded samples. ECMA-376 Part 1, a:cubicBezTo
 * (20.1.9.7, CT_Path2DCubicBezierTo) has two controls and an endpoint. All a:pt
 * coordinates (20.1.9.20, CT_AdjPoint2D) use a:path space (20.1.9.15, CT_Path2D).
 */
export function recordCubic(
  points: VectorShapePoint[],
  steps: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): void {
  if (!Number.isInteger(steps) || steps < 1 || steps >= points.length) return;
  if (![x1, y1, x2, y2].every(Number.isFinite)) return;
  const start = points.length - 1 - steps;
  points[start] = { ...points[start]!, cubicTo: Object.freeze({ steps, x1, y1, x2, y2 }) };
}

/**
 * Apply the same affine map to the samples and both controls. ECMA-376 Part 1,
 * a:xfrm for shapes (20.1.7.6, CT_Transform2D) and groups (20.1.7.5, CT_GroupTransform2D).
 */
export function transformPath(
  points: readonly VectorShapePoint[],
  place: (point: VectorShapePoint) => VectorShapePoint
): VectorShapePoint[] {
  return points.map((point) => {
    const placed = place(point);
    const curve = point.cubicTo;
    if (!curve) return placed;
    const a = place({ x: curve.x1, y: curve.y1 });
    const b = place({ x: curve.x2, y: curve.y2 });
    if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) return placed;
    return {
      ...placed,
      cubicTo: Object.freeze({ steps: curve.steps, x1: a.x, y1: a.y, x2: b.x, y2: b.y }),
    };
  });
}

/** Endpoint derivatives give the two controls of one elliptical arc segment. */
export function recordArc(
  points: VectorShapePoint[],
  steps: number,
  rx: number,
  ry: number,
  from: number,
  to: number
): void {
  const start = points[points.length - 1 - steps]!;
  const end = points[points.length - 1]!;
  const k = (4 / 3) * Math.tan((to - from) / 4);
  recordCubic(
    points,
    steps,
    start.x - k * rx * Math.sin(from),
    start.y + k * ry * Math.cos(from),
    end.x + k * rx * Math.sin(to),
    end.y - k * ry * Math.cos(to)
  );
}

/** Include both the layout samples and the vector curve between them when measuring a path. */
export function visitPathBounds(
  path: readonly VectorShapePoint[],
  sample: (x: number, y: number) => void,
  peak = sample
): void {
  for (let index = 0; index < path.length; index += 1) {
    const point = path[index]!;
    sample(point.x, point.y);
    const curve = point.cubicTo;
    const end = curve && path[index + curve.steps];
    if (curve && end) cubicExtrema(point, curve, end, peak);
  }
}

/**
 * An extremum of a:cubicBezTo (ECMA-376 Part 1, 20.1.9.7, CT_Path2DCubicBezierTo)
 * can fall between layout samples. Visit the curve at the roots of each coordinate's
 * derivative so the paint clip includes the peak without growing to the controls.
 */
function cubicExtrema(
  start: VectorShapePoint,
  curve: NonNullable<VectorShapePoint['cubicTo']>,
  end: VectorShapePoint,
  visit: (x: number, y: number) => void
): void {
  const at = (t: number) => {
    if (!(t > 0 && t < 1)) return;
    const u = 1 - t;
    visit(
      u ** 3 * start.x + 3 * u * u * t * curve.x1 + 3 * u * t * t * curve.x2 + t ** 3 * end.x,
      u ** 3 * start.y + 3 * u * u * t * curve.y1 + 3 * u * t * t * curve.y2 + t ** 3 * end.y
    );
  };
  const roots = (p0: number, p1: number, p2: number, p3: number) => {
    // The derivative divided by three is a*t² + 2*b*t + c.
    const c = p1 - p0;
    const b = p2 - p1 - c;
    const a = p3 - p2 - c - 2 * b;
    if (a === 0) {
      if (b !== 0) at(-c / (2 * b));
      return;
    }
    const discriminant = b * b - a * c;
    if (discriminant <= 0) return;
    // Use the product of the roots for the one prone to cancellation.
    const q = -b - (b < 0 ? -1 : 1) * Math.sqrt(discriminant);
    at(q / a);
    at(c / q);
  };
  roots(start.x, curve.x1, curve.x2, end.x);
  roots(start.y, curve.y1, curve.y2, end.y);
}

function normal(a: VectorShapePoint, b: VectorShapePoint): VectorShapePoint | undefined {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length === 0) return undefined;
  return { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
}

/**
 * Visit each nonzero segment with the left unit normals at its start and end.
 * The sampled stroke and the vector stroke can have different ends and joins.
 * ECMA-376 Part 1, a:cubicBezTo (20.1.9.7, CT_Path2DCubicBezierTo).
 */
export function visitStrokeSegments(
  points: readonly VectorShapePoint[],
  loop: boolean,
  useCurves: boolean,
  visit: (
    start: VectorShapePoint,
    end: VectorShapePoint,
    entry: VectorShapePoint,
    exit: VectorShapePoint,
    curved: boolean
  ) => void
): void {
  const count = loop ? points.length : points.length - 1;
  for (let at = 0; at < count;) {
    const a = points[at]!;
    const curve = useCurves ? a.cubicTo : undefined;
    const end = curve && points[at + curve.steps];
    if (curve && end && Number.isInteger(curve.steps) && curve.steps > 0) {
      at += curve.steps;
      const p = { x: curve.x1, y: curve.y1 };
      const q = { x: curve.x2, y: curve.y2 };
      // Coincident controls require the next nonzero derivative.
      const entry = normal(a, p) ?? normal(a, q) ?? normal(a, end);
      const exit = normal(q, end) ?? normal(p, end) ?? normal(a, end);
      if (entry && exit) visit(a, end, entry, exit, true);
    } else {
      at += 1;
      const b = points[at % points.length]!;
      const n = normal(a, b);
      if (n) visit(a, b, n, n, false);
    }
  }
}
