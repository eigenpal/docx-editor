// A bold or italic run (`w:b`, `w:bCs`, `w:i`, `w:iCs`, ECMA-376 Part 1 §17.3.2.1, §17.3.2.2,
// §17.3.2.16, §17.3.2.17) draws the glyphs its own face lacks in the fallback family's face of
// that weight and style, and synthesized bold does not widen the glyphs such a face draws.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_RUN_STYLE,
  createFixedMeasurer,
  createShapedMeasurer,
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

test('a joining run tries the upright face of its own weight before changing families', () => {
  const italicBytes = new Uint8Array(
    readFileSync(new URL('../../../../fonts/assets/LiberationSans-BoldItalic.ttf', import.meta.url))
  );
  const italic = {
    ...face('Example', 700, italicBytes),
    id: 'italic',
    request: { family: 'Example', weight: 700, style: 'italic' as const },
  };
  for (const weight of [400, 700]) {
    const snapshot = createFontResourceSnapshot({
      epoch: 1,
      maxFontBytes: 3000000,
      resources: [
        italic,
        face('Example', weight, weight === 700 ? boldBytes : regularBytes),
        face('Other', 400, regularBytes),
      ],
      validateFont: harfBuzzFontValidator,
    });
    const primary = snapshot.resolve(italic.request);
    if (primary instanceof FontResolutionError) throw primary;
    const fallback = withGlyphFallbacks(
      { fonts: snapshot, shaper: actual } as LayoutShapingOptions,
      [{ family: 'Other', weight: 400, style: 'normal' }]
    ).shaper;
    const request = input('سلام', primary);
    const run = fallback.shape({
      ...request,
      bidiLevel: 1,
      environment: createShapingEnvironment({
        ...request.environment,
        script: 'Arab',
        direction: 'rtl',
        language: 'ar',
      }),
    });
    expect(run.fontSpans.map(({ font }) => font.family)).toEqual([
      weight === 700 ? 'Example' : 'Other',
    ]);
    expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    expect(fallback.shape(input('A', primary)).fontSpans[0]!.font.id).toBe(italic.id);
  }
});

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

test.each(['bold', 'regular'])(
  'a regular fallback inside a bold face widens only its inked glyphs (%s first)',
  (order) => {
    const boldFirst = order === 'bold';
    // Serve both styles with the same bold face to exercise the width cache in both orders.
    const primary = resolve({ family: 'B', weight: 700, style: 'normal' });
    const measurer = createShapedMeasurer({
      shaper: withGlyphFallbacks({ fonts, shaper: coverage } as LayoutShapingOptions, [
        { family: 'A', weight: 400, style: 'normal' },
      ]).shaper,
      resolveFont: () => primary,
      fallback: createFixedMeasurer(6, 14),
      shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
      unicodeDataVersion: '15.1',
    });
    const text = 'BA AB';
    const style = { ...DEFAULT_RUN_STYLE, fontFamily: 'B', fontSizePt: 12 };
    const measure = (bold: boolean) => {
      const run = { ...style, bold };
      const width = measurer.measure(text, run);
      const caret = measurer.caretAdvances!(text, run)!;
      expect(caret.at(-1)).toBeCloseTo(width, 5);
      return { width, caret };
    };
    expect(measurer.syntheticBoldParts?.('BABA', { ...style, bold: true })).toEqual([
      { from: 0, to: 1, widened: false },
      { from: 1, to: 2, widened: true },
      { from: 2, to: 3, widened: false },
      { from: 3, to: 4, widened: true },
    ]);
    const first = measure(boldFirst);
    const second = measure(!boldFirst);
    const [regular, bold] = boldFirst ? [second, first] : [first, second];
    expect(bold.width - regular.width).toBeCloseTo(0.48, 5);
    for (const [i, extra] of [0, 0, 0.24, 0.24, 0.48, 0.48].entries()) {
      expect(bold.caret[i]! - regular.caret[i]!).toBeCloseTo(extra, 5);
    }
  }
);
