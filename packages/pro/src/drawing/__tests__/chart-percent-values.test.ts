/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Chart gap, overlap, and hole sizes read as plain integers and as the percentage literals that
// Strict documents write (`ST_GapAmount`, `ST_Overlap`, `ST_HoleSize`; ECMA-376 Part 1,
// 21.2.3.16, 21.2.3.31, 21.2.3.18).

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../../../core/src/store/package/ooxml-tree.ts';
import {
  CATEGORY_VALUE_AXES,
  chartSpace,
  series,
} from '../../../../core/src/store/__tests__/chart-fixture.ts';
import { readChartModel } from '../chart-model.ts';

function model(plot: string) {
  const read = readOoxmlPart(chartSpace(plot), {
    name: '/word/charts/chart1.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return readChartModel(read.part.root)!;
}

const bar = (gap: string, overlap: string) =>
  '<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>' +
  series(0, 'A', ['x', 'y'], [1, 2]) +
  `<c:gapWidth val="${gap}"/><c:overlap val="${overlap}"/>` +
  '<c:axId val="1"/><c:axId val="2"/></c:barChart>' +
  CATEGORY_VALUE_AXES;

describe('chart percentages', () => {
  test.each([
    ['80', '-20', 80, -20],
    ['80%', '-20%', 80, -20],
    ['500%', '100%', 500, 100],
  ])('gapWidth %p and overlap %p', (gap, overlap, gapWidth, expectedOverlap) => {
    const plot = model(bar(gap, overlap)).plots[0]!;
    expect(plot.gapWidth).toBe(gapWidth);
    expect(plot.overlap).toBe(expectedOverlap);
  });

  test('an out-of-range or malformed percentage falls back to the default', () => {
    const plot = model(bar('501%', '1e2%')).plots[0]!;
    expect(plot.gapWidth).toBe(150);
    expect(plot.overlap).toBe(0);
  });

  test('a doughnut hole size reads as a percentage', () => {
    const plot = model(
      '<c:doughnutChart><c:varyColors val="1"/>' +
        series(0, 'A', ['x', 'y'], [1, 2]) +
        '<c:firstSliceAng val="0"/><c:holeSize val="60%"/></c:doughnutChart>'
    ).plots[0]!;
    expect(plot.holeSize).toBe(60);
  });
});
