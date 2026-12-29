// `w:sz` and `w:szCs` (CT_HpsMeasure, ECMA-376 Part 1, 17.3.2.38 and 17.3.2.39) of zero, on runs
// and on the paragraph mark (CT_ParaRPr, 17.3.1.29). `ST_HpsMeasure` (17.18.42) admits zero.
//
// In synthetic controls in compatibility modes 14 and 15, a zero size takes the same text size
// as one half-point, for blank paragraphs, text, spaces, and line breaks. It never falls back to
// the inherited size.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  createFixedMeasurer,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapedMeasurer,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  linesOf,
  sha256FontBytes,
} from '../index.ts';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { resolveRunStyle } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

await initializeHarfBuzz();

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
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

function part(xml: string, name = '/word/document.xml') {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

/** 12pt document defaults, and a paragraph style that states a zero size. */
const cascade = (mode: number) =>
  buildStyleCascadeTable(
    part(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>` +
        '<w:style w:type="paragraph" w:styleId="Zero"><w:name w:val="Zero"/><w:rPr><w:sz w:val="0"/></w:rPr></w:style></w:styles>',
      '/word/styles.xml'
    ).root,
    undefined,
    part(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
      '/word/settings.xml'
    ).root
  );

const size = (value: string | null) =>
  value === null ? '' : `<w:rPr><w:sz w:val="${value}"/></w:rPr>`;
const run = (content: string, value: string | null) => `<w:r>${size(value)}${content}</w:r>`;
const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
const paragraph = (mark: string | null, content = '', line = 240, style = '') =>
  `<w:p><w:pPr>${style}<w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="auto"/>${size(mark)}</w:pPr>${content}</w:p>`;
const documentOf = (body: string) =>
  part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);

/** The distance between two 10pt markers with three copies of `middle` between them. */
function markerDistance(middle: string, mode: number, line = 240): number {
  const marker = (label: string) => paragraph('20', run(text(label), '20'), line);
  const lines = linesOf(
    layoutSemanticDocument(documentOf(marker('Top') + middle.repeat(3) + marker('End')), 1, {
      measurer,
      styleCascade: cascade(mode),
    })
  );
  return lines.at(-1)!.box.y - lines[0]!.box.y;
}

/** Single-spaced line height of the test font, from its `hhea` table (2048 units per em). */
const lineHeight = (sizePt: number) => ((1854 + 434 + 67) / 2048) * sizePt;

for (const mode of [14, 15]) {
  describe(`zero-size paragraphs in compatibility mode ${mode}`, () => {
    test('blank marks take the minimum line, not the inherited one', () => {
      const distance = (mark: string | null) => markerDistance(paragraph(mark), mode);
      expect(distance('0')).toBeCloseTo(lineHeight(10) + 3 * lineHeight(0.5), 1);
      expect(distance('0')).toBe(distance('1'));
      expect(distance('0pt')).toBe(distance('1'));
      expect(distance('2')).toBeCloseTo(lineHeight(10) + 3 * lineHeight(1), 1);
      expect(distance(null)).toBeCloseTo(lineHeight(10) + 3 * lineHeight(12), 1);
      // Not a size, so the inherited 12pt stays.
      for (const invalid of ['-0', '-1', '0.0', 'zero', '', '99999999'])
        expect(distance(invalid)).toBe(distance(null));
    });

    test('text, spaces, and line breaks follow the same size', () => {
      for (const content of [text('a'), text('Label'), text(' '), '<w:br/>']) {
        const distance = (value: string) =>
          markerDistance(paragraph(value, run(content, value)), mode);
        const lines = content === '<w:br/>' ? 6 : 3;
        expect(distance('0')).toBeCloseTo(lineHeight(10) + lines * lineHeight(0.5), 1);
        expect(distance('0')).toBe(distance('1'));
      }
    });

    test('multiple line spacing scales the minimum line', () => {
      const distance = (mark: string) => markerDistance(paragraph(mark, '', 360), mode, 360);
      expect(distance('0')).toBeCloseTo(1.5 * (lineHeight(10) + 3 * lineHeight(0.5)), 1);
      expect(distance('0')).toBe(distance('1'));
    });

    test('positive text keeps its own line above a zero mark', () => {
      expect(markerDistance(paragraph('0', run(text('a'), '20')), mode)).toBeCloseTo(
        4 * lineHeight(10),
        1
      );
    });

    test('a zero size from a paragraph style applies, and a direct size replaces it', () => {
      const styled = (mark: string | null) =>
        markerDistance(paragraph(mark, '', 240, '<w:pStyle w:val="Zero"/>'), mode);
      expect(styled(null)).toBeCloseTo(lineHeight(10) + 3 * lineHeight(0.5), 1);
      expect(styled('20')).toBeCloseTo(4 * lineHeight(10), 1);
    });
  });
}

describe('resolved zero sizes', () => {
  const resolve = (localName: string, val?: string) =>
    resolveRunStyle([{ localName, ...(val === undefined ? {} : { attributes: { val } }) }]);

  test('w:sz and w:szCs take one half-point, in either lexical form', () => {
    for (const zero of ['0', '000', '0pt', '0.0pt', '0mm']) {
      expect(resolve('sz', zero).fontSizePt).toBe(0.5);
      expect(resolve('szCs', zero).complexLane?.fontSizePt).toBe(0.5);
      expect(
        resolveRunStyle([{ localName: 'rtl' }, { localName: 'szCs', attributes: { val: zero } }])
          .fontSizePt
      ).toBe(0.5);
    }
  });

  test('a value that is not zero never becomes the minimum size', () => {
    const unsized = resolveRunStyle([]);
    for (const value of [undefined, '', 'zero', '-0', '-1', '-0pt', '0.0', '10000000', '0.1pt']) {
      expect(resolve('sz', value).fontSizePt).toBe(unsized.fontSizePt);
      expect(resolve('szCs', value).complexLane?.fontSizePt).toBe(unsized.complexLane?.fontSizePt);
    }
    expect(resolve('sz', '1').fontSizePt).toBe(0.5);
    expect(resolve('sz', '21').fontSizePt).toBe(10.5);
  });

  test('zero keeps its meaning in the other half-point properties', () => {
    expect(resolve('position', '0').baselineShiftPt).toBe(0);
    expect(resolve('kern', '0')).toMatchObject({ kerningMinPt: 0, kerningEnabled: false });
  });
});

test('layout leaves the authored zero in the saved markup', () => {
  const source = documentOf(paragraph('0', run(text('a'), '0')));
  const before = serializeOoxmlPart(source);
  layoutSemanticDocument(source, 1, { measurer, styleCascade: cascade(15) });
  expect(serializeOoxmlPart(source)).toBe(before);
  expect(before.match(/<w:sz w:val="0"\s*\/>/g)).toHaveLength(2);
});
