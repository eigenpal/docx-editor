// A Simplified Chinese character after spaces joins a line by compressing the punctuation before
// it (`w:characterSpacingControl`, CT_CharacterSpacing, ECMA-376 Part 1 §17.15.1.18). Each U+0020
// is half an em wide here (`w:balanceSingleByteDoubleByteWidth`, CT_OnOff, §17.15.3.3).
// `w:kinsoku` (CT_OnOff, §17.3.1.16) keeps the mark after the character with it, and
// `w:overflowPunct` (CT_OnOff, §17.3.1.21) lets that mark hang. The expected widths and
// positions are measurements at 16 pt.
import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/index.ts';
import { NO_THEME_FONTS } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ems = (text: string) =>
  [...text].reduce((sum, char) => sum + (char === ' ' ? 0.278 : char < '\u2000' ? 0.556 : 1), 0);
const measurer: TextMeasurer = {
  measure: (text, style) => ems(text) * style.fontSizePt + text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds(text, { fontSizePt }) {
    if (!text.trim()) return undefined;
    const [left, right] = '，。、'.includes(text) ? [0.08, 0.34] : [0.05, 0.95];
    return { left: left * fontSizePt, right: right * fontSizePt };
  },
  textOutline: (text, { fontSizePt }) => ({
    path: null,
    ink: { left: 0, right: ems(text) * fontSizePt, top: -10, bottom: 2 },
  }),
};
function part(xml: string) {
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part;
}
interface Run {
  readonly text: string;
  readonly size?: number;
  readonly props?: string;
}
interface Options {
  readonly mode?: number;
  readonly hang?: boolean;
  readonly jc?: string;
  readonly lang?: string;
  readonly control?: string;
  readonly compat?: string;
}
const BALANCED = '<w:balanceSingleByteDoubleByteWidth/>';
function lay(content: string | readonly Run[], width: number, options: Options = {}) {
  const { mode = 15, hang = true, jc = 'both', lang = 'zh-CN', compat = BALANCED } = options;
  const runs = typeof content === 'string' ? [{ text: content }] : content;
  const xml = runs.map(
    ({ text, size = 16, props = '' }: Run) =>
      '<w:r><w:rPr><w:rFonts w:hint="eastAsia" w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
      `${props}<w:sz w:val="${size * 2}"/><w:lang w:eastAsia="${lang}"/></w:rPr>` +
      `<w:t xml:space="preserve">${text}</w:t></w:r>`
  );
  const source = part(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:kinsoku/><w:overflowPunct w:val="${hang ? 1 : 0}"/>` +
      `<w:jc w:val="${jc}"/></w:pPr>${xml.join('')}</w:p></w:body></w:document>`
  );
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
            `<w:compat>${compat}<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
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
  const all = runs.map(({ text }) => text).join('');
  for (const span of lines.flatMap((line) => line.spans))
    expect(span.text).toBe(all.slice(span.range.start, span.range.end));
  return lines;
}
type Line = ReturnType<typeof lay>[number];
const textOf = (line: Line) => line.spans.map((span) => span.text).join('');
/** Every character of a line, with its x position; no span mixes advances here. */
function places(line: Line) {
  const origin = line.spans[0]!.box.x;
  return line.spans.flatMap((span) =>
    [...span.text].map((char, index) => ({
      char,
      width: span.box.width / span.text.length,
      x: span.box.x - origin + (index * span.box.width) / span.text.length,
    }))
  );
}
const SPACES = '   ';
/** Three commas before the spaces: 24 pt of capacity. */
const LEAD = '草木草木草木，竹田，竹田，竹田';
const MARKED = `${LEAD}${SPACES}秋，`;
const PLAIN = `${LEAD}${SPACES}秋`;
/** Whether the first line at `width` ends with `text`. */
const joins = (text: string, width: number, options?: Options, rest = '荷雪') =>
  textOf(lay(text + rest, width, options)[0]!) === text;
/** The group joins the line at `fits`, and starts the next line at `wraps`. */
function threshold(text: string, fits: number, wraps: number, options?: Options, rest?: string) {
  expect({ width: fits, joins: joins(text, fits, options, rest) }).toEqual({
    width: fits,
    joins: true,
  });
  expect({ width: wraps, joins: joins(text, wraps, options, rest) }).toEqual({
    width: wraps,
    joins: false,
  });
}
const MODES = [12, 15];

test.each(MODES)('spaces count as room for the character after them (mode %p)', (mode) => {
  // The character ends at 280 pt, and the commas give 24 pt.
  threshold(MARKED, 256, 255, { mode });
  threshold(PLAIN, 256, 255, { mode }, '河荷雪');
  // Without a hang, the final comma still gives its blank half.
  threshold(MARKED, 264, 263, { mode, hang: false });
});

test.each(MODES)('the number of marks and spaces moves the threshold (mode %p)', (mode) => {
  // No mark before the spaces: only the final comma passes the margin.
  threshold(`草木草木草木竹田竹田竹田${SPACES}秋，`, 232, 231, { mode });
  threshold(`草木草木草木竹田，竹田竹田${SPACES}秋，`, 240, 239, { mode });
  // Five marks: the text before the spaces fills 272 pt, and mode 15 needs room to spare.
  const five = `草木，草木，草木，竹田，竹田，竹田${SPACES}秋，`;
  threshold(five, mode === 12 ? 272 : 276, mode === 12 ? 271 : 275, { mode });
  for (const spaces of [2, 4]) {
    const natural = 256 + spaces * 8;
    const text = `${LEAD}${' '.repeat(spaces)}秋，`;
    threshold(text, natural - 24, natural - 25, { mode });
  }
  // The text before eight spaces needs 8 pt more than the commas can give at 288 pt.
  threshold(`${LEAD}${' '.repeat(8)}秋，`, 296, 295, { mode });
});

test('a legacy mode has no expansion gate after spaces, and mode 15 does', () => {
  const text = `${LEAD} 秋，`;
  // The text before the space is 240 pt wide.
  threshold(text, 240, 239, { mode: 12 });
  threshold(text, 245, 243, { mode: 15 });
  threshold(`${LEAD} 秋`, 240, 239, { mode: 12 }, '河荷雪');
  threshold(`${LEAD} 秋`, 245, 243, { mode: 15 }, '河荷雪');
});

test.each(MODES)('the final mark stays inside before it hangs (mode %p)', (mode) => {
  for (const [width, character, mark, advance, interior] of [
    // The mark hangs: compression cannot keep its half inside.
    [256, 240, 256, 16, 8],
    // Its ink half stays inside.
    [264, 240, 256, 8, 8],
    [268, 244, 260, 8, 28 / 3],
    // The whole mark stays inside.
    [272, 240, 256, 16, 8],
    [280, 248, 264, 16, 32 / 3],
    // Its blank half alone absorbs the overflow.
    [288, 264, 280, 8, 16],
    [292, 264, 280, 12, 16],
    [296, 264, 280, 16, 16],
  ] as const) {
    const [line] = lay(`${MARKED}荷雪`, width, { mode });
    expect(textOf(line!)).toBe(MARKED);
    const all = places(line!);
    const commas = all.filter(({ char }) => char === '，');
    expect(all.find(({ char }) => char === '秋')!.x).toBeCloseTo(character, 6);
    expect(commas.at(-1)!.x).toBeCloseTo(mark, 6);
    expect(commas.at(-1)!.width).toBeCloseTo(advance, 6);
    for (const comma of commas.slice(0, -1)) expect(comma.width).toBeCloseTo(interior, 6);
    // Every space keeps its advance.
    for (const { char, width: space } of all) if (char === ' ') expect(space).toBeCloseTo(8, 6);
  }
});

test('without a hang the final mark gives its blank half first', () => {
  const [line] = lay(`${MARKED}荷雪`, 272, { hang: false });
  const commas = places(line!).filter(({ char }) => char === '，');
  expect(commas.map(({ width }) => +width.toFixed(4))).toEqual([10.6667, 10.6667, 10.6667, 8]);
});

test.each(MODES)('run boundaries in the gap and the group do not matter (mode %p)', (mode) => {
  const runs: Run[] = [
    { text: LEAD },
    { text: ' ', props: '<w:u w:val="single"/>' },
    { text: '  ', props: '<w:b/>' },
    { text: '秋' },
    { text: '，', props: '<w:i/>' },
    { text: '荷雪' },
  ];
  for (const width of [255, 256, 264, 272, 280, 288]) {
    const [split, whole] = [lay(runs, width, { mode }), lay(`${MARKED}荷雪`, width, { mode })];
    expect(split.map(textOf)).toEqual(whole.map(textOf));
    const expected = places(whole[0]!);
    for (const [index, place] of places(split[0]!).entries())
      expect(place.x).toBeCloseTo(expected[index]!.x, 6);
  }
});

test.each(MODES)('each mark gives half of its own size (mode %p)', (mode) => {
  // One 15 pt comma: 23.5 pt of capacity on a 295 pt line.
  const runs: Run[] = [
    { text: '草木草木草木，竹田' },
    { text: '，', size: 15 },
    { text: `竹田，竹田${SPACES}秋，荷雪` },
  ];
  const first = (width: number) => lay(runs, width, { mode })[0]!;
  expect(textOf(first(255.5))).toBe(MARKED);
  expect(textOf(first(255))).not.toBe(MARKED);
  const final = (width: number) => places(first(width)).findLast(({ char }) => char === '，')!;
  // Hanging, without its blank half, and whole.
  expect(final(263).x).toBeCloseTo(263, 6);
  expect(final(263.5).x).toBeCloseTo(255.5, 6);
  expect(final(271.5).x).toBeCloseTo(255.5, 6);
  expect(final(271.5).width).toBeCloseTo(16, 6);
});

test('text outside the measured case keeps its own rules', () => {
  // Each line would fit if the spaces before the character counted as room.
  const wraps = (text: string, options?: Options, width = 260) =>
    expect({ text, options, joins: joins(text, width, options) }).toEqual({
      text,
      options,
      joins: false,
    });
  expect(joins(MARKED, 260)).toBe(true);
  wraps(MARKED, { jc: 'left' });
  for (const mode of MODES) {
    wraps(MARKED, { mode, control: 'doNotCompress' });
    // `w:lang` `w:eastAsia` (CT_Language, §17.3.2.20) sets the language of the group.
    for (const lang of ['ko-KR', 'ja-JP', 'zh-TW']) wraps(MARKED, { mode, lang });
    // A kana after the spaces, and a line with kana or Latin text.
    wraps(`${LEAD}${SPACES}あ，`, { mode });
    wraps(`${LEAD.replace('草木', 'あい')}${SPACES}秋，`, { mode });
    wraps(`${LEAD.replace('草', 'ab')}${SPACES}秋，`, { mode });
    // An ideographic space, and spaces that keep their font advance.
    wraps(`${LEAD}\u3000秋，`, { mode }, 250);
    wraps(MARKED, { mode, compat: '' }, 250);
  }
});

test('a character with no spaces before it keeps the ordinary limits', () => {
  // A legacy mode limits it to half its advance; mode 15 gates it by the room before it.
  threshold(`${LEAD}秋`, 248, 247, { mode: 12 }, '河荷雪');
  threshold(`${LEAD}秋`, 243, 242, { mode: 15 }, '河荷雪');
});
