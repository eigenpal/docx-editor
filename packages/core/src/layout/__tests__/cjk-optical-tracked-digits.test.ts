// Punctuation compression (`w:characterSpacingControl`, CT_CharacterSpacing and
// ST_CharacterSpacing, ECMA-376 Part 1 §17.15.1.18) on a line with authored character spacing
// (`w:rPr/w:spacing`, CT_SignedTwipsMeasure, §17.3.2.35) that also holds ASCII digits or
// parentheses. The spacing counts twice after full-width characters with
// `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, §17.15.3.3).
import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/index.ts';
import { automaticTextSpacingBefore } from '../cjk-automatic-spacing.ts';
import { layoutDerivedSpacingStyleForEditing } from '../layout-derived-spacing.ts';
import { NO_THEME_FONTS } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Synthetic advances in ems. A kerned pair and a digit pair make a group advance differ from
// the sum of its characters.
const ems = (text: string) =>
  [...text.replace(/\p{M}/gu, '')].reduce(
    (sum, char) =>
      sum + (/[()]/u.test(char) ? 1 / 3 : /[0-9]/u.test(char) ? 0.556 : char < '\u2000' ? 0.6 : 1),
    0
  ) - (text.includes('11') ? 0.05 : 0);
const INK: Record<string, [number, number]> = {
  '，': [0.08, 0.34],
  '、': [0.099, 0.324],
  '）': [0.135, 0.372],
  '（': [0.662, 0.899],
};
const measurer: TextMeasurer = {
  measure: (text, style) => ems(text) * style.fontSizePt + text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds(text, style) {
    const [left, right] = INK[text] ?? [0.05, 0.95];
    return { left: left * style.fontSizePt, right: right * style.fontSizePt };
  },
  textOutline: (text, style) => ({
    path: null,
    ink: { left: 0, right: ems(text) * style.fontSizePt, top: -10, bottom: 2 },
  }),
};
function part(xml: string) {
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part;
}
interface Options {
  readonly size?: number;
  readonly spacing?: number;
  readonly jc?: string;
  readonly mode?: number;
  readonly control?: string;
  readonly balanced?: boolean;
  readonly gaps?: boolean;
  readonly measure?: TextMeasurer;
  readonly runProps?: string;
}
function lay(text: string | readonly string[], width: number, options: Options = {}) {
  const { size = 16, spacing = 4, jc = 'both', mode = 15, balanced = true, gaps = true } = options;
  const run = (value: string) =>
    '<w:r><w:rPr><w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
    `${options.runProps ?? ''}${spacing ? `<w:spacing w:val="${spacing}"/>` : ''}<w:kern w:val="2"/>` +
    `<w:sz w:val="${size * 2}"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const source = part(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:overflowPunct w:val="0"/>` +
      `${gaps ? '' : '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'}<w:jc w:val="${jc}"/></w:pPr>` +
      `${[text].flat().map(run).join('')}</w:p></w:body></w:document>`
  );
  const before = serializeOoxmlPart(source);
  const lines = linesOf(
    layoutSemanticDocument(source, 0, {
      measurer: options.measure ?? measurer,
      compatibilityMode: mode,
      styleCascade: buildStyleCascadeTable(
        part(
          `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
        ).root,
        { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
        part(
          `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="${options.control ?? 'compressPunctuation'}"/>` +
            `<w:compat>${balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : ''}` +
            `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
        ).root
      ),
      geometry: {
        width: width + 20,
        height: 500,
        margin: { top: 10, bottom: 10, left: 10, right: 10 },
      },
    })
  );
  // Layout never changes the document, and every character keeps its source offset.
  expect(serializeOoxmlPart(source)).toBe(before);
  const all = [text].flat().join('');
  for (const span of lines.flatMap((line) => line.spans)) {
    expect(span.text).toBe(all.slice(span.range.start, span.range.end));
    expect(layoutDerivedSpacingStyleForEditing(span.style).characterSpacingPt).toBe(spacing / 20);
  }
  return lines;
}
type Lines = ReturnType<typeof lay>;
const texts = (lines: Lines) => lines.map((line) => line.spans.map((span) => span.text).join(''));
const geometry = (lines: Lines) =>
  lines.map((line) =>
    line.spans.map((span) => [
      span.text,
      span.range.start,
      span.box.x,
      span.box.width,
      span.glyphOffsetPt,
      span.style.characterSpacingPt,
    ])
  );
const spansOf = (line: Lines[number], text: RegExp) =>
  line.spans.filter((span) => text.test(span.text));
/** The spans run on from each other, with only their automatic gaps between them. */
function runsOn(line: Lines[number]) {
  for (const [index, span] of line.spans.slice(1).entries()) {
    const previous = line.spans[index]!;
    expect(span.box.x - previous.box.x - previous.box.width).toBeCloseTo(
      automaticTextSpacingBefore(span),
      6
    );
  }
}

const PARENTHESES = `(${'云'.repeat(8)})，${'月'.repeat(13)}，岩风`;
test.each([
  ['both', 15],
  ['both', 14],
  ['left', 14],
])('expanded text with ASCII parentheses fits its last character (%s, mode %p)', (jc, mode) => {
  const width = 415.3;
  const fitted = lay(PARENTHESES, width, { jc, mode });
  expect(texts(fitted)).toEqual([PARENTHESES]);
  const line = fitted[0]!;
  for (const span of spansOf(line, /[()]/u)) {
    expect(span.box.width).toBeCloseTo(16 / 3 + 0.2, 6);
    expect(span.style.characterSpacingPt).toBe(0.2);
  }
  for (const span of spansOf(line, /[云月岩风]/u))
    expect(span.box.width).toBeCloseTo(span.text.length * 16.4, 6);
  const commas = spansOf(line, /，/u);
  expect(commas).toHaveLength(2);
  for (const comma of commas) expect(comma.box.width).toBeCloseTo(13.517, 2);
  const last = line.spans.at(-1)!;
  expect(last.box.x + last.box.width - line.spans[0]!.box.x).toBeCloseTo(width, 6);
  runsOn(line);

  const natural = lay(PARENTHESES, width, { jc, mode, control: 'doNotCompress' });
  expect(texts(natural)).toEqual([PARENTHESES.slice(0, -1), '风']);
});

const NUMBERS = '云云云云123云云云云云云）月月月月月456风风风风，风风风789';
test.each([14, 15])('condensed text with numbers keeps digits and gaps whole (mode %p)', (mode) => {
  const options = { size: 14, spacing: -11, mode };
  const lines = lay(NUMBERS + '末末', 389.5, options);
  expect(texts(lines)).toEqual([NUMBERS, '末末']);
  const line = lines[0]!;
  const numbers = spansOf(line, /[0-9]/u);
  expect(numbers.map((span) => span.text)).toEqual(['123', '456', '789']);
  for (const span of numbers) {
    expect(span.box.width).toBeCloseTo(3 * (0.556 * 14 - 0.55), 6);
    expect(span.style.characterSpacingPt).toBe(-0.55);
  }
  for (const span of spansOf(line, /[），]/u)) expect(span.box.width).toBeCloseTo(12.2345, 3);
  // A quarter em and half of the authored spacing, at each eligible seam and only once.
  const gaps = line.spans.map(automaticTextSpacingBefore).filter((gap) => gap !== 0);
  expect(gaps).toHaveLength(5);
  for (const gap of gaps) expect(gap).toBeCloseTo(3.225, 6);
  runsOn(line);

  const natural = lay(NUMBERS + '末末', 389.5, { ...options, control: 'doNotCompress' });
  expect(texts(natural)[0]).toBe(NUMBERS.slice(0, -3));
});

test('a digit group keeps its shaped advance with either sign of spacing', () => {
  const text = '11云云，云云云';
  for (const spacing of [-4, 4]) {
    const pt = spacing / 20;
    const group = 1.062 * 16 + 2 * pt;
    const options = { spacing, balanced: false, gaps: false };
    const lines = lay(text, group + 6 * (16 + pt) - 4, options);
    expect(texts(lines)).toEqual([text]);
    expect(spansOf(lines[0]!, /1/u).map((span) => span.box.width)).toEqual([
      expect.closeTo(group, 6),
    ]);
    expect(spansOf(lines[0]!, /，/u)[0]!.box.width).toBeCloseTo(12 + pt, 6);
  }
});

/** The widths, of many that cut this text in different places, where compression changes a line. */
function compressedWidths(text: string | readonly string[], options: Options = {}): number[] {
  const widths: number[] = [];
  for (let width = 100; width <= 180; width += 2) {
    const [fitted, natural] = ['compressPunctuation', 'doNotCompress'].map((control) =>
      geometry(lay(text, width, { ...options, control }))
    );
    if (!Bun.deepEquals(fitted, natural)) widths.push(width);
  }
  return widths;
}
/** The text stays natural with spacing, though the same text without spacing compresses. */
function staysNatural(text: string | readonly string[], options: Options = {}) {
  expect(compressedWidths(text, options)).toEqual([]);
  expect(compressedWidths(text, { ...options, spacing: 0 })).not.toEqual([]);
}

test('other text beside the digits keeps a tracked line natural', () => {
  for (const spacing of [-4, 4]) {
    expect(compressedWidths('12云云，云云云', { spacing })).not.toEqual([]);
    for (const other of ['AV', '1A', '1.5', '≥', '℃', '①', '“月”', '[1]']) {
      const line = `12${other}云云，云云云`;
      // Every line that holds a mark also holds the other text.
      staysNatural(line, { spacing });
    }
  }
});

test('a combining mark in a run of its own after a digit keeps the line natural', () => {
  // The word on the first line keeps the digit and its mark in the Latin face.
  const second = (mark: string, control?: string) =>
    texts(
      lay(['云云云云AB ', '1', ...(mark ? [mark] : []), '云云，云云云云'], 100, {
        control,
        gaps: false,
      })
    )[1];
  expect(second('')).toBe('1云云，云云云');
  expect(second('', 'doNotCompress')).toBe('1云云，云云');
  expect(second('\u0301')).toBe('1\u0301云云，云云');
});

test('marks that face only digits or ASCII parentheses keep their advances', () => {
  for (const spacing of [-4, 4]) {
    staysNatural('云云云，12云云云云', { spacing });
    staysNatural('云云云12（34云云', { spacing });
    staysNatural('云云云，(云云云云', { spacing });
  }
});

test('unqualified faces, scaling, and missing ink keep a tracked line natural', () => {
  const text = '12云云，云云云云';
  expect(compressedWidths(text)).not.toEqual([]);
  const measures: TextMeasurer[] = [
    { ...measurer, hasResolvedFont: () => false },
    { ...measurer, inkBounds: undefined },
    // Ink that fills the advance leaves no blank side to give.
    { ...measurer, inkBounds: (_, style) => ({ left: 0, right: style.fontSizePt * 1.1 }) },
  ];
  for (const measure of measures) expect(compressedWidths(text, { measure })).toEqual([]);
  expect(compressedWidths(text, { runProps: '<w:strike/>' })).toEqual([]);
  expect(compressedWidths(text, { runProps: '<w:w w:val="90"/>' })).toEqual([]);
});

test('kana keep their advances on a tracked line with digits', () => {
  const kana = 'かかかかかかか、かかか';
  // Whether the kana setting changes a line that punctuation compression alone leaves as it is.
  const kanaFits = (text: string, spacing: number) => {
    for (let width = 100; width <= 200; width += 2) {
      const [withKana, without] = ['compressPunctuationAndJapaneseKana', 'compressPunctuation'].map(
        (control) => geometry(lay(text, width, { spacing, control }))
      );
      if (!Bun.deepEquals(withKana, without)) return true;
    }
    return false;
  };
  expect(kanaFits(kana, 4)).toBe(true);
  expect(kanaFits('12' + kana, 0)).toBe(true);
  for (const spacing of [-4, 4]) expect(kanaFits('12' + kana, spacing)).toBe(false);
});
