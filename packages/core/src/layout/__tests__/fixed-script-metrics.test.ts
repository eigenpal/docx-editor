import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { baselineShiftPtOf, DEFAULT_RUN_STYLE } from '../run-style.ts';

test('script offsets use half points and add the explicit position once', () => {
  const shift = (fontSizePt: number, baselineShiftPt = 0) => {
    const style = { ...DEFAULT_RUN_STYLE, fontSizePt, baselineShiftPt };
    return (['superscript', 'subscript'] as const).map((verticalAlign) =>
      baselineShiftPtOf({ ...style, verticalAlign })
    );
  };
  expect(shift(10)).toEqual([3.5, -0.5]);
  expect(shift(11)).toEqual([4, -1]);
  expect(shift(12, 3)).toEqual([7, 2]);
  expect(shift(12, -1)).toEqual([3, -2]);
});

for (const verticalAlign of ['superscript', 'subscript'] as const) {
  test(`fixed ${verticalAlign} shrinks advances and metrics without shrinking authored character spacing`, () => {
    const measurer = createFixedMeasurer(6, 14);
    const style = { ...DEFAULT_RUN_STYLE, fontSizePt: 11, horizontalScalePercent: 150 };
    const base = measurer.measure('XX', style);
    const script = { ...style, verticalAlign, characterSpacingPt: 2 };
    expect(measurer.measure('XX', script)).toBeCloseTo(base * 0.65 + 4, 6);
    expect(measurer.lineMetrics(script).height).toBeCloseTo(
      measurer.lineMetrics(style).height * 0.65,
      6
    );
  });
}
