// How a quarter-turned floating object (`a:xfrm/@rot`, CT_Transform2D, ECMA-376 Part 1,
// 20.1.7.6) wraps text in compatibility mode 15 (`w:compatSetting`, CT_CompatSetting,
// 17.15.3.4): by its turned box for every kind of object, with its wrapping polygon
// (`wp:wrapPolygon`, CT_WrapPath, 20.4.2.16) turned with it, in the body, a header, and a table
// cell. The extent (`wp:extent`, CT_PositiveSize2D, 20.4.2.7) is 108 pt by 360 pt, so the
// turned box is 360 pt wide and 108 pt tall. Coordinates are in the 500 pt content box.

import { describe, expect, test } from 'bun:test';
import {
  align,
  layOutTurnedFloat,
  lineLeft,
  lineRight,
  linesAcross,
  offset,
  polygon,
  type FloatKind,
  type FloatOptions,
} from './turned-float-fixture.ts';

const RECT = polygon([
  [0, 0],
  [0, 21_600],
  [21_600, 21_600],
  [21_600, 0],
  [0, 0],
]);
/** The lower-left half of the extent, with its right angle at the bottom-left corner. */
const TRIANGLE = polygon([
  [0, 0],
  [0, 21_600],
  [21_600, 21_600],
]);
const tight = (path: string) => `<wp:wrapTight wrapText="bothSides">${path}</wp:wrapTight>`;
const through = (path: string) => `<wp:wrapThrough wrapText="bothSides">${path}</wp:wrapThrough>`;

/** The turned box of a record: its extent with the width and height swapped about the centre. */
function turnedBox(drawing: { x: number; y: number; width: number; height: number }) {
  const centreX = drawing.x + drawing.width / 2;
  const centreY = drawing.y + drawing.height / 2;
  return {
    left: centreX - drawing.height / 2,
    right: centreX + drawing.height / 2,
    top: centreY - drawing.width / 2,
    bottom: centreY + drawing.width / 2,
  };
}

/** Text beside a turned box at the right margin fits the 140 pt left of it; below it is full. */
async function expectTurnedWrap(float: FloatOptions, mode = 15) {
  const { drawing, lines } = await layOutTurnedFloat({ mode, float });
  const box = turnedBox(drawing);
  expect(box.right).toBeCloseTo(500, 5);
  expect(box.top).toBeCloseTo(0, 5);
  const beside = linesAcross(lines, 0, 108);
  expect(beside.length).toBeGreaterThan(0);
  for (const line of beside) expect(lineRight(line)).toBeLessThanOrEqual(140 + 1e-6);
  expect(Math.max(...linesAcross(lines, 110, 360).map(lineRight))).toBeGreaterThan(400);
}

describe('every kind of quarter-turned floating object lays out by its turned box', () => {
  const kinds: readonly FloatKind[] = ['textbox', 'shape', 'picture', 'group', 'picture-group'];
  for (const kind of kinds) {
    test(kind, async () => {
      await expectTurnedWrap({ kind });
    });
  }

  test('a turned picture paints in the box its turned extent covers', async () => {
    const { drawing } = await layOutTurnedFloat({ mode: 15, float: { kind: 'picture' } });
    const box = turnedBox(drawing);
    expect(drawing.geometry.contentBounds.x).toBeCloseTo(box.left, 5);
    expect(drawing.geometry.contentBounds.width).toBeCloseTo(360, 5);
    expect(drawing.geometry.contentBounds.height).toBeCloseTo(108, 5);
  });

  test('a turned picture keeps its extent in mode 12', async () => {
    const { drawing, lines } = await layOutTurnedFloat({ mode: 12, float: { kind: 'picture' } });
    expect(drawing.x + drawing.width).toBeCloseTo(500, 5);
    for (const line of linesAcross(lines, 0, 360)) expect(lineRight(line)).toBeLessThanOrEqual(392);
  });

  test('a flip with the turn keeps the turned box', async () => {
    await expectTurnedWrap({ flipH: true });
    await expectTurnedWrap({ flipV: true });
  });
});

describe('the turn that decides the layout', () => {
  const cases: readonly [number, boolean][] = [
    [45, true],
    [135, false],
    [225, true],
    [315, false],
  ];
  for (const [degrees, turned] of cases) {
    test(`${degrees} degrees ${turned ? 'lays out by the turned box' : 'keeps the extent'}`, async () => {
      const { drawing } = await layOutTurnedFloat({
        mode: 15,
        float: { rot: degrees * 60_000 },
      });
      const right = turned ? turnedBox(drawing).right : drawing.x + drawing.width;
      expect(right).toBeCloseTo(500, 5);
    });
  }
});

describe('wrap types and distances around a turned box', () => {
  test('wrap distances apply to the turned box as written', async () => {
    const { lines } = await layOutTurnedFloat({
      mode: 15,
      float: { dist: { t: 5, b: 5, l: 10, r: 10 } },
    });
    for (const line of linesAcross(lines, 0, 113)) expect(lineRight(line)).toBeLessThanOrEqual(130);
    const below = lines.filter((line) => lineRight(line) > 400 && line.box.y > 50);
    expect(below[0]!.box.y).toBeGreaterThanOrEqual(113 - 1e-6);
  });

  test('top-and-bottom wrap clears the turned box height only', async () => {
    const { lines } = await layOutTurnedFloat({
      mode: 15,
      float: { wrap: '<wp:wrapTopAndBottom/>' },
    });
    expect(linesAcross(lines, 0, 108)).toHaveLength(0);
    expect(lines[0]!.box.y).toBeGreaterThanOrEqual(108 - 1e-6);
    expect(lines[0]!.box.y).toBeLessThan(130);
  });

  for (const story of ['body', 'cell'] as const) {
    test(`top-and-bottom wrap aligned to its paragraph clears the turned box in the ${story}`, async () => {
      // `wp:align` (20.4.2.2) aligns the turned box, so its band starts at the box top.
      const { drawing, lines: all } = await layOutTurnedFloat({
        mode: 15,
        story,
        float: { wrap: '<wp:wrapTopAndBottom/>', vertical: align('V', 'paragraph', 'top') },
      });
      // The first page's lines: they run down the page until the text moves to the next one.
      const next = all.findIndex((line, index) => index > 0 && line.box.y < all[index - 1]!.box.y);
      const lines = next < 0 ? all : all.slice(0, next);
      const box = turnedBox(drawing);
      expect(linesAcross(lines, box.top, box.bottom)).toHaveLength(0);
      const below = lines.filter((line) => line.box.y >= box.top);
      expect(below[0]!.box.y).toBeGreaterThanOrEqual(box.bottom - 1e-6);
      expect(below[0]!.box.y).toBeLessThan(box.bottom + 22);
      if (story === 'body') expect(box.top).toBeCloseTo(0, 5);
    });
  }

  test('an offset float wraps text around its turned box about the extent centre', async () => {
    const { drawing, lines } = await layOutTurnedFloat({
      mode: 15,
      float: { horizontal: offset('H', 'margin', 300), vertical: offset('V', 'margin', 20) },
    });
    expect(drawing.x).toBeCloseTo(300, 5);
    expect(drawing.y).toBeCloseTo(20, 5);
    // The turned box spans 174 to 534 across and 146 to 254 down.
    for (const line of linesAcross(lines, 146, 254))
      expect(lineRight(line)).toBeLessThanOrEqual(174);
    expect(Math.max(...linesAcross(lines, 0, 140).map(lineRight))).toBeGreaterThan(400);
  });

  test('an effect extent that takes the turned box height away keeps no text off it', async () => {
    const { lines } = await layOutTurnedFloat({
      mode: 15,
      float: { effect: { l: 126, r: 126, t: -126, b: -126 } },
    });
    for (const line of linesAcross(lines, 0, 108)) expect(lineRight(line)).toBeGreaterThan(400);
  });
});

describe('a wrapping polygon turns with the object', () => {
  test('tight wrap around a full polygon keeps text off the turned box', async () => {
    await expectTurnedWrap({ wrap: tight(RECT) });
  });

  test('a triangle turns a quarter turn about the extent centre', async () => {
    const { lines } = await layOutTurnedFloat({ mode: 15, float: { wrap: through(TRIANGLE) } });
    // Turned, the triangle keeps the top-left half of the turned box, from (140, 0) to
    // (500, 0) and (140, 108): text right of the box's left edge starts right of its slope,
    // further left on each lower line.
    const starts = linesAcross(lines, 0, 108).map((line) =>
      Math.min(...line.spans.filter((span) => span.box.x > 141).map((span) => span.box.x))
    );
    const slope = (y: number) => 500 - (360 * y) / 108;
    linesAcross(lines, 0, 108).forEach((line, index) => {
      if (Number.isFinite(starts[index]!))
        expect(starts[index]!).toBeGreaterThan(slope(line.box.y + line.box.height) - 1e-6);
    });
    const opened = starts.filter(Number.isFinite);
    expect(opened.length).toBeGreaterThan(3);
    expect(opened.at(-1)!).toBeLessThan(opened[0]!);
  });

  test('a flip turns the triangle the other way', async () => {
    const { lines } = await layOutTurnedFloat({
      mode: 15,
      float: { wrap: through(TRIANGLE), flipV: true },
    });
    // Flipped, then turned, the triangle keeps the top-right half: the lower lines run from the
    // left margin to its slope and stop short of the right margin.
    const low = linesAcross(lines, 70, 100);
    expect(low.length).toBeGreaterThan(0);
    for (const line of low) {
      expect(lineRight(line)).toBeGreaterThan(200);
      expect(lineRight(line)).toBeLessThan(450);
    }
  });

  test('in mode 12 the polygon turns while square wrap keeps the extent', async () => {
    const { drawing, lines } = await layOutTurnedFloat({ mode: 12, float: { wrap: tight(RECT) } });
    expect(drawing.x + drawing.width).toBeCloseTo(500, 5);
    // The turned polygon spans 266 to 626 across and 126 to 234 down.
    for (const line of linesAcross(lines, 126, 234))
      expect(lineRight(line)).toBeLessThanOrEqual(266);
    expect(Math.max(...linesAcross(lines, 0, 120).map(lineRight))).toBeGreaterThan(400);
  });
});

describe('a turned float outside the body flow', () => {
  test('a header float keeps body text off its turned box', async () => {
    const { lines } = await layOutTurnedFloat({ mode: 15, story: 'header', float: {} });
    const beside = linesAcross(lines, 0, 100);
    expect(beside.length).toBeGreaterThan(0);
    for (const line of beside) expect(lineRight(line)).toBeLessThanOrEqual(140);
    // Below the turned box the body runs full width, not beside the 360 pt tall extent.
    expect(Math.min(...linesAcross(lines, 130, 300).map(lineRight))).toBeGreaterThan(400);
  });

  test('a cell grows by the turned height', async () => {
    const vertical = offset('V', 'paragraph', 20);
    const fits = await layOutTurnedFloat({
      mode: 15,
      story: 'cell',
      float: { horizontal: align('H', 'column', 'right'), vertical },
    });
    const box = turnedBox(fits.drawing);
    expect(box.bottom).toBeCloseTo(20 + 180 + 54, 5);
    // The body paragraph after the table starts below the turned box, above the extent bottom.
    // Cell text starts at the cell margin, body text at the content edge.
    const body = fits.lines.find((line) => lineLeft(line) === 0)!;
    expect(body.box.y).toBeGreaterThanOrEqual(box.bottom - 1e-6);
    expect(body.box.y).toBeLessThan(20 + 360);
  });
});
