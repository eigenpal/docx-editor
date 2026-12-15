/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { VectorShapePoint } from '@docx-editor.dev/core/layout';
import { isPdfCoordinate, number as n, type Work } from './context.ts';

type Pair = readonly [number, number];
const pair = ([x, y]: Pair) => `${n(x)} ${n(y)}`;

/**
 * ECMA-376 Part 1, a:path (20.1.9.15, CT_Path2D). Preserve a:moveTo (20.1.9.14,
 * CT_Path2DMoveTo), a:lnTo (20.1.9.13, CT_Path2DLineTo) and a:close (20.1.9.6,
 * CT_Path2DClose). Core supplies cubic controls for a:cubicBezTo (20.1.9.7,
 * CT_Path2DCubicBezierTo), a:quadBezTo (20.1.9.21, CT_Path2DQuadBezierTo)
 * and a:arcTo (20.1.9.4, CT_Path2DArcTo). Charge every sample to the work limit.
 */
export function pathWriter(project: (x: number, y: number) => Pair, work?: Work) {
  return (points: readonly VectorShapePoint[], closed: boolean): string => {
    const commands: string[] = [];
    let next = 0;
    for (const [index, point] of points.entries()) {
      work?.tick();
      if (index < next) continue;
      if (index === 0) commands.push(`${pair(project(point.x, point.y))} m`);
      const curve = point.cubicTo;
      if (
        curve &&
        Number.isInteger(curve.steps) &&
        curve.steps > 0 &&
        index + curve.steps < points.length
      ) {
        const first = project(curve.x1, curve.y1);
        const second = project(curve.x2, curve.y2);
        // Controls can be farther from the origin than every point on the curve.
        // Fall back to the bounded samples only for an unrepresentable span. Keep
        // validating every emitted coordinate, including its endpoint.
        if (first.every(isPdfCoordinate) && second.every(isPdfCoordinate)) {
          next = index + curve.steps;
          const end = points[next]!;
          commands.push(`${pair(first)} ${pair(second)} ${pair(project(end.x, end.y))} c`);
          continue;
        }
      }
      if (index + 1 < points.length) {
        const end = points[index + 1]!;
        commands.push(`${pair(project(end.x, end.y))} l`);
      }
    }
    if (closed && points.length) commands.push('h');
    return commands.join(' ');
  };
}

export function vectorPathWriter(work: Work, unit: number) {
  return pathWriter((x, y) => [x / unit, y / unit], work);
}
