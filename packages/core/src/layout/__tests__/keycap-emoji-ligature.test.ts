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
const face = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../../${name}`, import.meta.url)));
const faces: Record<string, Uint8Array> = {
  'Times New Roman': face('fonts/assets/LiberationSerif-Regular.ttf'),
  'Twemoji Mozilla': face('fonts/test/emoji/TwemojiMozilla.ttf'),
  'Noto Emoji': face('fonts/test/emoji/NotoEmoji-Regular.ttf'),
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

test('ZWJ without U+FE0F, skin tones, regional indicator flags, and tag sequences form one glyph', () => {
  for (const sequence of [
    '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}', // family
    '\u{1F469}\u{200D}\u{1F4BB}', // woman technologist
    '\u{1F44D}\u{1F3FD}', // thumbs up medium skin tone
    '\u{1F1FA}\u{1F1F8}', // US flag
    '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', // England flag
  ]) {
    expect(glyphIds(sequence)).toHaveLength(1);
  }
});

/** Read all glyph-id ligature sequences from a single-subtable GSUB type-4 lookup. */
function gsubLigatures(bytes: Uint8Array): Set<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = view.getUint16(4);
  let gsub = -1;
  for (let i = 0; i < tables; i += 1) {
    const entry = 12 + i * 16;
    const tag = String.fromCharCode(
      bytes[entry]!,
      bytes[entry + 1]!,
      bytes[entry + 2]!,
      bytes[entry + 3]!
    );
    if (tag === 'GSUB') {
      gsub = view.getUint32(entry + 8);
      break;
    }
  }
  const lookupList = gsub + view.getUint16(gsub + 8);
  const lookup = lookupList + view.getUint16(lookupList + 2);
  const subtable = lookup + view.getUint16(lookup + 6);
  const coverage = subtable + view.getUint16(subtable + 2);
  const covFormat = view.getUint16(coverage);
  const firstGlyphs: number[] = [];
  if (covFormat === 1) {
    const count = view.getUint16(coverage + 2);
    for (let i = 0; i < count; i += 1) firstGlyphs.push(view.getUint16(coverage + 4 + i * 2));
  } else if (covFormat === 2) {
    const rangeCount = view.getUint16(coverage + 2);
    for (let i = 0; i < rangeCount; i += 1) {
      const start = view.getUint16(coverage + 4 + i * 6);
      const end = view.getUint16(coverage + 6 + i * 6);
      for (let g = start; g <= end; g += 1) firstGlyphs.push(g);
    }
  }
  const setCount = view.getUint16(subtable + 4);
  const out = new Set<string>();
  for (let i = 0; i < setCount; i += 1) {
    const ligSet = subtable + view.getUint16(subtable + 6 + i * 2);
    const ligCount = view.getUint16(ligSet);
    const first = firstGlyphs[i]!;
    for (let j = 0; j < ligCount; j += 1) {
      const lig = ligSet + view.getUint16(ligSet + 2 + j * 2);
      const compCount = view.getUint16(lig + 2);
      const ids = [first];
      for (let k = 0; k < compCount - 1; k += 1) ids.push(view.getUint16(lig + 4 + k * 2));
      out.add(ids.join(','));
    }
  }
  return out;
}

/** Read cmap format-12 codepoint->glyphId lookup from an sfnt font. */
function cmapFormat12(bytes: Uint8Array): Map<number, number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = view.getUint16(4);
  let cmap = -1;
  for (let i = 0; i < tables; i += 1) {
    const entry = 12 + i * 16;
    const tag = String.fromCharCode(
      bytes[entry]!,
      bytes[entry + 1]!,
      bytes[entry + 2]!,
      bytes[entry + 3]!
    );
    if (tag === 'cmap') {
      cmap = view.getUint32(entry + 8);
      break;
    }
  }
  const numTables = view.getUint16(cmap + 2);
  const map = new Map<number, number>();
  for (let i = 0; i < numTables; i += 1) {
    const sub = cmap + view.getUint32(cmap + 4 + i * 8 + 4);
    if (view.getUint16(sub) !== 12) continue;
    const nGroups = view.getUint32(sub + 12);
    for (let g = 0; g < nGroups; g += 1) {
      const start = view.getUint32(sub + 16 + g * 12);
      const end = view.getUint32(sub + 16 + g * 12 + 4);
      const startGlyph = view.getUint32(sub + 16 + g * 12 + 8);
      for (let cp = start; cp <= end; cp += 1) map.set(cp, startGlyph + (cp - start));
    }
    break;
  }
  return map;
}

test('multi-FE0F ZWJ sequences carry partial-FE0F ligatures for CoreText/WebKit', () => {
  // Sequences with two U+FE0F selectors (such as 👁️‍🗨️ and 🏳️‍⚧️) can appear with only one
  // U+FE0F in minimally qualified text. CoreText/WebKit matches GSUB literally without
  // stripping U+FE0F, so each partial omission must exist in the ligature subtable.
  const twemoji = faces['Twemoji Mozilla']!;
  const ligs = gsubLigatures(twemoji);
  const cmap = cmapFormat12(twemoji);
  const idOf = (cp: number) => {
    const id = cmap.get(cp);
    expect(id).toBeDefined();
    return id!;
  };
  const fe0f = idOf(0xfe0f);
  const zwj = idOf(0x200d);
  for (const [first, second] of [
    [0x1f441, 0x1f5e8], // eye in speech bubble
    [0x1f3f3, 0x26a7], // transgender flag
    [0x26f9, 0x2640], // woman bouncing ball
  ] as const) {
    const a = idOf(first);
    const b = idOf(second);
    expect(ligs.has([a, fe0f, zwj, b, fe0f].join(','))).toBe(true);
    expect(ligs.has([a, fe0f, zwj, b].join(','))).toBe(true);
    expect(ligs.has([a, zwj, b, fe0f].join(','))).toBe(true);
    expect(ligs.has([a, zwj, b].join(','))).toBe(true);
  }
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
