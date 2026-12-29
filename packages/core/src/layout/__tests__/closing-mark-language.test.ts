// The space before an ASCII closing mark in Latin text (`w:t`, CT_Text, ECMA-376 Part 1
// §17.3.3.31) ends a line when `w:kinsoku` (CT_OnOff, §17.3.1.16) is off, or when the run's
// effective `w:lang/@w:eastAsia` (CT_Language, §17.3.2.20) is set and is not Chinese, Japanese,
// or Korean. ECMA-376 defines no such break for Latin text, so this is measured layout.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { COMPAT_SETTING_URI } from '../compatibility/compatibility-profile.ts';
import {
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapedMeasurer,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
} from '../index.ts';
import { NO_THEME_FONTS } from '../run-style.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';
import { loadBody, W } from './float-over-table-harness.ts';

await initializeHarfBuzz();

const bytes = new Uint8Array(
  readFileSync(new URL('../../../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
);
const request = { family: 'Liberation Sans', weight: 400, style: 'normal' as const };
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [{ request, id: request.family, bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
  validateFont: harfBuzzFontValidator,
});
const measurer = createShapedMeasurer({
  shaper: createHarfBuzzTextShaper(),
  resolveFont: () => {
    const font = fonts.resolve(request);
    if (font instanceof FontResolutionError) throw font;
    return font;
  },
  fallback: createFixedMeasurer(6, 14),
  shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
  unicodeDataVersion: '15.1',
});

function root(xml: string): OoxmlElement {
  const read = readOoxmlPart(xml, { name: '/word/part.xml', contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part.root;
}

const eastAsia = (tag: string, latin = 'en-US') => `<w:lang w:val="${latin}" w:eastAsia="${tag}"/>`;

function cascadeFor(defaults: string, mode: number) {
  return buildStyleCascadeTable(
    root(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"/>` +
        `<w:sz w:val="22"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
    ),
    NO_THEME_FONTS,
    root(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`
    )
  );
}

const run = (text: string, rPr = '') =>
  `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

interface Case {
  /** `w:lang` in the document defaults. */
  readonly defaults?: string;
  readonly pPr?: string;
  readonly mode?: number;
  readonly width?: number;
}

const body = (content: string, { pPr = '', width = 127 }: Case) =>
  loadBody(
    `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>` +
      `<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="9000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
  );

function lines(content: string, options: Case = {}): string[] {
  const { defaults = '', mode = 15 } = options;
  const layout = layoutSemanticDocument(body(content, options), 1, {
    measurer,
    compatibilityMode: mode,
    styleCascade: cascadeFor(defaults, mode),
  });
  return linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
}

function minimum(content: string, options: Case = {}): number {
  const { defaults = '', mode = 15 } = options;
  const paragraph = body(content, options).root.children[0]!.children.find(
    (child) => child.kind === 'paragraph'
  ) as OoxmlElement;
  return paragraphMinimumWidthPt(paragraph, {
    context: { measurer },
    view: {
      styleCascade: cascadeFor(defaults, mode),
      displayMode: 'all-markup',
      authorFilter: undefined,
      readNested: () => null,
    },
    tableCellStyle: undefined,
  });
}

const LABEL = 'H00 Alpha application ';
const SAMPLE = `${LABEL},including End`;
const NO_KINSOKU = '<w:kinsoku w:val="0"/>';
/** The first line of the sample when the space holds the mark, and when it does not. */
const HELD = 'H00 Alpha ';
const OPEN = LABEL;

describe.each([14, 15])('mode %i', (mode) => {
  test('holds the mark without an East Asian language, at every measured width', () => {
    for (const width of [108, 113, 127, 144])
      expect(lines(run(SAMPLE), { mode, width })[0]).toBe(HELD);
  });

  test('opens the next line with the mark under another language there', () => {
    for (const tag of ['en-US', 'en-GB', 'de-DE', 'es-ES', 'fr-FR', 'pl-PL', 'pt-BR'])
      for (const width of [108, 113, 127, 144])
        expect(lines(run(SAMPLE), { mode, width, defaults: eastAsia(tag) })).toEqual([
          OPEN,
          ',including End',
        ]);
  });

  test('holds the mark under a Chinese, Japanese, or Korean language', () => {
    for (const tag of ['zh-CN', 'zh-TW', 'ko-KR', 'ja-JP'])
      expect(lines(run(SAMPLE), { mode, defaults: eastAsia(tag) })[0]).toBe(HELD);
  });

  test('opens the next line with the mark when kinsoku is off', () => {
    for (const defaults of ['', eastAsia('en-US'), eastAsia('ja-JP')])
      expect(lines(run(SAMPLE), { mode, defaults, pPr: NO_KINSOKU })[0]).toBe(OPEN);
  });

  test('covers each measured mark', () => {
    for (const mark of [',', ':', ';', '.', '!', '?', ')', ']', '%']) {
      const text = run(`${LABEL}${mark}including End`);
      expect(lines(text, { mode })[0]).toBe(HELD);
      expect(lines(text, { mode, defaults: eastAsia('en-US') })[0]).toBe(OPEN);
      expect(lines(text, { mode, pPr: NO_KINSOKU })[0]).toBe(OPEN);
    }
  });
});

describe('the effective language', () => {
  test('a run overrides the document defaults', () => {
    for (const tag of ['zh-CN', 'ja-JP'])
      expect(lines(run(SAMPLE, eastAsia(tag)), { defaults: eastAsia('en-US') })[0]).toBe(HELD);
    expect(lines(run(SAMPLE, eastAsia('en-US')), { defaults: eastAsia('ja-JP') })[0]).toBe(OPEN);
  });

  test('the Latin language and the font change nothing', () => {
    for (const rPr of [
      '<w:lang w:val="fr-FR"/>',
      '<w:lang w:val="ja-JP"/>',
      '<w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans" w:eastAsia="Noto Sans CJK JP"/>',
    ]) {
      expect(lines(run(SAMPLE, rPr))[0]).toBe(HELD);
      expect(lines(run(SAMPLE, rPr), { defaults: eastAsia('en-US') })[0]).toBe(OPEN);
    }
  });

  test('another run changes nothing', () => {
    const tail = ',including';
    for (const [own, other, first] of [
      ['en-US', 'ja-JP', OPEN],
      ['ja-JP', 'en-US', HELD],
    ] as const)
      expect(lines(run(LABEL + tail, eastAsia(own)) + run(' End', eastAsia(other)))[0]).toBe(first);
  });
});

describe('other breaks', () => {
  const defaults = eastAsia('en-US');
  const same = (text: string) => {
    for (const width of [108, 127, 144])
      expect(lines(text, { width, defaults })).toEqual(lines(text, { width }));
  };

  test('a slash, a hyphen, quotes, and full-width marks keep theirs', () => {
    for (const mark of ['/', '-', '&quot;', '’', '”', '}', '，', '。'])
      same(run(`${LABEL}${mark}including End`));
  });

  test('no-break spaces, several spaces, and leaders keep theirs', () => {
    for (const gap of ['\u00a0', '\u202f', '\u00a0 ', ' \u00a0', '\u202f ', '  '])
      same(run(`H00 Alpha application${gap},including End`));
    for (const leader of ['.....', '.…', '.50']) same(run(`${LABEL}${leader} End`));
  });

  test('a space and a mark in separate runs keep theirs', () => {
    same(run(LABEL) + run(',including End'));
  });
});

test('a table minimum uses the same break', () => {
  const word = minimum(run('application'));
  const held = minimum(run('application ,'));
  expect(held).toBeGreaterThan(word);
  for (const options of [{ defaults: eastAsia('en-US') }, { pPr: NO_KINSOKU }])
    expect(minimum(run('application ,'), options)).toBeCloseTo(word, 6);
  expect(minimum(run('application ,'), { defaults: eastAsia('ja-JP') })).toBe(held);
  // Text that selects the East Asian analysis reads the run of the mark too.
  const mixed = run('application ,', eastAsia('en-US')) + run('漢', eastAsia('ja-JP'));
  expect(minimum(mixed)).toBeLessThan(held);
  expect(lines(mixed, { width: minimum(mixed) + 0.1 })[0]).toBe('application ');
});
