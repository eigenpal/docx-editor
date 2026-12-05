// A bold or italic run (`w:b`, `w:bCs`, `w:i`, `w:iCs`, ECMA-376 Part 1 §17.3.2.1, §17.3.2.2,
// §17.3.2.16, §17.3.2.17) draws the glyphs its own face lacks in the fallback family's face of
// that weight and style, and synthesized bold does not widen the glyphs such a face draws.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  initializeHarfBuzz,
  harfBuzzFontValidator,
  sha256FontBytes,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
} from '../index.ts';
import { createShapingEnvironment, type ShapeInput, type TextShaper } from '../shaped-run.ts';
import type { FontRequest, ResolvedFont } from '../font-resource.ts';
import type { LayoutShapingOptions } from '../shaped-measurer.ts';
import { withGlyphFallbacks } from '../glyph-fallback-shaper.ts';
import { syntheticBoldGlyphCount, syntheticBoldGlyphStarts } from '../synthetic-bold.ts';

await initializeHarfBuzz();
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/fonts/${name}`, import.meta.url)));
const regularBytes = fixture('DejaVuSans.ttf');
const boldBytes = fixture('DejaVuSans-Bold.ttf');
const face = (family: string, weight: number, bytes: Uint8Array) => ({
  request: { family, weight, style: 'normal' as const },
  id: `${family}-${weight}`,
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
});
// "A" has only a regular face; the fallback family "B" has a regular and a bold face.
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [
    face('A', 400, regularBytes),
    face('B', 400, regularBytes),
    face('B', 700, boldBytes),
  ],
  // The host answers bold and italic "A" with its regular face; "B" has no italic face.
  substitutions: [
    {
      from: { family: 'A', weight: 700, style: 'normal' },
      to: { family: 'A', weight: 400, style: 'normal' },
    },
    {
      from: { family: 'A', weight: 400, style: 'italic' },
      to: { family: 'A', weight: 400, style: 'normal' },
    },
  ],
  validateFont: harfBuzzFontValidator,
});
const resolve = (request: FontRequest): ResolvedFont => {
  const font = fonts.resolve(request);
  if (font instanceof FontResolutionError) throw font;
  return font;
};
// Each face draws only the letter that names its family.
const actual = createHarfBuzzTextShaper();
const coverage: TextShaper = {
  shape(input) {
    const result = actual.shape(input);
    const family = input.environment.font.request.family;
    return {
      ...result,
      glyphs: result.glyphs.map((glyph) => ({
        ...glyph,
        id:
          input.text[glyph.cluster] === family || input.text[glyph.cluster] === ' ' ? glyph.id : 0,
      })),
    };
  },
};
const shaper = withGlyphFallbacks({ fonts, shaper: coverage } as LayoutShapingOptions, [
  { family: 'B', weight: 400, style: 'normal' },
]).shaper;

function input(text: string, primary: ResolvedFont): ShapeInput {
  return {
    text,
    fontSizeHalfPoints: 22,
    bidiLevel: 0,
    environment: createShapingEnvironment({
      font: primary,
      variationAxes: {},
      shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
      unicodeDataVersion: '15.1',
      normalization: 'none',
      script: 'Latn',
      language: 'en',
      direction: 'ltr',
      features: { kern: 0 },
      fallbackOrder: [],
      fixedPointScale: 1000,
      roundingMode: 'halfAwayFromZero',
    }),
  };
}

test('a bold run takes the bold face of its fallback family', () => {
  // The run asks for bold; its family answers with the regular face.
  const primary = resolve({ family: 'A', weight: 700, style: 'normal' });
  expect(primary.substitution?.requested.weight).toBe(700);
  const run = shaper.shape(input('AB', primary));
  expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
  const fallback = run.fontSpans.find((span) => span.fallbackIndex !== null)!;
  expect(fallback.font.hash).toBe(sha256FontBytes(boldBytes));
  // Synthesized bold widens the glyph the regular face draws, not the one the bold face draws.
  expect(syntheticBoldGlyphCount(run)).toBe(1);
  expect(syntheticBoldGlyphStarts(run)).toEqual([0]);
});

test('a regular run, and a style the fallback family lacks, keep the regular face', () => {
  for (const request of [
    { family: 'A', weight: 400, style: 'normal' as const },
    { family: 'A', weight: 400, style: 'italic' as const },
  ]) {
    const run = shaper.shape(input('AB', resolve(request)));
    expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    const fallback = run.fontSpans.find((span) => span.fallbackIndex !== null)!;
    expect(fallback.font.hash).toBe(sha256FontBytes(regularBytes));
    expect(fallback.font.request.weight).toBe(400);
  }
});
