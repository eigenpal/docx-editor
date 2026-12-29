// A paragraph after a floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1 §17.4.57) drops its
// space before (`w:spacing`, CT_Spacing, §17.3.1.33) at the page top. In compatibility mode 15, a
// first line that finds no room beside that table moves below it and keeps the space, once. A
// line that fits at the page top, above or beside the table, does not.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MARGIN = 72;
/** The table starts 7.35pt below the 72pt margin and is 103.35pt tall. */
const TABLE_BOTTOM = 182.7;
const WORD = 'Unbreakable';

const p = (text: string, ppr = '') =>
  `<w:p><w:pPr>${ppr}</w:pPr><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const heading = (before = 600, text = WORD, { line = '276', rule = 'auto', jc = 'center' } = {}) =>
  p(
    text,
    `<w:spacing w:before="${before}" w:after="240" w:line="${line}" w:lineRule="${rule}"/><w:jc w:val="${jc}"/>`
  );
const plain = (text: string) => p(text, '<w:spacing w:before="0" w:after="0"/>');

interface TableOptions {
  readonly x?: string;
  readonly anchor?: 'text' | 'margin' | 'page';
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
}
/** A one-row table, 382.5pt wide in a 468pt text area: 33.75pt stay free on each side. */
const table = ({
  x = 'w:tblpXSpec="center"',
  anchor = 'text',
  y = 147,
  width = 7650,
  height = 2067,
}: TableOptions = {}) =>
  '<w:tbl><w:tblPr>' +
  `<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="${anchor}" ` +
  `w:horzAnchor="margin" ${x} w:tblpY="${y}"/><w:tblW w:w="${width}" w:type="dxa"/>` +
  `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
  `<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="${height}"/></w:trPr>` +
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${plain('Cell')}</w:tc></w:tr></w:tbl>`;

/** The page index and the top of every body line and table, from the page top. */
function place(body: string, compatibilityMode = 15) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode,
  });
  const lines: { text: string; page: number; y: number }[] = [];
  const tables: { page: number; y: number }[] = [];
  for (const [page, { fragments }] of layout.pages.entries())
    for (const fragment of fragments)
      if (fragment.kind === 'table') tables.push({ page, y: MARGIN + fragment.box.y });
      else if (fragment.kind === 'paragraph')
        for (const line of fragment.lines)
          lines.push({
            text: line.spans.map((span) => span.text).join(''),
            page,
            y: MARGIN + line.box.y,
          });
  return { lines, tables, top: (text: string) => lines.find((line) => line.text === text)!.y };
}

for (const before of [0, 180, 600])
  test(`a word too wide for both passages keeps ${before / 20}pt below its table`, () => {
    const placed = place(table() + heading(before) + plain('Tail'));
    expect(placed.tables).toEqual([{ page: 0, y: expect.closeTo(79.35, 2) }]);
    expect(placed.top(WORD)).toBeCloseTo(TABLE_BOTTOM + before / 20, 2);
    // The space counts once: the next line follows the heading and its 12pt after.
    const height = (12 * 14 * 1.15) / 11;
    expect(placed.top('Tail')).toBeCloseTo(TABLE_BOTTOM + before / 20 + height + 12, 2);
  });

test('the anchor, the alignment, and the line rule do not change the space', () => {
  const below = TABLE_BOTTOM + 30;
  expect(place(table() + heading(600, WORD, { jc: 'left' })).top(WORD)).toBeCloseTo(below, 2);
  const exact = heading(600, WORD, { line: '400', rule: 'exact' });
  expect(place(table() + exact).top(WORD)).toBeCloseTo(below, 2);
  expect(place(table({ x: 'w:tblpX="855"' }) + heading()).top(WORD)).toBeCloseTo(below, 2);
  // These anchors place the table itself one twip higher, so measure from the table.
  for (const options of [{ anchor: 'margin' }, { anchor: 'page', y: 1587 }] as const) {
    const placed = place(table(options) + heading());
    expect(placed.tables[0]!.y).toBeCloseTo(79.35, 0);
    expect(placed.top(WORD)).toBeCloseTo(placed.tables[0]!.y + 103.35 + 30, 2);
  }
});

test('a line that fits at the page top still drops its space before', () => {
  // A short word stands in the left passage.
  expect(place(table() + heading(600, 'Hi', { jc: 'left' })).top('Hi')).toBeCloseTo(MARGIN, 5);
  // A table 50pt below the text leaves the line clear.
  expect(place(table({ y: 1000 }) + heading()).top(WORD)).toBeCloseTo(MARGIN, 5);
  // A narrower table leaves a passage that holds the word.
  const narrow = table({ x: 'w:tblpX="0"', width: 4000 });
  expect(place(narrow + heading()).top(WORD)).toBeCloseTo(MARGIN, 5);
});

test('a full-width table keeps its earlier rule', () => {
  expect(place(table({ width: 9360 }) + heading()).top(WORD)).toBeCloseTo(TABLE_BOTTOM + 30, 2);
});

test('previous content, also a blank line, keeps the space once', () => {
  for (const lead of [plain('Lead'), '<w:p/>']) {
    const placed = place(lead + table() + heading());
    expect(placed.top(WORD)).toBeCloseTo(placed.tables[0]!.y + 103.35 + 30, 2);
  }
});

test('a line that a table of another paragraph blocks adds no second space', () => {
  // The short first paragraph anchors the table, so the heading does not open the page.
  const placed = place(table() + plain('Hi') + heading());
  expect(placed.top(WORD)).toBeCloseTo(TABLE_BOTTOM + 30, 2);
});

test('later lines and other objects stay clear', () => {
  const two = place(table() + heading(600, `${WORD} ${'x'.repeat(55)}`));
  expect(two.lines).toHaveLength(2);
  expect(two.lines[1]!.y - two.lines[0]!.y).toBeCloseTo((12 * 14 * 1.15) / 11, 2);
  // A second table of the same paragraph starts 10pt below the first one, beside the line.
  const second = table({ x: 'w:tblpX="7000"', width: 2300, y: 147 + 2067 + 200, height: 1000 });
  const beside = place(table() + second + heading(600, WORD, { jc: 'left' }));
  expect(beside.top(WORD)).toBeCloseTo(TABLE_BOTTOM, 2);
});

test('the table and the space work the same way at the top of a later page', () => {
  const pageBreak = p('Lead') + '<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>';
  const blank = place(pageBreak + table() + heading());
  expect(blank.lines.at(-1)).toMatchObject({ text: WORD, page: 1 });
  expect(blank.top(WORD)).toBeCloseTo(blank.tables[0]!.y + 103.35 + 30, 2);
  // The page is full, so the table and its paragraph open the next one.
  const lead = p('Lead', '<w:spacing w:after="0" w:line="648" w:lineRule="exact"/>').repeat(20);
  const moved = place(lead + table() + heading());
  expect(moved.tables).toEqual([{ page: 1, y: expect.closeTo(79.35, 2) }]);
  expect(moved.lines.at(-1)).toEqual({
    text: WORD,
    page: 1,
    y: expect.closeTo(TABLE_BOTTOM + 30, 2),
  });
});

test('mode 14 keeps the line at the table bottom', () => {
  expect(place(table() + heading(), 14).top(WORD)).toBeCloseTo(TABLE_BOTTOM, 2);
});
