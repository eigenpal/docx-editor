/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createFontSource } from '@docx-editor.dev/core/editor';
import { exportPdf } from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';
import { paintedGlyphScale } from '../src/glyph-batch.ts';
import { glyphPositions, glyphScales } from './glyph-positions.ts';

const FAMILY = 'DejaVu Sans';
const bytes = new Uint8Array(
  readFileSync(
    new URL('../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  )
);
const source = createFontSource(bytes, { family: FAMILY, weight: 400, style: 'normal' });
if ('failure' in source) throw new Error(JSON.stringify(source.failure));

/**
 * The x a viewer computes for glyph i is the sum of the advances before it. Summing advances
 * already rounded to the fixed-point grid biases every instance of a character the same way,
 * and the error grows with the glyph count rather than cancelling. This pins the result of
 * summing before rounding: the pen step the positions describe is NOT a whole number of
 * fixed-point units.
 */
test('a long run steps by the unrounded advance, not a quantised one', async () => {
  const count = 60;
  const result = await exportPdf(
    docx(paragraph('o'.repeat(count), '<w:rPr><w:sz w:val="22"/></w:rPr>')),
    {
      useSystemFonts: false,
      fonts: { sources: [source.source], defaultFont: { family: FAMILY, sizeHalfPoints: 22 } },
    }
  );
  expect(
    result.diagnostics.filter(
      (entry) => entry.code !== 'incomplete-font' || entry.severity !== 'information'
    )
  ).toEqual([]);
  const xs = await glyphPositions(result.bytes);
  expect(xs).toHaveLength(count);

  const step = (xs[count - 1]! - xs[0]!) / (count - 1);
  // The positions are one arithmetic progression: nothing else is going on in this run.
  for (const [index, x] of xs.entries()) expect(x).toBeCloseTo(xs[0]! + index * step, 4);
  // DejaVu's 'o' advances 1253 units of a 2048 em, which at 11pt is 6.72998046875pt, just
  // under the 6.730 the fixed-point grid rounds it to. Stepping by the rounded value instead
  // would put the last of these 60 glyphs 0.00115pt further right.
  expect(step).toBeCloseTo((1253 * 11) / 2048, 7);
  expect(Math.abs(step * 1000 - Math.round(step * 1000))).toBeGreaterThan(1e-3);
});

test('scaled glyphs use whole device widths while their positions keep the requested percentage', async () => {
  // At 11pt the face has 46 device units per em and an average width of 23 units.
  for (const [percent, width] of [
    [99, 22],
    [105, 24],
    [100, 23],
  ] as const) {
    const properties = `<w:rPr><w:spacing w:val="2"/><w:w w:val="${percent}"/><w:sz w:val="22"/></w:rPr>`;
    const { bytes } = await exportPdf(
      docx(paragraph('o', properties) + paragraph('oooo', properties)),
      {
        useSystemFonts: false,
        fonts: { sources: [source.source], defaultFont: { family: FAMILY, sizeHalfPoints: 22 } },
      }
    );
    const scales = await glyphScales(bytes);
    expect(scales.length).toBeGreaterThanOrEqual(2);
    for (const scale of scales) expect(scale).toBeCloseTo(width / 23, 5);
    const xs = await glyphPositions(bytes);
    expect(xs).toHaveLength(5);
    const step = ((1253 * 11) / 2048) * (percent / 100) + 0.1;
    expect(xs.at(-1)! - xs[1]!).toBeCloseTo(3 * step, 4);
  }
});

test('missing or very small font metrics cannot make compressed glyphs disappear', () => {
  expect(paintedGlyphScale({ unitsPerEm: 2048 }, 11, 95)).toBe(0.95);
  for (const xAvgCharWidth of [0, -4, 1, 1038, NaN, Infinity])
    expect(paintedGlyphScale({ unitsPerEm: 2048, 'OS/2': { xAvgCharWidth } }, 11, 1)).toBe(0.01);
});
