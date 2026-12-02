// A left-to-right paragraph in a Brahmic or Southeast Asian script shapes with its own script.
//
// Without script items, each run of such a paragraph reached the shaper with the default Latin
// script. The face's script lookups and the script's shaping model did not run, so the measured
// width was not the width that paint draws, and lines broke early or ran past the margin.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { readOoxmlPart } from '../../store/index.ts';
import { classifyFontSlot, hasComplexScriptText } from '../../store/package/font-slot-classes.ts';
import { bidiPieces } from '../rtl-paragraph.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { withGlyphFallbacks } from '../glyph-fallback-shaper.ts';
import type { LayoutShapingOptions } from '../shaped-measurer.ts';
import { createShapingEnvironment } from '../shaped-run.ts';
import { linesOf } from '../semantic-records.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import {
  DEFAULT_RUN_STYLE,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  createFixedMeasurer,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapedMeasurer,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  itemizeScriptFontSlots,
  sha256FontBytes,
  type BidiEmbeddingLevels,
} from '../index.ts';

const ltr = (text: string): BidiEmbeddingLevels => ({
  paragraphs: [{ start: 0, end: text.length, level: 0 }],
  levels: new Uint8Array(text.length),
});

describe('complex-script classification', () => {
  test.each([
    ['ਪੰਜਾਬੀ', 'Guru'],
    ['ગુજરાતી', 'Gujr'],
    ['ଓଡ଼ିଆ', 'Orya'],
    ['தமிழ்', 'Taml'],
    ['తెలుగు', 'Telu'],
    ['ಕನ್ನಡ', 'Knda'],
    ['മലയാളം', 'Mlym'],
    ['සිංහල', 'Sinh'],
    ['ລາວ', 'Laoo'],
    ['བོད་ཡིག', 'Tibt'],
    ['မြန်မာ', 'Mymr'],
    ['हिन्दी', 'Deva'],
    ['বাংলা', 'Beng'],
    ['ไทย', 'Thai'],
    ['ខ្មែរ', 'Khmr'],
  ] as const)('%s itemizes as one %s item in the complex-script slot', (text, script) => {
    expect(hasComplexScriptText(text)).toBe(true);
    expect(itemizeScriptFontSlots(text, 0, ltr(text))).toEqual([
      { from: 0, to: text.length, direction: 'ltr', bidiLevel: 0, script, slot: 'cs' },
    ]);
  });

  test('the paragraph test and the slot table agree on every code point', () => {
    for (let codePoint = 0; codePoint <= 0x1ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const complex = hasComplexScriptText(String.fromCodePoint(codePoint));
      const classified = classifyFontSlot(codePoint);
      const isComplexClass =
        classified !== null &&
        classified !== undefined &&
        !['Zyyy', 'Latn', 'Grek', 'Cyrl', 'Hani', 'Hebr', 'Arab'].includes(classified.script);
      if (complex !== isComplexClass) throw new Error(`U+${codePoint.toString(16)} disagrees`);
    }
  });

  test.each(['Plain Latin text.', 'Ελληνικά', 'Кириллица', '中文テキスト', 'مرحبا', 'שלום'])(
    '%s does not count as complex-script text',
    (text) => {
      expect(hasComplexScriptText(text)).toBe(false);
    }
  );

  test('mixed Latin and Telugu splits at the script change', () => {
    const text = 'Total తెలుగు 42';
    expect(
      itemizeScriptFontSlots(text, 0, ltr(text)).map((item) => [
        text.slice(item.from, item.to),
        item.script,
      ])
    ).toEqual([
      ['Total ', 'Latn'],
      ['తెలుగు ', 'Telu'],
      ['42', 'Latn'],
    ]);
  });
});

describe('left-to-right paragraph itemization', () => {
  const piece = (text: string, start: number): FieldAwarePiece =>
    ({
      text,
      start,
      end: start + text.length,
      props: [],
      style: DEFAULT_RUN_STYLE,
    }) as unknown as FieldAwarePiece;

  test('a run of Latin and Tamil splits at the script change, with no bidi shaping record', () => {
    const pieces = bidiPieces([piece('Clause தமிழ் உரை', 4)], false);
    expect(pieces.map((item) => [item.text, item.start, item.end])).toEqual([
      ['Clause ', 4, 11],
      ['தமிழ் உரை', 11, 20],
    ]);
    // Caret, selection and alignment treat a span with a shaping record as bidi text.
    expect(pieces.every((item) => item.style.shaping === undefined)).toBe(true);
  });

  test('a character outside the slot table does not stop the split', () => {
    for (const latin of ['Hawaiʻi ', 'Café ა ']) {
      const pieces = bidiPieces([piece(`${latin}नमस्ते`, 0)], false);
      expect(pieces.map((item) => item.text)).toEqual([latin, 'नमस्ते']);
    }
  });

  test('a single-script Telugu run stays whole', () => {
    const pieces = [piece('తెలుగు వచనం, సరే.', 0)];
    expect(bidiPieces(pieces, false)).toBe(pieces);
  });

  test('a field result is never split', () => {
    const field = { ...piece('Total தமிழ்', 0), projected: true } as FieldAwarePiece;
    expect(bidiPieces([field], false)).toEqual([field]);
  });

  test('a danda takes the script of the text beside it', () => {
    // U+0964 and U+0965 are Common characters that the Indic scripts share.
    for (const text of ['আমি বাংলা বলি। তুমি', 'தமிழ்॥', 'नमस्ते।']) {
      const pieces = [piece(text, 0)];
      expect(bidiPieces(pieces, false)).toBe(pieces);
    }
  });

  test('a right-to-left paragraph gives Tamil text its own script item', () => {
    const pieces = bidiPieces([piece('שלום தமிழ்', 0)], true);
    const tamil = pieces.find((item) => item.text === 'தமிழ்');
    expect(tamil?.style.shaping).toMatchObject({ script: 'Taml', direction: 'ltr' });
    expect(pieces.find((item) => item.text === 'שלום')?.style.shaping?.script).toBe('Hebr');
  });

  test('a Latin, Greek or Han paragraph keeps its pieces unchanged', () => {
    for (const text of ['Plain text', 'Ελληνικά', '中文']) {
      const pieces = [piece(text, 0)];
      expect(bidiPieces(pieces, false)).toBe(pieces);
    }
  });
});

describe('shaped width of a left-to-right Devanagari paragraph', async () => {
  await initializeHarfBuzz();
  const bytes = new Uint8Array(
    readFileSync(
      new URL('../../../../docx-to-pdf/test/fixtures/Devanagari.subset.ttf', import.meta.url)
    )
  );
  const request = { family: 'Noto Sans Devanagari', weight: 400, style: 'normal' } as const;
  const snapshot = createFontResourceSnapshot({
    epoch: 1,
    maxFontBytes: bytes.byteLength,
    resources: [{ request, id: 'deva', bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
    validateFont: harfBuzzFontValidator,
  });
  const font = snapshot.resolve(request);
  if (font instanceof FontResolutionError) throw font;
  const measurer = createShapedMeasurer({
    shaper: createHarfBuzzTextShaper(),
    resolveFont: () => font,
    fallback: createFixedMeasurer(6, 14),
    shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
    unicodeDataVersion: '16.0.0',
  });
  const text = 'नमस्ते हिन्दी क्षि';
  const style = { ...DEFAULT_RUN_STYLE, fontFamily: request.family, fontSizePt: 12 };
  const shaping = { script: 'Deva', direction: 'ltr', level: 0, baseLevel: 0 } as const;

  const layoutWidth = () => {
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="${request.family}" w:hAnsi="${request.family}" w:cs="${request.family}"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`;
    const part = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
    if (!part.ok) throw Error(part.reason);
    const lines = linesOf(layoutSemanticDocument(part.part, 0, { measurer }));
    expect(lines).toHaveLength(1);
    return lines[0]!.spans.reduce((sum, span) => sum + span.box.width, 0);
  };

  test('the layout width is the width shaped with the Devanagari script', () => {
    const devanagari = measurer.measure(text, { ...style, shaping });
    const latin = measurer.measure(text, { ...style, shaping: { ...shaping, script: 'Latn' } });
    // The fixture face gives a different width under each script, so the test can tell them apart.
    expect(Math.abs(devanagari - latin)).toBeGreaterThan(0.5);
    expect(layoutWidth()).toBeCloseTo(devanagari, 3);
  });

  test('a run without a script item shapes with the script of its text', () => {
    // Paragraph itemization leaves some runs whole, such as a paragraph with a field result.
    expect(measurer.measure(text, style)).toBeCloseTo(
      measurer.measure(text, { ...style, shaping }),
      6
    );
    expect(measurer.measure('Plain', style)).toBeCloseTo(
      measurer.measure('Plain', { ...style, shaping: { ...shaping, script: 'Latn' } }),
      6
    );
  });

  test('a character the face lacks falls back alone, and the syllables keep the face', () => {
    // The fixture face has no full stop. Only that cluster moves to the fallback face, so the
    // Devanagari syllables keep their own shaping, as in a run with no missing character.
    const fallbackBytes = new Uint8Array(
      readFileSync(new URL('./fixtures/fonts/DejaVuSans.ttf', import.meta.url))
    );
    const fallbackRequest = { family: 'DejaVu Sans', weight: 400, style: 'normal' } as const;
    const fonts = createFontResourceSnapshot({
      epoch: 1,
      maxFontBytes: bytes.byteLength + fallbackBytes.byteLength,
      resources: [
        { request, id: 'deva', bytes, hash: sha256FontBytes(bytes), faceIndex: 0 },
        {
          request: fallbackRequest,
          id: 'dejavu',
          bytes: fallbackBytes,
          hash: sha256FontBytes(fallbackBytes),
          faceIndex: 0,
        },
      ],
      validateFont: harfBuzzFontValidator,
    });
    const primary = fonts.resolve(request);
    const fallbackFace = fonts.resolve(fallbackRequest);
    if (primary instanceof FontResolutionError) throw primary;
    if (fallbackFace instanceof FontResolutionError) throw fallbackFace;
    const shaper = withGlyphFallbacks(
      { fonts, shaper: createHarfBuzzTextShaper() } as unknown as LayoutShapingOptions,
      [fallbackRequest]
    ).shaper;
    const measureIn = (face: typeof primary) =>
      createShapedMeasurer({
        shaper,
        resolveFont: () => face,
        fallback: createFixedMeasurer(6, 14),
        shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
        unicodeDataVersion: '16.0.0',
      });
    const devanagari = measureIn(primary).measure(text, { ...style, shaping });
    const fullStop = measureIn(fallbackFace).measure('.', {
      ...style,
      fontFamily: fallbackRequest.family,
    });
    expect(measureIn(primary).measure(`${text}.`, style)).toBeCloseTo(devanagari + fullStop, 3);
  });

  test('digits, punctuation and emoji in a Devanagari run keep their own faces', () => {
    // The run's face has no Devanagari; the letters fall back one cluster at a time, and the
    // characters that the run's face draws stay in it.
    const face = (path: string) => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
    const faces: Record<string, Uint8Array> = {
      Text: face('./fixtures/fonts/DejaVuSans.ttf'),
      Deva: bytes,
      Emoji: face('../../../../fonts/assets/TwemojiMozilla.ttf'),
    };
    const fonts = createFontResourceSnapshot({
      epoch: 1,
      maxFontBytes: 8_000_000,
      resources: Object.entries(faces).map(([family, data]) => ({
        request: { family, weight: 400, style: 'normal' },
        id: family,
        bytes: data,
        hash: sha256FontBytes(data),
        faceIndex: 0,
      })),
      validateFont: harfBuzzFontValidator,
    });
    const textFace = fonts.resolve({ family: 'Text', weight: 400, style: 'normal' });
    if (textFace instanceof FontResolutionError) throw textFace;
    const shaper = withGlyphFallbacks(
      { fonts, shaper: createHarfBuzzTextShaper() } as unknown as LayoutShapingOptions,
      ['Deva', 'Emoji'].map((family) => ({ family, weight: 400, style: 'normal' }) as const)
    ).shaper;
    const run = shaper.shape({
      text: 'नमस्ते 42, 😀\uFE0F.',
      fontSizeHalfPoints: 24,
      bidiLevel: 0,
      environment: createShapingEnvironment({
        font: textFace,
        variationAxes: {},
        shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
        unicodeDataVersion: '16.0.0',
        normalization: 'none',
        script: 'Deva',
        language: 'hi',
        direction: 'ltr',
        features: {},
        fallbackOrder: [],
        fixedPointScale: 1000,
        roundingMode: 'halfAwayFromZero',
      }),
    });
    expect(run.glyphs.some((glyph) => glyph.id === 0)).toBe(false);
    expect(run.fontSpans.map((span) => span.font.request.family)).toEqual([
      'Deva',
      'Text',
      'Emoji',
      'Text',
    ]);
  });
});
