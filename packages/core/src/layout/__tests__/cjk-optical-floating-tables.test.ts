// Punctuation compression (`w:characterSpacingControl`, CT_CharacterSpacing, ECMA-376 Part 1
// §17.15.1.18) on a page with a floating table (`w:tblpPr`, CT_TblPPr, §17.4.57). A line that no
// table narrows compresses as on a page without one. The lines are centered (`w:jc`, CT_Jc,
// §17.3.1.13) in compatibility mode 14 with `w:balanceSingleByteDoubleByteWidth` (CT_OnOff,
// §17.15.3.3).
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { createLayoutSession } from '../layout-session.ts';
import { NO_THEME_FONTS } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type ParagraphFragmentRecord, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// 12 pt characters. Each parenthesis is blank on one side.
const INK: Record<string, [number, number]> = { '（': [0.66, 0.9], '）': [0.1, 0.34] };
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt + text.length * style.characterSpacingPt,
  lineMetrics: ({ fontSizePt }) => ({ height: fontSizePt + 4, baseline: fontSizePt }),
  hasResolvedFont: () => true,
  inkBounds(text, { fontSizePt }) {
    const [left, right] = INK[text] ?? [0.05, 0.95];
    return { left: left * fontSizePt, right: right * fontSizePt };
  },
};
function part(name: string, body: string) {
  const read = readOoxmlPart(body, { name, contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part;
}
const styles = part(
  '/word/styles.xml',
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
);
const TEXT = '甲乙（丙丁）戊己庚辛壬癸子丑';
const WIDTH = 92;
const run = (text: string, size = 24) =>
  `<w:r><w:rPr><w:sz w:val="${size}"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (runs: string) =>
  `<w:p><w:pPr><w:overflowPunct w:val="0"/><w:jc w:val="center"/></w:pPr>${runs}</w:p>`;
/** A floating table whose top is `top` points down the page, `width` points wide. */
const table = (top: number, width = WIDTH, left = 0, height = 20) =>
  floating('page', top + 10, width, left, height);
/** The same with its top `top` points below the paragraph that follows it. */
const textTable = (top: number, width = WIDTH, left = 0, height = 20) =>
  floating('text', top, width, left, height);
const floating = (anchor: string, y: number, width: number, left: number, height: number) =>
  `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="${anchor}" w:horzAnchor="page" w:tblpX="${(left + 10) * 20}" w:tblpY="${y * 20}"/><w:tblW w:type="dxa" w:w="${width * 20}"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>`;

const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const DRAWING_NAMESPACES = `xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" xmlns:pic="${DRAWINGML}/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
/** A 12 pt picture anchored in its run's paragraph, `top` points below the paragraph top. */
const picture = (top: number, wrap = '<wp:wrapSquare wrapText="bothSides"/>') =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${top * 12700}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="152400" cy="152400"/>${wrap}<wp:docPr id="1" name="pic1"/>` +
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:ext cx="152400" cy="152400"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
/** A 12 pt text frame (`w:framePr`, CT_FramePr, §17.3.1.11) down the page. */
const frame = (top: number) =>
  `<w:p><w:pPr><w:framePr w:w="240" w:h="240" w:hRule="exact" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="200" w:y="${(top + 10) * 20}"/></w:pPr></w:p>`;

interface Options {
  /** Blocks between the empty paragraph and the test paragraph, which anchors them. */
  readonly own?: string;
  readonly runs?: string;
  readonly control?: string;
  readonly session?: ReturnType<typeof createLayoutSession>;
}
/** The lines of the test paragraph. An empty paragraph above it anchors `floats`. */
function lines(floats: string, { own = '', runs = run(TEXT), control, session }: Options = {}) {
  const settings = part(
    '/word/settings.xml',
    `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="${control ?? 'compressPunctuation'}"/><w:compat><w:balanceSingleByteDoubleByteWidth/><w:useFELayout/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>`
  );
  const body = part(
    '/word/document.xml',
    `<w:document xmlns:w="${W}" ${DRAWING_NAMESPACES}><w:body>${floats}<w:p/>${own}${paragraph(runs)}</w:body></w:document>`
  );
  const layout = layoutSemanticDocument(body, 0, {
    measurer,
    inlineDrawingLayout: layoutContext(body),
    compatibilityMode: 14,
    ...(session ? { session } : {}),
    styleCascade: buildStyleCascadeTable(
      styles.root,
      { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
      settings.root
    ),
    geometry: {
      width: WIDTH + 20,
      height: 500,
      margin: { top: 10, bottom: 10, left: 10, right: 10 },
    },
  });
  const target = layout.pages
    .flatMap((page) => page.fragments)
    .filter((block): block is ParagraphFragmentRecord => block.kind === 'paragraph')
    .at(-1)!;
  expect(linesOf(layout).length).toBeGreaterThan(target.lines.length);
  return target.lines.map((line) => ({
    text: line.spans.map((span) => span.text).join(''),
    y: line.box.y,
    spans: line.spans.map(({ text, box, glyphOffsetPt, style }) => ({
      text,
      box,
      glyphOffsetPt,
      spacing: style.characterSpacingPt,
    })),
  }));
}
const texts = (result: ReturnType<typeof lines>) => result.map((line) => line.text);
const marks = (result: ReturnType<typeof lines>) =>
  result.flatMap((line) => line.spans.filter((span) => /^[（）]$/u.test(span.text)));

/** The line holds every character at its natural advance. */
function expectNatural(line: ReturnType<typeof lines>[number]) {
  for (const span of line.spans) {
    expect(span.box.width).toBeCloseTo(span.text.length * 12, 6);
    expect(span.glyphOffsetPt ?? 0).toBe(0);
  }
}

const FITTED = ['甲乙（丙丁）戊己', '庚辛壬癸子丑'];
const NARROW = 12;

test('a floating table below the paragraph leaves its lines as they are without it', () => {
  const alone = lines('');
  expect(texts(alone)).toEqual(FITTED);
  // The 96 pt line needs 4 pt, which the blank sides give in equal shares.
  expect(marks(alone).map((span) => span.box.width)).toEqual([10, 10]);
  expect(lines(table(200))).toEqual(alone);
  expect(lines(table(200, NARROW))).toEqual(alone);
});

test('a line that moves below a full-width floating table compresses at its new place', () => {
  const alone = lines('');
  const moved = lines(table(34));
  expect(texts(moved)).toEqual(FITTED);
  expect(moved[0]!.y).toBeGreaterThanOrEqual(54 - 0.1);
  expect(marks(moved).map((span) => span.box.width)).toEqual(
    marks(alone).map((span) => span.box.width)
  );
});

test.each([
  ['left', 0],
  ['right', WIDTH - NARROW],
])('a line beside a floating table at the %s keeps natural punctuation', (_side, left) => {
  // The 80 pt passage could take a seventh character if both marks gave 2 pt.
  const wrapped = lines(table(30, NARROW, left));
  expect(texts(wrapped)).toEqual(['甲乙（丙丁）', '戊己庚辛壬癸', '子丑']);
  for (const line of wrapped) expectNatural(line);
});

test('a line split by a floating table keeps natural punctuation', () => {
  const split = lines(table(18, 6, 43));
  expect(split.map((line) => line.text).join('')).toBe(TEXT);
  expect(split[0]!.text).toBe('甲乙（丙');
  expectNatural(split[0]!);
});

test('each line follows its own passage when a table narrows only one line', () => {
  // The table starts below the first line, beside the second.
  const [first, second] = lines(table(46, NARROW));
  expect(first).toEqual(lines('')[0]!);
  expect(second!.spans[0]!.box.x).toBeGreaterThanOrEqual(NARROW);
});

test('a group whose taller mark would reach the table does not compress the line', () => {
  // The mark joins the ideograph before it and makes the line about 2 pt taller.
  const runs = run('甲乙（丙丁）戊') + run('）', 28) + run('己庚辛');
  const fitted = ['甲乙（丙丁）戊）', '己庚辛'];
  expect(texts(lines('', { runs }))).toEqual(fitted);
  expect(texts(lines(table(200, NARROW), { runs }))).toEqual(fitted);
  const beside = lines(table(46, NARROW), { runs });
  expect(texts(beside)).toEqual(['甲乙（丙丁）', '戊）己庚辛']);
  expectNatural(beside[0]!);
});

test('without compression the page of a floating table keeps natural lines', () => {
  const natural = ['甲乙（丙丁）戊', '己庚辛壬癸子丑'];
  expect(texts(lines('', { control: 'doNotCompress' }))).toEqual(natural);
  expect(texts(lines(table(200), { control: 'doNotCompress' }))).toEqual(natural);
});

test('kana compression keeps its rule: no fit on a page with a floating table', () => {
  const control = 'compressPunctuationAndJapaneseKana';
  expect(texts(lines('', { control }))).toEqual(FITTED);
  expect(texts(lines(table(200), { control }))).toEqual(['甲乙（丙丁）戊', '己庚辛壬癸子丑']);
});

test('a reused layout session follows the table to and from the line', () => {
  const session = createLayoutSession();
  for (const floats of ['', table(200), table(30, NARROW), table(200), ''])
    expect(lines(floats, { session })).toEqual(lines(floats));
});

test.each([
  ['the text', textTable],
  ['the page', table],
])('a table placed from %s below its own anchor paragraph changes no line', (_from, own) => {
  const alone = lines('');
  expect(lines('', { own: own(80) })).toEqual(alone);
  expect(lines('', { own: own(300) })).toEqual(alone);
  expect(lines('', { own: own(80, NARROW) })).toEqual(alone);
  expect(lines('', { own: own(80, NARROW) + own(120) })).toEqual(alone);
});

test('a line beside a table of its own paragraph keeps natural punctuation', () => {
  for (const left of [0, WIDTH - NARROW]) {
    const wrapped = lines('', { own: textTable(0, NARROW, left, 60) });
    expect(texts(wrapped)).toEqual(['甲乙（丙丁）', '戊己庚辛壬癸', '子丑']);
    for (const line of wrapped) expectNatural(line);
  }
});

test('a table of its own paragraph leaves only the lines clear of it compressed', () => {
  // The table starts below the first line, beside the second.
  const [first, second] = lines('', { own: textTable(19, NARROW) });
  expect(first).toEqual(lines('')[0]!);
  expect(second!.spans[0]!.box.x).toBeGreaterThanOrEqual(NARROW);
  // A taller mark would grow the first line into the table.
  const runs = run('甲乙（丙丁）戊') + run('）', 28) + run('己庚辛');
  expect(texts(lines('', { runs, own: textTable(100, NARROW) }))[0]).toBe('甲乙（丙丁）戊）');
  const beside = lines('', { runs, own: textTable(19, NARROW) });
  expect(beside[0]!.text).toBe('甲乙（丙丁）');
  expectNatural(beside[0]!);
});

test('a drawing or a text frame of the paragraph keeps every line natural', () => {
  const natural = '甲乙（丙丁）戊';
  const topAndBottom = '<wp:wrapTopAndBottom/>';
  for (const own of ['', textTable(100)]) {
    for (const runs of [picture(300), picture(300, topAndBottom)]) {
      const held = lines('', { own, runs: runs + run(TEXT) });
      expect(held[0]!.text).toBe(natural);
      expectNatural(held[0]!);
    }
    const framed = lines('', { own: frame(300) + own });
    expect(framed[0]!.text).toBe(natural);
    expectNatural(framed[0]!);
  }
});

test('kana compression keeps its rule beside a table of its own paragraph', () => {
  const control = 'compressPunctuationAndJapaneseKana';
  const own = textTable(100);
  expect(texts(lines('', { own, control }))).toEqual(['甲乙（丙丁）戊', '己庚辛壬癸子丑']);
});

test('a reused layout session follows the table of the paragraph itself', () => {
  const session = createLayoutSession();
  for (const own of ['', textTable(100), textTable(0, NARROW, 0, 60), textTable(300), ''])
    expect(lines('', { own, session })).toEqual(lines('', { own }));
});
