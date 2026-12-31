// The effect extent of an inline drawing on its line (`wp:effectExtent`, CT_EffectExtent,
// ECMA-376 Part 1, 20.4.2.6): the extent adds to the drawing at the top and at the bottom,
// and the bottom side sits on the baseline with it.

import { describe, expect, test } from 'bun:test';
import { inlineDrawingVerticalLayout, type InlineDrawingMeasure } from '../drawing-layout.ts';
import { floatRun, layOutFixture, text } from './turned-float-fixture.ts';

/** A drawing `height` tall with these top and bottom effect extents, in points. */
function measure(height: number, effectT = 0, effectB = 0): InlineDrawingMeasure {
  return {
    distL: 0,
    distR: 0,
    distT: 0,
    distB: 0,
    effectL: 0,
    effectR: 0,
    effectT,
    effectB,
    width: 100,
    height,
    totalWidth: 100,
    lineContribution: effectT + height + effectB,
    turnedInset: 0,
  };
}

/** A 12pt text line: 11pt above the baseline and 3pt below it. */
const [BASELINE, TEXT_HEIGHT] = [11, 14];
const layout = (height: number, effectT = 0, effectB = 0) =>
  inlineDrawingVerticalLayout(BASELINE, TEXT_HEIGHT, measure(height, effectT, effectB));

describe('a drawing taller than the text', () => {
  test('sits on the baseline without an effect extent', () => {
    expect(layout(72)).toEqual({ extentTopY: 0, lineHeight: 72, baseline: 72 });
  });
  test('the top effect extent adds to the line above the drawing', () => {
    expect(layout(72, 6)).toEqual({ extentTopY: 6, lineHeight: 78, baseline: 78 });
  });
  test('the bottom effect extent adds to the line under the drawing', () => {
    expect(layout(72, 0, 6)).toEqual({ extentTopY: 0, lineHeight: 78, baseline: 78 });
  });
  test('both sides add', () => {
    expect(layout(72, 6, 6)).toEqual({ extentTopY: 6, lineHeight: 84, baseline: 84 });
  });
});

describe('a drawing shorter than the text', () => {
  test('keeps the text line', () => {
    expect(layout(5)).toEqual({ extentTopY: 6, lineHeight: 14, baseline: 11 });
  });
  test('a bottom effect extent that fits above the baseline keeps the text line', () => {
    // 5pt of drawing and 6pt of extent are the 11pt above the baseline.
    expect(layout(5, 0, 6)).toEqual({ extentTopY: 0, lineHeight: 14, baseline: 11 });
  });
  test('extents that reach past the text ascent move the baseline down', () => {
    expect(layout(5, 6, 6)).toEqual({ extentTopY: 6, lineHeight: 17, baseline: 17 });
  });
});

describe('a negative bottom effect extent', () => {
  const SIZE = { width: 120, height: 80 };
  const NONE = { l: 0, t: 0, r: 0, b: 0 };
  async function lineOf(kind: 'picture' | 'shape', b: number, mode: number, beside: boolean) {
    const run = floatRun({ kind, rot: 0, size: SIZE, inline: true, effect: { ...NONE, b } });
    const layout = await layOutFixture({
      float: {},
      blocks: `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${beside ? text('A') : ''}${run}</w:p>`,
      mode,
    });
    const block = layout.pages[0]!.fragments[0]!;
    if (block.kind !== 'paragraph') throw new Error('no paragraph');
    return block.lines[0]!;
  }

  for (const kind of ['picture', 'shape'] as const) {
    for (const mode of [12, 15]) {
      for (const beside of [true, false]) {
        test(`takes room off the line of a ${kind} ${beside ? 'beside text' : 'alone'} in mode ${mode}`, async () => {
          const plain = await lineOf(kind, 0, mode, beside);
          const cut = await lineOf(kind, -10, mode, beside);
          const drawing = cut.drawings![0]!;
          expect(plain.baseline - cut.baseline).toBeCloseTo(10, 3);
          // The drawing keeps its size and hangs 10 pt below the baseline.
          expect(drawing.height).toBeCloseTo(SIZE.height, 3);
          const below = drawing.y + drawing.height - (cut.box.y + cut.baseline);
          expect(below).toBeCloseTo(10, 3);
          // The line loses that room and does not grow back to hold the overhang.
          expect(cut.box.height).toBeLessThan(plain.box.height - 5);
        });
      }
    }
  }
});

describe('a negative top effect extent on the first line of a page', () => {
  const SIZE = { width: 120, height: 80 };
  /** How much of the drawing the page body cuts off at the top, in points. */
  async function cutAtTop(kind: 'picture' | 'shape', mode: number) {
    const effect = { l: 0, t: -20, r: 0, b: 0 };
    const layout = await layOutFixture({
      float: {},
      blocks: `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${floatRun({ kind, rot: 0, size: SIZE, inline: true, effect })}</w:p>`,
      mode,
    });
    const block = layout.pages[0]!.fragments[0]!;
    if (block.kind !== 'paragraph') throw new Error('no paragraph');
    const drawing = block.lines[0]!.drawings![0]!;
    expect(drawing.y).toBeCloseTo(-20, 3);
    return drawing.geometry.regionCuts?.top ?? 0;
  }

  for (const mode of [12, 15]) {
    test(`the page body cuts a picture that rises above it in mode ${mode}`, async () => {
      expect(await cutAtTop('picture', mode)).toBeCloseTo(20, 3);
    });
    test(`the page body does not cut a shape that rises above it in mode ${mode}`, async () => {
      expect(await cutAtTop('shape', mode)).toBe(0);
    });
  }
});
