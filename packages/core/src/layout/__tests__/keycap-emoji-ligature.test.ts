// A keycap emoji (UTS #51: a digit, `#`, or `*`, U+FE0F, and U+20E3) draws in the packaged
// color face as one glyph. Twemoji Mozilla forms it from one `ccmp` ligature, and its digit and
// U+20E3 alone are empty glyphs. Chrome does not form that ligature with the U+FE0F in it, so
// the keycap drew blank (the symptom of Mozilla bug 1278614). The packaged face also forms the
// keycap from the digit and U+20E3, which is the sequence a browser is left with.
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
import { createShapingEnvironment } from '../shaped-run.ts';
import type { LayoutShapingOptions } from '../shaped-measurer.ts';
import { withGlyphFallbacks } from '../glyph-fallback-shaper.ts';

await initializeHarfBuzz();
const asset = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../../fonts/assets/${name}`, import.meta.url)));
const faces: Record<string, Uint8Array> = {
  'Times New Roman': asset('LiberationSerif-Regular.ttf'),
  'Twemoji Mozilla': asset('TwemojiMozilla.ttf'),
  'Noto Emoji': asset('NotoEmoji-Regular.ttf'),
};
const request = (family: string) => ({ family, weight: 400, style: 'normal' as const });
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 8_000_000,
  resources: Object.entries(faces).map(([family, bytes]) => ({
    request: request(family),
    id: family,
    bytes,
    hash: sha256FontBytes(bytes),
    faceIndex: 0,
  })),
  validateFont: harfBuzzFontValidator,
});
const resolve = (family: string) => {
  const font = fonts.resolve(request(family));
  if (font instanceof FontResolutionError) throw font;
  return font;
};
const harfBuzz = createHarfBuzzTextShaper();

function environment(family: string) {
  return createShapingEnvironment({
    font: resolve(family),
    variationAxes: {},
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '15.1',
    normalization: 'none',
    script: 'Zyyy',
    language: 'en',
    direction: 'ltr',
    features: { kern: 0 },
    fallbackOrder: [],
    fixedPointScale: 1000,
    roundingMode: 'halfAwayFromZero',
  });
}

const shapeIn = (family: string, text: string) =>
  harfBuzz.shape({ text, fontSizeHalfPoints: 24, bidiLevel: 0, environment: environment(family) });

for (const base of ['0', '1', '7', '9', '#', '*'])
  test(`${base} with U+20E3 forms the keycap glyph of ${base} U+FE0F U+20E3 in the color face`, () => {
    const full = shapeIn('Twemoji Mozilla', `${base}️⃣`);
    const bare = shapeIn('Twemoji Mozilla', `${base}⃣`);
    expect(full.glyphs).toHaveLength(1);
    expect(bare.glyphs.map((glyph) => glyph.id)).toEqual([full.glyphs[0]!.id]);
  });

test('a keycap in a text run moves whole to the color face, one em wide', () => {
  const shaper = withGlyphFallbacks({ fonts, shaper: harfBuzz } as LayoutShapingOptions, [
    request('Twemoji Mozilla'),
    request('Noto Emoji'),
  ]).shaper;
  const run = shaper.shape({
    text: 'a 1️⃣ b',
    fontSizeHalfPoints: 24,
    bidiLevel: 0,
    environment: environment('Times New Roman'),
  });
  const emoji = run.fontSpans.find((span) => span.font.request.family === 'Twemoji Mozilla')!;
  expect(emoji.glyphEnd - emoji.glyphStart).toBe(1);
  expect(run.glyphs[emoji.glyphStart]!.advanceX / 1000).toBe(12);
});
