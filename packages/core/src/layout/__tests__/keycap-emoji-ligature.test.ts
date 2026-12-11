// An emoji sequence with U+FE0F (UTS #51) draws in the packaged color face as one glyph.
// Twemoji Mozilla forms a keycap (a digit, `#`, or `*`, U+FE0F, and U+20E3) and a ZWJ sequence
// such as 🏳️‍🌈 from one `ccmp` ligature that includes U+FE0F. Chrome does not form those
// ligatures, so a keycap drew blank and a ZWJ sequence drew as its separate components. The
// packaged face also forms each sequence without U+FE0F, which is the sequence a browser shapes.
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

const glyphIds = (text: string) => shapeIn('Twemoji Mozilla', text).glyphs.map((glyph) => glyph.id);

for (const base of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '#', '*'])
  test(`${base} with U+20E3 forms the keycap glyph of ${base} U+FE0F U+20E3 in the color face`, () => {
    const full = glyphIds(`${base}\u{FE0F}\u{20E3}`);
    expect(full).toHaveLength(1);
    expect(glyphIds(`${base}\u{20E3}`)).toEqual(full);
  });

for (const [name, sequence] of [
  ['rainbow flag', '\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}'],
  ['heart on fire', '\u{2764}\u{FE0F}\u{200D}\u{1F525}'],
  ['eye in speech bubble', '\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}\u{FE0F}'],
  ['transgender flag', '\u{1F3F3}\u{FE0F}\u{200D}\u{26A7}\u{FE0F}'],
] as const)
  test(`the ${name} ZWJ sequence forms one glyph with and without U+FE0F`, () => {
    const full = glyphIds(sequence);
    expect(full).toHaveLength(1);
    expect(glyphIds(sequence.replaceAll('\u{FE0F}', ''))).toEqual(full);
  });

test('a sequence without U+FE0F is not cut short by a shorter ligature', () => {
  // ⛹🏾 is its own ligature, and ⛹🏾‍♀️ without U+FE0F must still reach the longer one.
  const full = glyphIds('\u{26F9}\u{1F3FE}\u{200D}\u{2640}\u{FE0F}');
  expect(full).toHaveLength(1);
  expect(glyphIds('\u{26F9}\u{1F3FE}\u{200D}\u{2640}')).toEqual(full);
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
