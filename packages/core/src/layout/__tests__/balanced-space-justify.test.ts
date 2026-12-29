// With `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3) in a
// compatibility mode before 15, a justified or distributed line (`w:jc`, CT_Jc, §17.3.1.13;
// ST_Jc, §17.18.44) stretches a U+0020 between two East Asian characters as it does those
// characters: every boundary takes one equal step, also the ones before and between the spaces.
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { stretchBalancedCharacters } from '../balanced-space-characters.ts';
import { COMPAT_SETTING_URI } from '../compatibility/compatibility-profile.ts';
import { DEFAULT_RUN_STYLE, NO_THEME_FONTS } from '../run-style.ts';
import { caretAt } from '../semantic-interaction.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import {
  linesOf,
  type LineRecord,
  type StyleSpanRecord,
  type TextMeasurer,
} from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { loadBody, W } from './float-over-table-harness.ts';

/** East Asian characters are 1 em wide, letters 0.66 em, and a natural space 569/2048 em. */
const advanceEm = (character: string) =>
  character === ' ' ? 569 / 2048 : /[\u2e80-\uffff]/u.test(character) ? 1 : 0.66;
const measurer: TextMeasurer = {
  measure: (text, style) =>
    [...text].reduce(
      (sum, character) => sum + advanceEm(character) * style.fontSizePt + style.characterSpacingPt,
      0
    ),
  lineMetrics: () => ({ height: 20, baseline: 16 }),
  faceCovers: (text, style) => !/[\u2e80-\uffff]/u.test(text) || style.fontFamily === 'Test CJK',
};

interface Run {
  readonly text: string;
  readonly size?: number;
  readonly rPr?: string;
}
interface Options {
  readonly width?: number;
  readonly mode?: number;
  readonly balanced?: boolean;
  readonly jc?: string;
  readonly language?: string;
  readonly cell?: boolean;
}

const WIDTH = 442.2;
const SPACES = ' '.repeat(10);
/** Text that keeps `冬`, sixteen spaces and a comma together on the second line. */
const REST = `冬${' '.repeat(16)}，天河白云雪山草木风`;
/** The first line holds 31 characters on 330 pt: 10 spaces and a comma at 15 pt, the rest at 16. */
const RUNS: readonly Run[] = [
  { text: '东山' },
  { text: `${SPACES}，`, size: 15 },
  { text: '水南北林' },
  { text: SPACES },
  { text: `，春夏秋${REST}` },
];
const FIRST_LINE = `东山${SPACES}，水南北林${SPACES}，春夏秋`;
const HAN = '春夏秋冬天河白云雪山草木风';

function root(name: string, xml: string) {
  const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part.root;
}

function layout(
  runs: readonly Run[],
  {
    width = WIDTH,
    mode = 14,
    balanced = true,
    jc = 'both',
    language = 'zh-CN',
    cell = false,
  }: Options = {}
) {
  const twips = Math.round(width * 20);
  const content = runs
    .map(
      ({ text, size = 16, rPr = '' }) =>
        `<w:r><w:rPr>${rPr}<w:sz w:val="${size * 2}"/><w:lang w:eastAsia="${language}"/></w:rPr>` +
        `<w:t xml:space="preserve">${text}</w:t></w:r>`
    )
    .join('');
  const paragraph = `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr>${content}</w:p>`;
  const table =
    `<w:tbl><w:tblPr><w:tblW w:w="${twips}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="${twips}"/></w:tblGrid><w:tr><w:tc><w:tcPr>` +
    `<w:tcW w:w="${twips}" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl><w:p/>`;
  return layoutSemanticDocument(
    loadBody(
      (cell ? table : paragraph) +
        `<w:sectPr><w:pgSz w:w="${twips + 2000}" w:h="12000"/>` +
        '<w:pgMar w:left="1000" w:right="1000" w:top="1000" w:bottom="1000"/></w:sectPr>'
    ),
    1,
    {
      measurer,
      compatibilityMode: mode,
      styleCascade: buildStyleCascadeTable(
        root(
          '/word/styles.xml',
          `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
            '<w:rFonts w:ascii="Test CJK" w:hAnsi="Test CJK" w:eastAsia="Test CJK"/>' +
            '</w:rPr></w:rPrDefault></w:docDefaults></w:styles>'
        ),
        { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
        root(
          '/word/settings.xml',
          `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/>` +
            `<w:compat>${balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : ''}` +
            `<w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/>` +
            '</w:compat></w:settings>'
        )
      ),
    }
  );
}

const firstLine = (runs: readonly Run[], options?: Options): LineRecord =>
  linesOf(layout(runs, options))[0]! as LineRecord;
const textOf = (line: LineRecord) => line.spans.map((span) => span.text).join('');
/** The start of each visible character, from the first one. */
const origins = (line: LineRecord) => {
  const visible = line.spans.filter((span) => span.text.trim() !== '');
  return visible.map((span) => Number((span.box.x - visible[0]!.box.x).toFixed(4)));
};

/** The line without the spaces that hang after its last visible character. */
function content(line: LineRecord): readonly StyleSpanRecord[] {
  const last = line.spans.findLastIndex((span) => span.text.trim() !== '');
  return line.spans.slice(0, last + 1);
}

/** Every character is a span of its own, and one equal step opens at each boundary. */
function expectEqualSteps(line: LineRecord, width: number) {
  const spans = content(line);
  const advances = spans.map((span) => (span.text === ' ' ? 0.5 : 1) * span.style.fontSizePt);
  const step = (width - advances.reduce((sum, value) => sum + value, 0)) / (spans.length - 1);
  expect(step).toBeGreaterThan(0);
  let x = spans[0]!.box.x;
  spans.forEach((span, index) => {
    expect([...span.text]).toHaveLength(1);
    expect(span.box.width).toBeCloseTo(advances[index]!, 6);
    expect(span.box.x).toBeCloseTo(x, 6);
    x += advances[index]! + step;
  });
}

/** The gap in front of each sequence of spaces inside the line. */
function gapsBeforeSpaces(line: LineRecord): number[] {
  const spans = content(line);
  return spans.flatMap((span, index) => {
    const previous = spans[index - 1];
    if (!previous || !span.text.startsWith(' ') || previous.text.endsWith(' ')) return [];
    return [span.box.x - previous.box.x - previous.box.width];
  });
}
function expectNoGapBeforeSpaces(line: LineRecord, sequences: number) {
  const gaps = gapsBeforeSpaces(line);
  expect(gaps).toHaveLength(sequences);
  for (const gap of gaps) expect(gap).toBeCloseTo(0, 6);
}

describe('balanced spaces between East Asian characters', () => {
  test.each([12, 14])('mode %d gives all 30 boundaries of the line one step', (mode) => {
    const line = firstLine(RUNS, { mode });
    expect(textOf(line)).toBe(FIRST_LINE);
    // 112.2 pt of slack over 30 boundaries is 3.74 pt.
    expect(origins(line)).toEqual([
      0, 19.74, 151.88, 170.62, 190.36, 210.1, 229.84, 366.98, 386.72, 406.46, 426.2,
    ]);
    expectEqualSteps(line, WIDTH);
  });

  test.each([335, 352, 380, 416, 442.2, 454])(
    'the steps stay equal on a %d pt measure',
    (width) => {
      const line = firstLine(RUNS, { width });
      expect(textOf(line)).toBe(FIRST_LINE);
      expectEqualSteps(line, width);
    }
  );

  test('a distributed line takes the same steps', () => {
    const line = firstLine(RUNS, { jc: 'distribute' });
    expect(textOf(line)).toBe(FIRST_LINE);
    expect(origins(line)).toEqual(origins(firstLine(RUNS)));
    expectEqualSteps(line, WIDTH);
  });

  test('a table cell takes the same steps', () => {
    const line = firstLine(RUNS, { cell: true });
    expect(textOf(line)).toBe(FIRST_LINE);
    expect(origins(line)).toEqual(origins(firstLine(RUNS)));
  });

  test('one font size, an ideograph for the comma, underline and a font hint change nothing', () => {
    const oneSize = RUNS.map((run) => ({ ...run, size: 16 }));
    // 336 pt of text: 106.2 pt over 30 boundaries is 3.54 pt.
    expect(origins(firstLine(oneSize))[1]).toBeCloseTo(19.54, 4);
    const variants: readonly (readonly Run[])[] = [
      oneSize,
      RUNS.map((run, index) => (index === 1 ? { ...run, text: `${SPACES}天` } : run)),
      RUNS.map((run) => ({ ...run, rPr: '<w:u w:val="single"/>' })),
      RUNS.map((run) => ({ ...run, rPr: '<w:rFonts w:hint="eastAsia"/>' })),
    ];
    for (const runs of variants) {
      const line = firstLine(runs);
      expect(textOf(line)).toHaveLength(FIRST_LINE.length);
      expectEqualSteps(line, WIDTH);
    }
  });

  test('run boundaries do not move a character', () => {
    const text = `${FIRST_LINE}${REST}`;
    const whole = firstLine([{ text }]);
    expect(textOf(whole)).toBe(FIRST_LINE);
    expectEqualSteps(whole, WIDTH);
    const split = firstLine([...text].map((character) => ({ text: character })));
    expect(split.spans.map((span) => span.text)).toEqual(whole.spans.map((span) => span.text));
    split.spans.forEach((span, index) =>
      expect(span.box.x).toBeCloseTo(whole.spans[index]!.box.x, 6)
    );
  });

  test('a single space stretches as a character too', () => {
    const line = firstLine([{ text: `东山 水南 北林${HAN}` }], { width: 200 });
    expect(textOf(line)).toBe('东山 水南 北林春夏秋冬天');
    expectEqualSteps(line, 200);
  });

  test('the caret stands before each character, spaces included', () => {
    const result = layout(RUNS);
    const line = linesOf(result)[0]!;
    const { paragraphId } = line.spans[0]!.range;
    const start = caretAt(result, { paragraphId, offset: 0 }, measurer)!.x;
    line.spans.forEach((span, offset) => {
      expect([span.range.start, span.range.end]).toEqual([offset, offset + 1]);
      expect(caretAt(result, { paragraphId, offset }, measurer)!.x - start).toBeCloseTo(
        span.box.x - line.spans[0]!.box.x,
        6
      );
    });
  });

  test('spaces that end the line hang and take no step', () => {
    const line = firstLine([{ text: `东山水南  北林${HAN}` }], { width: 70 });
    expect(textOf(line).trimEnd()).toBe('东山水南');
    expect(origins(line)).toEqual([0, 18, 36, 54]);
  });
});

describe('spaces that keep the ordinary rules', () => {
  test('mode 15 opens no gap before the spaces', () => {
    const line = firstLine(RUNS, { mode: 15 });
    expect(textOf(line)).toBe(FIRST_LINE);
    expectNoGapBeforeSpaces(line, 2);
    // Ten slots share the 112.2 pt.
    expect(origins(line)[1]).toBeCloseTo(27.22, 4);
  });

  test('without balanced widths no gap opens before the spaces', () => {
    const line = firstLine([{ text: `东山 水南 北林${HAN}` }], { width: 200, balanced: false });
    expectNoGapBeforeSpaces(line, 2);
  });

  test('spaces beside Latin words and Hangul', () => {
    for (const word of ['abc', '가나']) {
      const line = firstLine([{ text: `东山 ${word} 水南北林${HAN}` }], { width: 200 });
      expectNoGapBeforeSpaces(line, 2);
      expect(origins(line)[1]).toBeGreaterThan(16.1);
    }
  });

  test('a Korean-language line stretches only its spaces', () => {
    const line = firstLine([{ text: `东山 水南 北林${HAN}` }], { width: 200, language: 'ko-KR' });
    expectNoGapBeforeSpaces(line, 2);
    for (const span of content(line).filter((item) => item.text.includes('山')))
      expect(span.box.width).toBeCloseTo(16 * span.text.trimEnd().length, 6);
  });

  test('spaces with character spacing, and a space after a no-break space', () => {
    const tracked = [
      { text: '东山' },
      { text: ' ', rPr: '<w:spacing w:val="20"/>' },
      { text: `水南北林${HAN}` },
    ];
    expectNoGapBeforeSpaces(firstLine(tracked, { width: 200 }), 1);
    const joined = [{ text: `东山\u00a0 水南北林${HAN}` }];
    expectNoGapBeforeSpaces(firstLine(joined, { width: 200 }), 1);
  });

  test('right-to-left runs, tabs and float passages', () => {
    const line = (style: object, middle: object = {}): StyleSpanRecord[] =>
      ['东', ' ', '山'].map(
        (text, index) =>
          ({
            text,
            range: { paragraphId: 'p', start: index, end: index + 1 },
            style: { ...DEFAULT_RUN_STYLE, fontSizePt: 16, ...style },
            props: [],
            box: { x: index * 16, y: 0, width: 16, height: 20 },
            ...(index === 1 ? middle : {}),
          }) as unknown as StyleSpanRecord
      );
    // A face whose own space is half an em is at the balanced width without widening.
    const halfEm: TextMeasurer = {
      ...measurer,
      measure: (text, style) =>
        [...text].reduce((sum, c) => sum + (c === ' ' ? 0.5 : 1) * style.fontSizePt, 0),
      faceCovers: () => true,
    };
    const stretch = (spans: readonly StyleSpanRecord[]) =>
      stretchBalancedCharacters(spans, halfEm, 10, spans.length, undefined, false);
    expect(stretch(line({}))!.map((span) => span.box.x)).toEqual([0, 21, 42]);
    expect(stretch(line({ shaping: { direction: 'rtl', level: 1 } }))).toBeNull();
    expect(stretch(line({}, { text: '\t' }))).toBeNull();
    expect(stretch(line({}, { wrapAdvanceBefore: 5 }))).toBeNull();
  });
});
