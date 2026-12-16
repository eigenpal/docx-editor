// A Latin digit, letter, or punctuation mark that a run's face lacks takes the text glyph
// fallback face (Times New Roman), not the symbol, math, or Arabic face before it in the
// chain. An embedded font subset holds only the characters that the document text uses, and
// list numbers are not among them, so the subset of a heading font often has no digits. Noto
// Sans Symbols 2 maps the digits too, 1.1 em wide, and `1.2` drew as a spaced-out `1 . 2`.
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
import { createShapingEnvironment, type ShapeInput } from '../shaped-run.ts';
import type { LayoutShapingOptions } from '../shaped-measurer.ts';
import { withGlyphFallbacks } from '../glyph-fallback-shaper.ts';
import {
  GLYPH_FALLBACK_FAMILIES,
  TEXT_GLYPH_FALLBACK_RANGE,
  takesTextGlyphFallbackFirst,
} from '../font-fallback-rules.ts';

await initializeHarfBuzz();
const face = (path: string) => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const asset = (name: string) => face(`../../../../fonts/assets/${name}`);
// The kana subset maps no digit and no full stop, as the subset of an embedded heading font.
const faces: Record<string, Uint8Array> = {
  Subset: face('./fixtures/fonts/NotoSansCJKjp-kana.subset.otf'),
  'Noto Sans Symbols 2': asset('NotoSansSymbols2-Regular.ttf'),
  'Noto Sans Math': asset('NotoSansMath-Regular.ttf'),
  'Noto Sans Arabic': asset('NotoSansArabic-Regular.ttf'),
  'Times New Roman': asset('LiberationSerif-Regular.ttf'),
  'Twemoji Mozilla': face('../../../../fonts/test/emoji/TwemojiMozilla.ttf'),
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
const subset = fonts.resolve(request('Subset'));
if (subset instanceof FontResolutionError) throw subset;
// The chain in its own order, with the faces this host holds.
const chain = GLYPH_FALLBACK_FAMILIES.filter((family) => family in faces).map(request);
const shaper = withGlyphFallbacks(
  { fonts, shaper: createHarfBuzzTextShaper() } as LayoutShapingOptions,
  chain
).shaper;

function shape(text: string, script: string) {
  const input: ShapeInput = {
    text,
    fontSizeHalfPoints: 24,
    bidiLevel: 0,
    environment: createShapingEnvironment({
      font: subset as Exclude<typeof subset, FontResolutionError>,
      variationAxes: {},
      shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
      unicodeDataVersion: '15.1',
      normalization: 'none',
      script,
      language: 'en',
      direction: 'ltr',
      features: { kern: 0 },
      fallbackOrder: [],
      fixedPointScale: 1000,
      roundingMode: 'halfAwayFromZero',
    }),
  };
  return shaper.shape(input);
}

const familiesOf = (run: ReturnType<typeof shape>) =>
  run.fontSpans.map((span) => span.font.substitution?.requested.family ?? span.font.request.family);
/** The advance of a run in points; advances are fixed point at a scale of 1000. */
const width = (run: ReturnType<typeof shape>) =>
  run.glyphs.reduce((sum, glyph) => sum + glyph.advanceX, 0) / 1000;

test('the chain still holds the symbol, math, and Arabic faces before the text face', () => {
  expect(chain.map((face) => face.family)).toEqual([
    'Noto Sans Symbols 2',
    'Noto Sans Math',
    'Noto Sans Arabic',
    'Times New Roman',
    'Twemoji Mozilla',
  ]);
});

test('digits and a full stop that the face lacks draw in the text face', () => {
  const run = shape('1.2', 'Latn');
  expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
  expect(familiesOf(run)).toEqual(['Times New Roman']);
  // Liberation Serif: 0.5 em digits and a 0.25 em full stop, at 12 pt.
  expect(width(run)).toBeCloseTo(12 * 1.25, 0);
});

test('in a heading line of East Asian text the digits take the text face as well', () => {
  const run = shape('1.2 国', 'Hani');
  expect(familiesOf(run)).toEqual(['Times New Roman', 'Subset']);
});

test('Latin-1, Latin Extended, and spacing modifier letters draw in the text face', () => {
  for (const sample of ['éüß', 'āłőčşœ', 'șțǎ', 'ẞẁạ', 'ˆˇ']) {
    const run = shape(sample, 'Latn');
    expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    expect(familiesOf(run)).toEqual(['Times New Roman']);
  }
});

test('decomposed letters with combining marks stay together in the text face', () => {
  for (const sample of ['e\u0301', 'a\u0308']) {
    const run = shape(sample, 'Latn');
    expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    expect(familiesOf(run)).toEqual(['Times New Roman']);
  }
});

test('Greek and Cyrillic prose letters draw in the text face, not the math face', () => {
  for (const [sample, script] of [
    ['αβμσΩΔά', 'Grek'],
    ['αβμ', 'Latn'],
    ['жЯеё', 'Cyrl'],
  ] as const) {
    const run = shape(sample, script);
    expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    expect(familiesOf(run)).toEqual(['Times New Roman']);
  }
});

test('typographic punctuation, Euro, and plain trademark draw in the text face', () => {
  for (const [sample, script] of [
    ['–—‘’“”…•‹›', 'Latn'],
    ['“”', 'Hani'],
    ['€™', 'Latn'],
  ] as const) {
    const run = shape(sample, script);
    expect(run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true);
    expect(familiesOf(run)).toEqual(['Times New Roman']);
  }
  // Emoji variation selector still takes the color face.
  expect(familiesOf(shape('™\uFE0F', 'Latn'))).toEqual(['Twemoji Mozilla']);
});

test('a symbol that the face lacks still draws in the symbol face', () => {
  for (const symbol of ['☐', '▶', '✔']) {
    const run = shape(symbol, 'Latn');
    expect(familiesOf(run)).toEqual(['Noto Sans Symbols 2']);
  }
});

test('a mathematical operator or Greek math variant keeps the order of the chain', () => {
  for (const math of ['∑', '≤', '→', '↔', 'ϕ', 'ϵ']) {
    const run = shape(math, 'Latn');
    expect(familiesOf(run)[0]).not.toBe('Times New Roman');
  }
});

test('the paint unicode-range and shaper predicate agree on every BMP code point', () => {
  const ranges = TEXT_GLYPH_FALLBACK_RANGE.split(',').map((part) => {
    const match = /^U\+([0-9A-F]+)(?:-([0-9A-F]+))?$/i.exec(part.trim());
    if (!match) throw new Error(`Invalid unicode-range entry: ${part}`);
    const lo = Number.parseInt(match[1]!, 16);
    const hi = match[2] ? Number.parseInt(match[2], 16) : lo;
    return [lo, hi] as const;
  });
  for (let cp = 0; cp <= 0x2fff; cp += 1) {
    const inCss = ranges.some(([lo, hi]) => cp >= lo && cp <= hi);
    expect(takesTextGlyphFallbackFirst(String.fromCodePoint(cp))).toBe(inCss);
  }
});
