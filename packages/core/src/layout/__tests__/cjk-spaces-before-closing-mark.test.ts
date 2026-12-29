// Spaces between East Asian text and a full-width closing mark take room on the line.
// `w:kinsoku` (CT_OnOff, ECMA-376 Part 1 §17.3.1.16) keeps the mark off a line start, so the
// character, the U+0020 text (`w:t`, CT_Text, §17.3.3.31), and the mark move together, and the
// mark hangs (`w:overflowPunct`, CT_OnOff, §17.3.1.21) only after spaces that fit. Each space is
// half an em here (`w:balanceSingleByteDoubleByteWidth`, CT_OnOff, §17.15.3.3).
import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlNode } from '../../store/index.ts';
import { anchorLineStartsByModelOffset } from '../anchor-line-probe.ts';
import { cjkParagraphBreaks } from '../cjk-paragraph-breaks.ts';
import { DEFAULT_CJK_TYPOGRAPHY } from '../cjk-typography.ts';
import { DEFAULT_RUN_STYLE, NO_THEME_FONTS } from '../run-style.ts';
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
    const [left, right] = '，。、：'.includes(text) ? [0.08, 0.34] : [0.05, 0.95];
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
/** The id of the first paragraph in document order. */
function firstParagraphId(node: OoxmlNode): string | undefined {
  if (node.kind === 'paragraph') return node.id;
  if (node.kind === 'textValue') return undefined;
  for (const child of node.children) {
    const id = firstParagraphId(child);
    if (id) return id;
  }
  return undefined;
}
interface Run {
  readonly text: string;
  readonly size?: number;
  readonly props?: string;
}
interface Options {
  readonly mode?: number;
  readonly kinsoku?: boolean;
  readonly lang?: string;
  readonly control?: string;
  readonly jc?: string;
  /** Puts the paragraph in a table cell as wide as the measure, with exact 12 pt lines. */
  readonly cell?: boolean;
}
const UNDERLINE = '<w:u w:val="single"/>';
/** The lines of one paragraph, justified by default, on a measure of `width` pt. */
function linesAt(runs: readonly Run[], width: number, options: Options = {}) {
  const { mode = 15, kinsoku = true, lang = 'zh-CN', control = 'compressPunctuation' } = options;
  const xml = runs.map(
    ({ text, size = 16, props = '' }) =>
      '<w:r><w:rPr><w:rFonts w:hint="eastAsia" w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
      `${props}<w:sz w:val="${size * 2}"/><w:lang w:eastAsia="${lang}"/></w:rPr>` +
      `<w:t xml:space="preserve">${text}</w:t></w:r>`
  );
  const paragraph =
    `<w:p><w:pPr><w:kinsoku w:val="${kinsoku ? 1 : 0}"/><w:overflowPunct/>` +
    `${options.cell ? '<w:spacing w:line="240" w:lineRule="exact"/>' : ''}` +
    `<w:jc w:val="${options.jc ?? 'both'}"/></w:pPr>${xml.join('')}</w:p>`;
  const twips = Math.round(width * 20);
  const body = options.cell
    ? `<w:tbl><w:tblPr><w:tblW w:w="${twips}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      `<w:tblGrid><w:gridCol w:w="${twips}"/></w:tblGrid><w:tr><w:tc>` +
      `<w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl>`
    : paragraph;
  const source = part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  const before = serializeOoxmlPart(source);
  const laidOut = linesOf(
    layoutSemanticDocument(source, 0, {
      measurer,
      compatibilityMode: mode,
      styleCascade: buildStyleCascadeTable(
        part(
          `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
        ).root,
        { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
        part(
          `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="${control}"/>` +
            '<w:compat><w:balanceSingleByteDoubleByteWidth/><w:compatSetting w:name="compatibilityMode" ' +
            `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
        ).root
      ),
      geometry: {
        width: width + 20,
        height: 800,
        margin: { top: 10, bottom: 10, left: 10, right: 10 },
      },
    })
  );
  // Layout never changes the document, and every character keeps its place in the text.
  expect(serializeOoxmlPart(source)).toBe(before);
  // Reading adds an empty paragraph after a table (`w:tbl`, CT_Tbl, §17.4.37) that ends the
  // body. Its one line is not part of this paragraph; an empty line of this paragraph is.
  const paragraphId = firstParagraphId(source.root);
  const lines = laidOut.filter(({ range }) => range.paragraphId === paragraphId);
  expect(laidOut.length - lines.length).toBe(options.cell ? 1 : 0);
  const all = runs.map(({ text }) => text).join('');
  expect(lines.map(textOf).join('')).toBe(all);
  for (const span of lines.flatMap((line) => line.spans))
    expect(span.text).toBe(all.slice(span.range.start, span.range.end));
  return lines;
}
type Line = ReturnType<typeof linesOf>[number];
const textOf = (line: Line) => line.spans.map((span) => span.text).join('');
const lay = (runs: readonly Run[], width: number, options?: Options): string[] =>
  linesAt(runs, width, options).map(textOf);
const HEAD = '山水天地竹林';
const TAIL = '河流星月风';
const sample = (spaces: number, mark = '，'): Run[] => [
  { text: HEAD },
  { text: ' '.repeat(spaces), props: UNDERLINE },
  { text: mark + TAIL },
];
/** Characters per line, without spaces. */
const counts = (lines: readonly string[]) =>
  lines.map((text) => [...text.replaceAll(' ', '')].length);
/** Six characters and `halves` half-ems. */
const measure = (halves: number) => 96 + halves * 8;
const MODES = [12, 15];

test.each(MODES)('the mark waits until its spaces fit (mode %p)', (mode) => {
  for (const spaces of [1, 2, 4, 8]) {
    for (let halves = 0; halves < spaces; halves++) {
      const [first, second] = lay(sample(spaces), measure(halves), { mode });
      expect({ spaces, halves, first }).toEqual({ spaces, halves, first: '山水天地竹' });
      expect(second!.startsWith(`林${' '.repeat(spaces)}，`)).toBe(true);
    }
    const [first] = lay(sample(spaces), measure(spaces), { mode });
    expect({ spaces, first }).toEqual({ spaces, first: `${HEAD}${' '.repeat(spaces)}，` });
  }
});

test.each(MODES)('every line follows from the moved group (mode %p)', (mode) => {
  const lines = (halves: number) => counts(lay(sample(4), measure(halves), { mode }));
  expect(lines(0)).toEqual([5, 4, 3]);
  expect(lines(1)).toEqual([5, 5, 2]);
  expect(lines(3)).toEqual([5, 6, 1]);
  expect(lines(4)).toEqual([7, 5]);
  expect(lines(7)).toEqual([8, 4]);
});

test.each(MODES)('each mark and language keeps the group (mode %p)', (mode) => {
  for (const lang of ['zh-CN', 'zh-TW', 'ja-JP'])
    for (const mark of ['，', '。', '、'])
      for (const control of ['compressPunctuation', 'doNotCompress']) {
        const first = (halves: number) =>
          lay(sample(4, mark), measure(halves), { mode, lang, control })[0];
        const context = { lang, mark, control };
        expect({ ...context, first: first(3) }).toEqual({ ...context, first: '山水天地竹' });
        expect({ ...context, first: first(4) }).toEqual({
          ...context,
          first: `${HEAD}    ${mark}`,
        });
      }
});

test.each(MODES)('run boundaries do not change the lines (mode %p)', (mode) => {
  const whole: Run[] = [{ text: `${HEAD}    ，${TAIL}` }];
  const split: Run[] = [
    { text: '山水天地竹' },
    { text: '林' },
    { text: ' ', props: UNDERLINE },
    { text: '  ' },
    { text: ' ', props: UNDERLINE },
    { text: '，' },
    { text: TAIL },
  ];
  for (let halves = 0; halves <= 7; halves++) {
    const expected = lay(sample(4), measure(halves), { mode });
    expect(lay(whole, measure(halves), { mode })).toEqual(expected);
    expect(lay(split, measure(halves), { mode })).toEqual(expected);
  }
});

test.each(MODES)('each space counts at its own size (mode %p)', (mode) => {
  // Two spaces of 6 pt and two of 8 pt.
  const runs: Run[] = [
    { text: HEAD },
    { text: '  ', size: 12, props: UNDERLINE },
    { text: '  ', props: UNDERLINE },
    { text: `，${TAIL}` },
  ];
  expect(lay(runs, 96 + 27, { mode })[0]).toBe('山水天地竹');
  expect(lay(runs, 96 + 28, { mode })[0]).toBe(`${HEAD}    ，`);
});

test.each(MODES)('a mark does not hang after spaces wider than the line (mode %p)', (mode) => {
  // The group needs 9 em on a 6 em line: it opens a line, and its spaces end there.
  const [first, second, third] = lay(sample(16), measure(0), { mode });
  expect(first).toBe('山水天地竹');
  expect(second!.trimEnd()).toBe('林');
  expect(third!.trimStart().startsWith('，')).toBe(true);
});

test.each(MODES)('without kinsoku the mark opens the next line (mode %p)', (mode) => {
  // The spaces may end the line, so the character before them stays.
  for (const halves of [0, 1, 3])
    expect(counts(lay(sample(4), measure(halves), { mode, kinsoku: false }))).toEqual([6, 6]);
});

test.each(MODES)('spaces before ordinary text still trail the line (mode %p)', (mode) => {
  const first = (runs: readonly Run[], lang = 'zh-CN') =>
    lay(runs, measure(0), { mode, lang })[0]!.trimEnd();
  for (const next of ['河', '「']) expect(first(sample(4, next))).toBe(HEAD);
  // Korean text keeps its word rules.
  expect(
    first([{ text: '가나다라마바' }, { text: '    ' }, { text: '，사아자' }], 'ko-KR')
  ).toMatch(/^가나다라마바/u);
});

// A line that needs `w:characterSpacingControl` (CT_CharacterSpacing, §17.15.1.18) to hold the
// group: a symbol, a space, and 32 full-width characters with three marks, then 12 spaces and a
// final mark. At 10.5 pt it is 425.25 pt wide, 14.85 pt more than the measure.
const CLAUSE = '山水天地竹林：河流星月风云，山水天地竹林河流星月风。山水天地竹林';
const GAP = ' '.repeat(12);
const FULL = `□ ${CLAUSE}${GAP}。`;
const MEASURE = 410.4;
const LEGACY_LEFT = { mode: 14, jc: 'left' } as const;
const sized = (...runs: (string | Run)[]): Run[] =>
  runs.map((run) => ({ size: 10.5, ...(typeof run === 'string' ? { text: run } : run) }));
const SPLIT = sized(
  '□ ',
  CLAUSE,
  { text: ' ', props: UNDERLINE },
  { text: GAP.slice(1), props: UNDERLINE },
  '。'
);
/** Every character of a line, with its x position; no span mixes advances here. */
const places = (line: Line) =>
  line.spans.flatMap((span) =>
    [...span.text].map((char, index) => {
      const width = span.box.width / span.text.length;
      return { char, width, x: span.box.x - line.spans[0]!.box.x + index * width };
    })
  );
const marksOf = (line: Line) => places(line).filter(({ char }) => '：，。'.includes(char));
/** The group moves whole: its character, its spaces, and its mark. Every mark stays natural. */
function movesWhole(runs: readonly Run[], width: number, options: Options) {
  const all = runs.map(({ text }) => text).join('');
  const cut = all.length - GAP.length - 2;
  const lines = linesAt(runs, width, options);
  expect(lines.map(textOf)).toEqual([all.slice(0, cut), all.slice(cut)]);
  for (const { width: advance } of lines.flatMap(marksOf)) expect(advance).toBeCloseTo(10.5, 6);
}

test.each([
  ['spaces and mark in their own runs', SPLIT],
  ['one run', sized(FULL)],
  [
    'a run boundary at every part of the group',
    sized('□', ' ', CLAUSE.slice(0, -1), CLAUSE.slice(-1), GAP.slice(5), GAP.slice(-5), '。'),
  ],
  ['spaces in the runs beside them', sized(`□ ${CLAUSE}${GAP.slice(3)}`, '   。')],
])('earlier marks and the final mark make room for the spaces (%s)', (_name, runs) => {
  for (const mode of [12, 14])
    for (const cell of [false, true]) {
      const lines = linesAt(runs, MEASURE, { ...LEGACY_LEFT, mode, cell });
      expect(lines.map(textOf)).toEqual([FULL]);
      const all = places(lines[0]!);
      // The final mark gives its blank half inside the margin, and the others share the rest.
      const advances = marksOf(lines[0]!).map(({ width }) => width);
      for (const [index, advance] of [7.3, 7.3, 7.3, 5.25].entries())
        expect(advances[index]!).toBeCloseTo(advance, 6);
      for (const { char, width } of all) {
        if (char === ' ') expect(width).toBeCloseTo(5.25, 6);
        else if (!'：，。'.includes(char)) expect(width).toBeCloseTo(10.5, 6);
      }
      const final = all.length - 1;
      expect(all[final - 13]!.x).toBeCloseTo(331.65, 6);
      expect(all[final - 12]!.x).toBeCloseTo(342.15, 6);
      expect(all[final]!.x).toBeCloseTo(405.15, 6);
      expect(all[final]!.x + all[final]!.width).toBeCloseTo(MEASURE, 6);
    }
});

test('the group moves whole when the marks cannot make room for it', () => {
  // Without compression.
  movesWhole(SPLIT, MEASURE, { ...LEGACY_LEFT, control: 'doNotCompress' });
  // With no mark before the group, its own mark gives too little.
  movesWhole(
    SPLIT.map((run) => (run.text === CLAUSE ? { ...run, text: '山'.repeat(32) } : run)),
    MEASURE,
    LEGACY_LEFT
  );
  // Three halves and a whole hanging mark are 26.25 pt, less than the overflow.
  movesWhole(SPLIT, 398.5, LEGACY_LEFT);
});

test('a balanced space is not authored tracking', () => {
  // `w:spacing` (CT_SignedTwipsMeasure, §17.3.2.35) on the symbol keeps every mark whole.
  const [, ...rest] = SPLIT;
  movesWhole(
    sized({ text: '□', props: '<w:spacing w:val="2"/>' }, ' ', ...rest),
    MEASURE,
    LEGACY_LEFT
  );
});

test('only spaces between East Asian text and a full-width closing mark count', () => {
  const offsets = (text: string, kinsoku = true) => {
    const piece = { text, start: 0, end: text.length, props: [], style: DEFAULT_RUN_STYLE };
    const breaks = cjkParagraphBreaks([piece], { ...DEFAULT_CJK_TYPOGRAPHY, kinsoku });
    return Array.from({ length: text.length + 1 }, (_, offset) => offset).flatMap((offset) => {
      const kind = breaks?.spacesBeforeMark(piece, offset);
      return kind ? [`${offset}:${kind}`] : [];
    });
  };
  expect(offsets('竹林  ，河')).toEqual(['3:held', '4:held']);
  expect(offsets('竹林  ，河', false)).toEqual(['3:loose', '4:loose']);
  for (const text of [
    '竹林  河',
    '竹林  「河',
    '竹林  ,河',
    '竹林\u3000，河',
    '（  ）河',
    'ab  ，河',
    '바  ，河',
    '  ，河',
    '竹林  ',
  ])
    expect({ text, offsets: offsets(text) }).toEqual({ text, offsets: [] });
});

test('the anchor probe starts the line at the moved character, as placement does', () => {
  const text = `${HEAD}    ，${TAIL}`;
  const pieces = [{ text, start: 0, end: text.length, props: [], style: DEFAULT_RUN_STYLE }];
  // The line that holds the mark at offset 10. Every character, spaces too, is 10 pt wide.
  const lineOfMark = (available: number) =>
    anchorLineStartsByModelOffset({
      pieces,
      measurer: {
        measure: (value) => [...value].length * 10,
        lineMetrics: () => ({ height: 14, baseline: 11 }),
      },
      available,
      firstLineOffset: 0,
      anchorStarts: [10],
      equationLayoutOf: () => null,
      typography: DEFAULT_CJK_TYPOGRAPHY,
      cjkBreaks: cjkParagraphBreaks(pieces, DEFAULT_CJK_TYPOGRAPHY),
    }).get(10);
  expect(lineOfMark(90)).toBe(5);
  expect(lineOfMark(100)).toBe(0);
});
