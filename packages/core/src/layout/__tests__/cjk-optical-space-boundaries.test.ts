// Punctuation compression (`w:characterSpacingControl`, CT_CharacterSpacing and
// ST_CharacterSpacing, ECMA-376 Part 1 §17.15.1.18 and §17.18.7) beside spaces that `w:t` keeps
// (CT_Text, §17.3.3.31). A full-width mark gives up its blank side next to U+0020 or U+3000, and
// every space keeps its advance. `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, §17.15.3.3)
// makes each U+0020 half an em wide here. The expected positions are measurements.
import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/index.ts';
import { BLANK_TEXT } from '../cjk-optical-cell.ts';
import { layoutDerivedSpacingStyleForEditing } from '../layout-derived-spacing.ts';
import { NO_THEME_FONTS } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Ink edges in ems.
const INK: Record<string, [number, number]> = {
  '：': [0.13, 0.23],
  '，': [0.08, 0.34],
  '。': [0.07, 0.38],
  '、': [0.1, 0.32],
  '）': [0.135, 0.372],
  '（': [0.662, 0.899],
};
const ems = (text: string) =>
  [...text].reduce((sum, char) => sum + (char === ' ' ? 0.278 : char < '\u2000' ? 0.556 : 1), 0);
const measurer: TextMeasurer = {
  measure: (text, style) => ems(text) * style.fontSizePt + text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds(text, style) {
    if (/^\s+$/u.test(text)) return undefined;
    const [left, right] = INK[text] ?? [0.05, 0.95];
    return { left: left * style.fontSizePt, right: right * style.fontSizePt };
  },
  textOutline(text, style) {
    // A space has no glyph to outline, so the fit never asks for one.
    expect(/^\s*$/u.test(text)).toBe(false);
    return {
      path: null,
      ink: { left: 0, right: ems(text) * style.fontSizePt, top: -10, bottom: 2 },
    };
  },
};
function part(xml: string) {
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part;
}
/** One run: its text, or a line break (`w:br`), with an optional size and run properties. */
interface Run {
  readonly text: string;
  readonly size?: number;
  readonly props?: string;
  readonly lang?: string;
}
interface Options {
  readonly size?: number;
  readonly jc?: string;
  readonly mode?: number;
  readonly control?: string;
  readonly balanced?: boolean;
  readonly hint?: boolean;
  readonly lang?: string;
  /** Puts the paragraph in a table cell as wide as the measure. */
  readonly cell?: boolean;
}
function lay(content: string | readonly (string | Run)[], width: number, options: Options = {}) {
  const { jc = 'both', mode = 15, balanced = true, lang = 'zh-CN' } = options;
  const runs = [content].flat().map((run): Run => (typeof run === 'string' ? { text: run } : run));
  const xml = runs.map(
    ({ text, size = options.size ?? 14, props = '', lang: language = lang }) =>
      `<w:r><w:rPr><w:rFonts ${options.hint ? 'w:hint="eastAsia" ' : ''}w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>` +
      `${props}<w:sz w:val="${size * 2}"/><w:lang w:eastAsia="${language}"/></w:rPr>` +
      `${text === '\n' ? '<w:br/>' : `<w:t xml:space="preserve">${text}</w:t>`}</w:r>`
  );
  const paragraph =
    `<w:p><w:pPr><w:overflowPunct w:val="0"/><w:jc w:val="${jc}"/></w:pPr>` +
    `${xml.join('')}</w:p>`;
  const twips = width * 20;
  const body = options.cell
    ? `<w:tbl><w:tblPr><w:tblW w:w="${twips}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="${twips}"/></w:tblGrid><w:tr><w:tc>` +
      `<w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl>`
    : paragraph;
  const source = part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  const before = serializeOoxmlPart(source);
  const lines = linesOf(
    layoutSemanticDocument(source, 0, {
      measurer,
      compatibilityMode: mode,
      styleCascade: buildStyleCascadeTable(
        part(
          `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
        ).root,
        { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
        part(
          `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="${options.control ?? 'compressPunctuation'}"/>` +
            `<w:compat>${balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : ''}<w:useFELayout/>` +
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
  const all = runs.map((run) => run.text).join('');
  for (const span of lines.flatMap((line) => line.spans))
    expect(span.text).toBe(all.slice(span.range.start, span.range.end));
  return lines;
}
type Lines = ReturnType<typeof lay>;
const texts = (lines: Lines) => lines.map((line) => line.spans.map((span) => span.text).join(''));
/** Every character's x position, with an unshortened advance inside a longer span. */
function places(line: Lines[number]) {
  const origin = line.spans[0]!.box.x;
  return line.spans.flatMap((span) => {
    const natural = [...span.text].map((char) => (char === ' ' ? 0.5 : 1));
    const total = natural.reduce((sum, value) => sum + value, 0);
    let x = span.box.x - origin;
    return [...span.text].map((char, index) => {
      const width = (span.box.width * natural[index]!) / total;
      const place = { char, x, width, shift: span.glyphOffsetPt ?? 0 };
      x += width;
      return place;
    });
  });
}
const at = (line: Lines[number], char: string) =>
  places(line).find((place) => place.char === char)!;
/** The spaces that are not half an em (U+0020) or one em (U+3000) wide. */
const changedSpaces = (line: Lines[number], size = 14) =>
  places(line).filter(
    ({ char, width }) =>
      (char === ' ' && Math.abs(width - size / 2) > 1e-6) ||
      (char === '\u3000' && Math.abs(width - size) > 1e-6)
  );
/** No mark on the line is shorter than its em. */
const natural = (lines: Lines) =>
  lines.every((line) => line.spans.every((span) => span.style.characterSpacingPt >= 0));

const LEAD = ' '.repeat(36);
const LINE = `${LEAD}山水天地：    竹  石  风`;
const WIDTH = 415.3;

test.each([
  ['both', 15],
  ['both', 14],
  ['left', 14],
  ['both', 11],
  ['left', 11],
])('a colon before spaces makes room for the last character (%s, mode %p)', (jc, mode) => {
  const fitted = lay(LINE, WIDTH, { jc, mode });
  expect(texts(fitted)).toEqual([LINE]);
  const line = fitted[0]!;
  expect(changedSpaces(line)).toEqual([]);
  expect(at(line, '山').x).toBeCloseTo(252, 6);
  expect(at(line, '：').x).toBeCloseTo(308, 6);
  expect(at(line, '：').width).toBeCloseTo(9.3, 6);
  expect(at(line, '竹').x - at(line, '：').x).toBeCloseTo(37.3, 6);
  for (const char of '山水天地竹石风') expect(at(line, char).width).toBeCloseTo(14, 6);
  expect(at(line, '风').x + 14).toBeCloseTo(WIDTH, 6);
});

test('a mark gives up at most half its advance, at every size', () => {
  const fitted = lay(LINE, 413);
  expect(texts(fitted)).toEqual([LINE]);
  expect(at(fitted[0]!, '：').width).toBeCloseTo(7, 6);
  expect(texts(lay(LINE, 412.5))).toEqual([LINE.slice(0, -1), '风']);
  const short = '山水天地：  竹石风';
  for (const [size, limit] of [
    [10, 5],
    [16, 8],
  ] as const) {
    const width = 9 * size - limit;
    const line = lay(short, width, { size });
    expect(texts(line)).toEqual([short]);
    expect(at(line[0]!, '：').width).toBeCloseTo(limit, 6);
    expect(changedSpaces(line[0]!, size)).toEqual([]);
    const wrapped = lay(short, width - 0.5, { size });
    expect(texts(wrapped)).toEqual([short.slice(0, -1), '风']);
    expect(natural(wrapped)).toBe(true);
  }
});

test.each([
  ['a colon', '：'],
  ['a comma', '，'],
  ['a full stop', '。'],
  ['a closing parenthesis', '）'],
  ['an ideographic comma', '、'],
])('%s compresses before U+0020 and U+3000', (_name, mark) => {
  for (const spaces of ['    ', '\u3000\u3000', ' \u3000 ']) {
    const text = LINE.replace('：    ', mark + spaces);
    const [line, ...rest] = lay(text, WIDTH);
    expect(rest).toEqual([]);
    expect(at(line!, mark).width).toBeCloseTo(9.3, 6);
    expect(at(line!, mark).shift).toBe(0);
    expect(at(line!, '竹').x - at(line!, mark).x).toBeCloseTo(37.3, 6);
    expect(changedSpaces(line!)).toEqual([]);
  }
});

test('an opening mark after spaces gives up its left side and moves its ink', () => {
  for (const spaces of ['    ', '\u3000\u3000']) {
    const text = `${LEAD}山水天地${spaces}（竹  石  风`;
    const [line, ...rest] = lay(text, WIDTH);
    expect(rest).toEqual([]);
    const mark = at(line!, '（');
    expect(mark.width).toBeCloseTo(9.3, 6);
    expect(mark.shift).toBeCloseTo(-4.7, 6);
    // The ink of the mark sits 79.3 pt after `山` instead of 84 pt.
    expect(mark.x + mark.shift - at(line!, '山').x).toBeCloseTo(79.3, 6);
    expect(at(line!, '竹').x - (mark.x + mark.shift)).toBeCloseTo(14, 6);
    expect(changedSpaces(line!)).toEqual([]);
  }
});

test('marks on both sides of the spaces share the deficit', () => {
  const text = '山水天地：  （竹石风';
  const [line, ...rest] = lay(text, 132);
  expect(rest).toEqual([]);
  expect(at(line!, '：').width).toBeCloseTo(10, 6);
  expect(at(line!, '（').width).toBeCloseTo(10, 6);
  expect(changedSpaces(line!)).toEqual([]);
});

test('run boundaries, font hints, leading spaces and one space do not change the fit', () => {
  const whole = places(lay(LINE, WIDTH)[0]!);
  const split = lay([LEAD, '山水天地：', '  ', '  ', '竹  ', '石  风'], WIDTH);
  const hinted = lay(LINE, WIDTH, { hint: true });
  for (const [index, place] of whole.entries())
    for (const other of [split, hinted]) {
      expect(places(other[0]!)[index]!.x).toBeCloseTo(place.x, 6);
      expect(places(other[0]!)[index]!.width).toBeCloseTo(place.width, 6);
    }
  const bare = lay(LINE.trimStart(), WIDTH - 252);
  expect(texts(bare)).toEqual([LINE.trimStart()]);
  expect(at(bare[0]!, '：').width).toBeCloseTo(9.3, 6);
  const single = lay('山水天地： 竹 石 风', 130);
  expect(texts(single)).toEqual(['山水天地： 竹 石 风']);
  expect(at(single[0]!, '：').width).toBeCloseTo(11, 6);
  expect(changedSpaces(single[0]!)).toEqual([]);
});

test('spaces without balanced widths keep their font advance', () => {
  const [line, ...rest] = lay('山水天地：    竹  石  风', 140, { balanced: false });
  expect(rest).toEqual([]);
  const spaces = line!.spans.filter((span) => /^ +$/u.test(span.text));
  expect(spaces.length).toBeGreaterThan(0);
  for (const span of spaces) expect(span.box.width).toBeCloseTo(span.text.length * 0.278 * 14, 6);
  expect(at(line!, '风').x + 14).toBeCloseTo(140, 6);
});

// `w:u` (CT_Underline, §17.3.2.40) on the spaces draws a blank to fill in.
const UNDERLINE = '<w:u w:val="single"/>';
test('marks of different sizes beside underlined spaces and a line break share the deficit', () => {
  const runs: Run[] = [
    { text: '山水', size: 16 },
    { text: '    ', size: 16, props: UNDERLINE },
    { text: '，天地', size: 16 },
    { text: '：', size: 15 },
    { text: '    ', size: 15, props: UNDERLINE },
    { text: '竹石，', size: 16 },
    { text: '\n' },
    { text: '风', size: 16 },
  ];
  // The first line is 205 pt wide.
  const [line, next] = lay(runs, 196);
  expect(texts([line!, next!])).toEqual(['山水    ，天地：    竹石，\n', '风']);
  const marks = places(line!).filter(({ char }) => char === '，' || char === '：');
  expect(marks.map(({ width }) => width < 15)).toEqual([false, true, true]);
  const saved = marks[0]!.width + marks[1]!.width + marks[2]!.width;
  expect(16 + 15 + 16 - saved).toBeCloseTo(9, 6);
  expect(marks[2]!.width).toBeGreaterThanOrEqual(8 - 1e-6);
  const underlined = line!.spans.filter((span) => span.style.underline);
  expect(underlined.map((span) => span.text).join('')).toBe(' '.repeat(8));
  expect(underlined.reduce((sum, span) => sum + span.box.width, 0)).toBeCloseTo(62, 6);
});

const SHORT = '山水天地：  竹石风';
const wraps = (lines: Lines, text = SHORT) => {
  expect(texts(lines)).toEqual([text.slice(0, -1), '风']);
  expect(natural(lines)).toBe(true);
};
test('disabled compression and left-aligned text in mode 15 keep every mark whole', () => {
  // The same line fits while compression applies.
  expect(texts(lay(SHORT, 122))).toEqual([SHORT]);
  wraps(lay(SHORT, 122, { control: 'doNotCompress' }));
  wraps(lay(LINE, WIDTH, { control: 'doNotCompress' }), LINE);
  wraps(lay(SHORT, 122, { jc: 'left' }));
  wraps(lay(LINE, WIDTH, { jc: 'left' }), LINE);
});

test('a legacy mode keeps a Korean mark whole beside spaces', () => {
  // `w:lang` `w:eastAsia` (CT_Language, §17.3.2.20) sets the language of the mark.
  expect(texts(lay(SHORT, 122, { mode: 14 }))).toEqual([SHORT]);
  wraps(lay(SHORT, 122, { mode: 14, lang: 'ko-KR' }));
});

// `w:lang` `w:eastAsia` (CT_Language, §17.3.2.20) on every run, `w:jc` `both` (CT_Jc, §17.3.1.13).
const splitRuns = (mark: string, gap: string, rest = '竹  石  风') =>
  ['山水天地', mark, gap, rest].filter(Boolean);
const emsOf = (text: string) =>
  [...text].reduce((sum, char) => sum + (char === ' ' ? 0.5 : 1), 0) * 14;

test('with balanced widths, a justified Korean line fits only at its natural width', () => {
  const cases = [
    ...['', ' ', '    ', '\u3000\u3000'].map((gap) => splitRuns('。', gap)),
    ...['：', '，', '、', '）'].map((mark) => splitRuns(mark, '    ')),
    splitRuns('。', '', '竹石风'),
    ['山水天地', '    ', '（', '竹  石  风'],
  ];
  for (const base of cases)
    for (const runs of [base, [LEAD, ...base]])
      for (const mode of [14, 15])
        for (const hint of [false, true]) {
          const text = runs.join('');
          const width = emsOf(text);
          const options = { mode, hint, lang: 'ko-KR' };
          const fitted = lay(runs, width, options);
          expect(texts(fitted)).toEqual([text]);
          expect(natural(fitted)).toBe(true);
          for (const short of [0.5, 7]) wraps(lay(runs, width - short, options), text);
        }
});

test('Chinese, Japanese, and unbalanced Korean lines still compress in mode 15', () => {
  const runs = splitRuns('。', '    ');
  const text = runs.join('');
  for (const lang of ['zh-CN', 'zh-TW', 'ja-JP']) {
    const [line, ...rest] = lay(runs, emsOf(text) - 7, { lang });
    expect(rest).toEqual([]);
    expect(at(line!, '。').width).toBeCloseTo(7, 6);
    wraps(lay(runs, emsOf(text) - 7.5, { lang }), text);
  }
  const tight = splitRuns('。', '', '竹石风');
  expect(texts(lay(tight, 8 * 14 - 7, { lang: 'ko-KR', balanced: false }))).toEqual([
    tight.join(''),
  ]);
});

// The languages of the four runs, in order: K is `ko-KR` and Z is `zh-CN`. The second run holds
// the mark. The control is ST_CharacterSpacing (§17.18.7).
test.each([
  ...['KKKK', 'KKKZ', 'KKZK', 'ZKKK', 'ZKZZ'].map((order) => [order, false] as const),
  ...['KZKK', 'KZZZ', 'ZZKZ', 'ZZZK', 'ZZZZ'].map((order) => [order, true] as const),
])('with balanced widths, the language of the mark decides its fit (%s)', (order, gives) => {
  const text = splitRuns('。', '    ').join('');
  const runs = splitRuns('。', '    ').map((run, index) => ({
    text: run,
    lang: order[index] === 'K' ? 'ko-KR' : 'zh-CN',
  }));
  const uniform = new Set(order).size === 1;
  for (const control of [
    'compressPunctuation',
    ...(uniform ? ['compressPunctuationAndJapaneseKana'] : []),
  ])
    for (const mode of [14, 15]) {
      const layShort = (short: number) =>
        lay(runs, emsOf(text) - short, { mode, control, hint: true });
      const whole = layShort(0);
      expect(texts(whole)).toEqual([text]);
      expect(natural(whole)).toBe(true);
      if (gives) {
        const [line, ...rest] = layShort(7);
        expect(rest).toEqual([]);
        expect(at(line!, '。').width).toBeCloseTo(7, 6);
        expect(changedSpaces(line!)).toEqual([]);
        wraps(layShort(7.5), text);
      } else for (const short of [0.5, 7]) wraps(layShort(short), text);
    }
});

// Expected positions on nonfinal lines, at 14 pt with 7 pt spaces.
test.each([14, 15])(
  'with balanced widths, a justified Korean line stretches only its spaces (mode %p)',
  (mode) => {
    const options = { mode, lang: 'ko-KR' };
    const joined = splitRuns('。', '', '竹石风');
    const [solid] = lay(joined, 111.75, options);
    expect(texts([solid!])).toEqual(['山水天地。竹石']);
    for (const [index, { x }] of places(solid!).entries()) expect(x).toBeCloseTo(index * 14, 6);

    const spaced = splitRuns('。', '    ');
    // The slack goes in equal parts to the six spaces between the characters.
    for (const [width, bamboo] of [
      [167.75, 116.5],
      [164, 114],
      [161, 112],
    ] as const)
      for (const [runs, start] of [
        [spaced, 0],
        [[spaced.join('')], 0],
        [[LEAD, ...spaced], 252],
      ] as const)
        for (const variant of [{}, { hint: true }, { cell: true }]) {
          const [line] = lay(runs, start + width, { ...options, ...variant });
          expect(texts([line!])).toEqual([runs.join('').slice(0, -1)]);
          for (const [index, char] of [...'山水天地。'].entries())
            expect(at(line!, char).x).toBeCloseTo(start + index * 14, 6);
          expect(at(line!, '竹').x).toBeCloseTo(start + bamboo, 6);
          expect(at(line!, '石').x).toBeCloseTo(start + width - 14, 6);
        }
  }
);

// Too narrow for the last character, with or without compression.
test.each([
  ['Chinese', { lang: 'zh-CN' }, 'KKKK'],
  ['Japanese', { lang: 'ja-JP' }, 'KKKK'],
  ['mixed-language', { lang: 'ko-KR' }, 'KKZ'],
  ['unbalanced Korean', { lang: 'ko-KR', balanced: false }, 'KKKK'],
  ['distributed Korean', { lang: 'ko-KR', jc: 'distribute' }, 'KKKK'],
] as const)('a %s line still opens gaps between ideographs', (_name, options, order) => {
  const runs = splitRuns('。', '', '竹石风').map((text, index) =>
    order[index] === 'Z' ? { text, lang: 'zh-CN' } : text
  );
  const [line] = lay(runs, 104.5, options);
  expect(texts([line!])).toEqual(['山水天地。竹石']);
  for (const [index, { x }] of places(line!).entries())
    expect(x).toBeCloseTo(index * (14 + 6.5 / 6), 6);
});

test('with balanced widths, a legacy mode keeps a mark after Hangul whole', () => {
  const text = '가水天地。    竹  石  风';
  wraps(lay(text, emsOf(text) - 7, { mode: 14 }), text);
});

test('a line that fits naturally keeps its marks whole', () => {
  const lines = lay(SHORT, 126);
  expect(texts(lines)).toEqual([SHORT]);
  expect(natural(lines)).toBe(true);
});

test('only U+0020 and U+3000 count as spaces', () => {
  for (const text of [' ', '   ', '\u3000', ' \u3000 ']) expect(BLANK_TEXT.test(text)).toBe(true);
  for (const text of [
    '',
    '\t',
    '\n',
    '\v',
    '\u00ad',
    '\u00a0',
    '\u200b',
    '\u202f',
    '\ufeff',
    ' \t',
    ' \u00a0',
    ' 山',
  ])
    expect(BLANK_TEXT.test(text)).toBe(false);
  for (const [blank, width] of [
    ['\u00a0', 0.556],
    ['\u2002', 1],
    ['\u2009', 1],
  ] as const) {
    const text = SHORT.replace('  ', blank);
    // Four points short of the natural width.
    const lines = lay(text, (8 + width) * 14 - 4);
    expect(texts(lines).length).toBe(2);
    expect(natural(lines)).toBe(true);
  }
});

test('marks with a line of their own and spaces with authored spacing do not compress', () => {
  // `w:strike` and `w:dstrike` (CT_OnOff, §17.3.2.37 and §17.3.2.9) also cross the mark.
  for (const props of [UNDERLINE, '<w:strike/>', '<w:dstrike/>'])
    wraps(lay(['山水天地', { text: '：', props }, '  竹石风'], 122));
  // `w:spacing` (CT_SignedTwipsMeasure, §17.3.2.35) of 0.2 pt on the two spaces.
  const spacing = '<w:spacing w:val="4"/>';
  const lines = lay(['山水天地：', { text: '  ', props: spacing }, '竹石风'], 122);
  expect(texts(lines)).toEqual([SHORT.slice(0, -1), '风']);
  for (const span of lines.flatMap((line) => line.spans))
    if (span.text.trim())
      expect(layoutDerivedSpacingStyleForEditing(span.style).characterSpacingPt).toBe(0);
  expect(at(lines[0]!, '：').width).toBeCloseTo(14, 6);
});

test('a highlighted mark keeps its ink inside its own band beside spaces', () => {
  // `w:highlight` (CT_Highlight, §17.3.2.15) fills the fitted box.
  const props = '<w:highlight w:val="yellow"/>';
  for (const [text, mark] of [
    [SHORT, '：'],
    ['山水天地  （竹石风', '（'],
  ] as const) {
    const [line, ...rest] = lay([{ text, props }], 122);
    expect(rest).toEqual([]);
    const { width, shift } = at(line!, mark);
    const [left, right] = INK[mark]!;
    expect(width).toBeCloseTo(10, 6);
    expect(left * 14 + shift).toBeGreaterThanOrEqual(0);
    expect(right * 14 + shift).toBeLessThanOrEqual(width);
    expect(changedSpaces(line!)).toEqual([]);
  }
});
