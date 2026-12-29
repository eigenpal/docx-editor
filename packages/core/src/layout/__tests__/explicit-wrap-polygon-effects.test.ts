// An authored `wp:wrapPolygon` (CT_WrapPath, ECMA-376 Part 1, 20.4.2.16) is the whole contour of
// a tight or through wrap (20.4.2.19, 20.4.2.18). `wp:effectExtent` (CT_EffectExtent, 20.4.2.6)
// sizes the wrap only for wrap types without a polygon, so square wrap (20.4.2.17) and a tight
// wrap with no usable polygon keep it. Label paragraphs of exactly 12 pt start at y 0, 12, 24, and so on.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openDocumentForExport } from '../../export/export-session.ts';
import { computeDrawingGeometry } from '../drawing-geometry.ts';
import { wrapExclusionFromProjection } from '../drawing-wrap.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { linesOf } from '../semantic-records.ts';
import {
  EMU,
  floatRun,
  layOutTurnedFloat,
  lineRight,
  linesAcross,
  offset,
  polygon,
  turnedFloatDocx,
  type FloatOptions,
} from './turned-float-fixture.ts';

const EFFECT = { l: 1.5, t: 1.5, r: 1.25, b: 2.15 };
const DIST = { l: 9, t: 0, r: 9, b: 0 };
/** A polygon that starts just outside the extent and ends at `right`, 21917 units down. */
const contour = (right: number) =>
  polygon([
    [-716, -731],
    [-716, 21_917],
    [right, 21_917],
    [right, 10_800],
    [right, -731],
    [-716, -731],
  ]);
const wrapped = (element: 'wrapTight' | 'wrapThrough', path: string) =>
  `<wp:${element} wrapText="bothSides">${path}</wp:${element}>`;
const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
const TIGHT = wrapped('wrapTight', contour(21_481));
/** The right edge of the contour that ends at `right`, with the 9 pt distance. */
const beside = (right: number) => 10 + (45.25 * right) / 21_600 + 9;

/** The left edge of each label, with a 45.25 pt by 36 pt object in the first paragraph. */
async function labelLefts(
  float: FloatOptions & { readonly y?: number },
  mode = 15
): Promise<readonly number[]> {
  const options: FloatOptions = {
    kind: 'picture',
    rot: 0,
    size: { width: 45.25, height: 36 },
    horizontal: offset('H', 'column', 10),
    vertical: offset('V', 'paragraph', float.y ?? 10.6),
    dist: DIST,
    effect: EFFECT,
    ...float,
  };
  const entries = unzipSync(turnedFloatDocx({ mode, float: options }));
  const labels = Array.from(
    { length: 8 },
    (_, index) =>
      '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
      `${index === 0 ? floatRun(options) : ''}<w:r><w:t>S${index}</w:t></w:r></w:p>`
  ).join('');
  const xml = strFromU8(entries['word/document.xml']!);
  entries['word/document.xml'] = strToU8(
    xml.replace(/<w:body>.*(?=<w:sectPr>)/s, () => `<w:body>${labels}`)
  );
  const opened = openDocumentForExport(zipSync(entries), {
    measurer: createFixedMeasurer(6, 12),
  });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const lines = linesOf(await opened.session.layout());
    expect(lines.map((line) => line.spans.map((span) => span.text).join(''))).toEqual(
      Array.from({ length: 8 }, (_, index) => `S${index}`)
    );
    lines.forEach((line, index) => expect(line.box.y).toBeCloseTo(12 * index, 6));
    return lines.map((line) => line.spans[0]!.box.x);
  } finally {
    opened.session.dispose();
  }
}

/** The first `count` labels start at `left`, and the rest at the margin. */
function expectBeside(lefts: readonly number[], count: number, left: number) {
  lefts.forEach((at, index) => expect(at).toBeCloseTo(index < count ? left : 0, 3));
}

describe('an authored polygon wraps text without the effect extent', () => {
  for (const mode of [14, 15])
    for (const element of ['wrapTight', 'wrapThrough'] as const)
      for (const kind of ['picture', 'shape'] as const)
        test(`${element} around a ${kind} in mode ${mode}`, async () => {
          const wrap = wrapped(element, contour(21_481));
          expectBeside(await labelLefts({ kind, wrap }, mode), 4, beside(21_481));
        });

  test('larger effects change nothing', async () => {
    for (const effect of [
      { ...EFFECT, r: 7 },
      { ...EFFECT, b: 4 },
    ])
      expectBeside(await labelLefts({ wrap: TIGHT, effect }), 4, beside(21_481));
  });

  test('a top effect does not reach the line above the polygon', async () => {
    // The polygon starts at y 12.78, below the first label.
    const lefts = await labelLefts({ wrap: TIGHT, y: 14, effect: { ...EFFECT, t: 6 } });
    expect(lefts[0]).toBe(0);
    expect(lefts[1]).toBeCloseTo(beside(21_481), 3);
  });

  test('the bottom wrap distance still adds to the polygon', async () => {
    const lefts = await labelLefts({ wrap: TIGHT, dist: { ...DIST, b: 5 } });
    expectBeside(lefts, 5, beside(21_481));
  });

  test('a polygon wider than the object keeps text off all of it', async () => {
    for (const kind of ['picture', 'shape'] as const)
      expectBeside(
        await labelLefts({ kind, wrap: wrapped('wrapTight', contour(23_600)) }),
        4,
        beside(23_600)
      );
  });

  test('a turned polygon does not grow by the effect extent', async () => {
    const wrap = wrapped(
      'wrapTight',
      polygon([
        [0, 0],
        [0, 21_600],
        [21_600, 21_600],
        [21_600, 0],
      ])
    );
    const rights = async (effect: FloatOptions['effect']) => {
      const { lines } = await layOutTurnedFloat({ mode: 15, float: { wrap, effect } });
      return linesAcross(lines, 0, 108).map(lineRight);
    };
    const plain = await rights({ l: 0, t: 0, r: 0, b: 0 });
    expect(plain.length).toBeGreaterThan(0);
    expect(await rights({ l: 20, t: 0, r: 0, b: 0 })).toEqual(plain);
  });
});

describe('wraps without a usable polygon keep the effect extent', () => {
  test('square wrap', async () => {
    expectBeside(await labelLefts({ wrap: SQUARE }), 5, 10 + 45.25 + 1.25 + 9);
  });

  /** The exclusion of a 45.25 pt by 36 pt tight wrap around an ellipse. */
  function tightInput(
    polygonEmu: readonly Readonly<{ x: number; y: number }>[],
    outlineCutsPolygon?: boolean
  ) {
    const contentBounds = { x: 10, y: 10.6, width: 45.25, height: 36 };
    const geometry = computeDrawingGeometry({
      extentWidth: contentBounds.width,
      extentHeight: contentBounds.height,
      effectExtentEmu: { left: 0, top: 0, right: 1.25 * EMU, bottom: 2.15 * EMU },
      transform: { rotationDegrees: 0, flipHorizontal: false, flipVertical: false },
      crop: { left: 0, top: 0, right: 0, bottom: 0 },
      presetGeometry: 'ellipse',
      anchorX: contentBounds.x,
      anchorY: contentBounds.y,
    });
    const input = wrapExclusionFromProjection({
      mode: 'tight',
      contentBounds,
      geometry,
      wrapDistancesEmu: { top: 0, right: 0, bottom: 0, left: 0 },
      polygonEmu,
      outlineCutsPolygon,
      crop: { left: 0, top: 0, right: 0, bottom: 0 },
      transform: { rotationDegrees: 0, flipHorizontal: false, flipVertical: false },
      extentWidthPt: contentBounds.width,
      extentHeightPt: contentBounds.height,
      textSide: 'bothSides',
      contentLeft: 0,
      contentRight: 500,
    });
    return { input, geometry };
  }

  test('a tight wrap with no usable polygon uses the object box', () => {
    const { input, geometry } = tightInput([]);
    expect(geometry.effectInsets.right).toBeCloseTo(1.25, 6);
    expect(input.effectInsets).toEqual(geometry.effectInsets);
    expect(input.polygon!.map((point) => [point.x, point.y])).toEqual([
      [10, 10.6],
      [55.25, 10.6],
      [55.25, 46.6],
      [10, 46.6],
    ]);
    expect(geometry.clipPolygon).not.toBeNull();
    expect(input.clipPolygon).toBe(geometry.clipPolygon);
  });

  test('only a legacy contour stops at the extent', () => {
    const wide = [
      { x: 0, y: 0 },
      { x: 0, y: 21_600 },
      { x: 23_600, y: 21_600 },
      { x: 23_600, y: 0 },
    ];
    const right = (cut: boolean) =>
      Math.max(...tightInput(wide, cut).input.polygon!.map((point) => point.x));
    expect(tightInput(wide).input.clipPolygon).toBeNull();
    expect(tightInput(wide, true).input.clipPolygon).not.toBeNull();
    expect(right(false)).toBeCloseTo(10 + (45.25 * 23_600) / 21_600, 6);
    expect(right(true)).toBeCloseTo(10 + 45.25, 6);
  });
});

test('a polygon with extreme coordinates still lays every label out', async () => {
  const far = 27_273_042_316_900;
  const wrap = wrapped(
    'wrapTight',
    polygon([
      [-far, -far],
      [-far, far],
      [far, far],
      [far, -far],
    ])
  );
  const { lines, layout } = await layOutTurnedFloat({
    mode: 15,
    float: { kind: 'picture', rot: 0, wrap },
  });
  expect(lines.length).toBeGreaterThan(0);
  expect(layout.pages.length).toBeLessThan(10);
});
