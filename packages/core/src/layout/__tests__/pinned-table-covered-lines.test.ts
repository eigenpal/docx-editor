// Before compatibility mode 15, a page- or margin-positioned table that breaks across pages moves
// the body lines its first part covers below that part (`table-covered-lines.ts`). ECMA-376 Part 1:
// w:tblpPr (CT_TblPPr, §17.4.57), w:vertAnchor (ST_VAnchor, §17.18.100), w:trHeight (CT_Height,
// §17.4.80), w:spacing (CT_Spacing, §17.3.1.33).
//
// The page is 595.3pt tall with 90pt margins, so the body is 415.3pt tall. Body lines are exact
// 39.2pt lines. The table has a 30pt row and then 82pt rows, and starts 68.35pt down the body:
// `w:tblpY` stores one twip more than the offset. All expected tops are body offsets.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TOP = 68.35;
const LINE = 39.2;

interface PageShape {
  readonly width?: number;
  readonly height?: number;
  /** Top and bottom margin. */
  readonly margin?: number;
}

function documentOf(
  body: string,
  { width = 12240, height = 11906, margin = 1800 }: PageShape = {}
) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="${width}" w:h="${height}"/>` +
      `<w:pgMar w:top="${margin}" w:right="1440" w:bottom="${margin}" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>` +
      '</w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const paragraph = (text: string, { line = 784, after = 0, pPr = '' } = {}) =>
  `<w:p><w:pPr>${pPr}<w:spacing w:before="0" w:after="${after}" w:line="${line}" w:lineRule="exact"/></w:pPr>` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const blank = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="784" w:lineRule="exact"/></w:pPr></w:p>`;
const heads = (count: number) =>
  Array.from({ length: count }, (_, index) => paragraph(`H${index}`)).join('');

interface TableShape {
  readonly y?: number;
  readonly anchor?: 'page' | 'margin' | 'text';
  readonly width?: number;
  readonly heights?: readonly number[];
  readonly rule?: 'atLeast' | 'exact';
  readonly distances?: string;
  readonly cell?: string;
}

function table({
  y = 3168,
  anchor = 'page',
  width = 9360,
  heights = [600, ...Array<number>(9).fill(1640)],
  rule = 'atLeast',
  distances = '',
  cell,
}: TableShape = {}): string {
  const rows = heights.map(
    (height, index) =>
      `<w:tr><w:trPr><w:trHeight w:hRule="${rule}" w:val="${height}"/></w:trPr>` +
      `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/></w:tcPr>` +
      (cell ?? paragraph(`T${index}`, { line: 280 })) +
      '</w:tc></w:tr>'
  );
  return (
    `<w:tbl><w:tblPr><w:tblpPr ${distances} w:vertAnchor="${anchor}" w:horzAnchor="margin" w:tblpY="${y}"/>` +
    `<w:tblW w:type="dxa" w:w="${width}"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>${rows.join('')}</w:tbl>`
  );
}

const tail = paragraph('Tail', { line: 280 });

function layoutOf(body: string, mode: number | undefined = 14, page?: PageShape) {
  return layoutSemanticDocument(documentOf(body, page), 0, {
    measurer: createFixedMeasurer(),
    ...(mode === undefined ? {} : { compatibilityMode: mode }),
  });
}

/** A mode 14 layout with one footnote, which `body` can cite with `w:id="1"`. */
function layoutWithNote(body: string): SemanticLayout {
  const notesPart = readOoxmlPart(
    `<w:footnotes xmlns:w="${W}"><w:footnote w:id="1">${paragraph('Note', { line: 280 })}</w:footnote></w:footnotes>`,
    { name: '/word/footnotes.xml', contentType: 'app/xml' }
  );
  if (!notesPart.ok) throw new Error(notesPart.reason);
  const footnoteProps = resolveFootnoteProperties(undefined, undefined);
  const endnoteProps = resolveEndnoteProperties(undefined, undefined);
  const measurer = createFixedMeasurer();
  return layoutSemanticDocument(documentOf(body), 0, {
    measurer,
    compatibilityMode: 14,
    producer: 'covered-lines',
    notes: {
      footnotesPart: notesPart.part,
      endnotesPart: null,
      footnotePropsBySection: [footnoteProps],
      endnotePropsBySection: [endnoteProps],
      documentFootnoteProps: footnoteProps,
      documentEndnoteProps: endnoteProps,
      measurer,
      producer: 'covered-lines',
    },
  });
}

const textOf = (fragment: ParagraphFragmentRecord) =>
  fragment.lines.map((line) => line.spans.map((span) => span.text).join('')).join('|');

/** Every body line as `[page, text, top]`. */
const linesOf = (layout: SemanticLayout) =>
  layout.pages.flatMap((page, index) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map(
            (line) =>
              [
                index,
                line.spans.map((span) => span.text).join(''),
                Math.round(line.box.y * 100) / 100,
              ] as const
          )
        : []
    )
  );

/** Every table fragment as `[page, top, rows]`. */
const tablesOf = (layout: SemanticLayout) =>
  layout.pages.flatMap((page, index) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'table'
        ? [[index, Math.round(fragment.box.y * 100) / 100, fragment.rows.length] as const]
        : []
    )
  );

/** No table fragment shares height with a body line on its page. */
function expectNoOverlap(layout: SemanticLayout): void {
  for (const page of layout.pages) {
    for (const placed of page.fragments) {
      if (placed.kind !== 'table') continue;
      for (const fragment of page.fragments) {
        if (fragment.kind !== 'paragraph') continue;
        for (const { box } of fragment.lines) {
          const clear =
            box.y + box.height <= placed.box.y + 0.02 ||
            box.y >= placed.box.y + placed.box.height - 0.02;
          expect(clear).toBe(true);
        }
      }
    }
  }
}

describe('before mode 15, a breaking positioned table over earlier lines', () => {
  test.each([undefined, 11, 12, 14])('moves the covered line in mode %p', (mode) => {
    // 336.9pt below the cursor hold the first four rows, 276pt. H1 moves to 68.35 + 276 and
    // ends 31.75pt above the body bottom: room for the 30pt row only.
    const layout = layoutOf(heads(2) + table() + tail, mode);
    expect(linesOf(layout).slice(0, 2)).toEqual([
      [0, 'H0', 0],
      [0, 'H1', 344.35],
    ]);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 1]);
    expect(tablesOf(layout)[1]!.slice(0, 2)).toEqual([1, 0]);
    expectNoOverlap(layout);
  });

  test('keeps the lines when they do not fit below the first part', () => {
    // The 297.7pt below the cursor still hold 276pt. H1 and the empty line would end at 422.75.
    const layout = layoutOf(heads(2) + blank + table() + tail);
    expect(linesOf(layout).slice(0, 3)).toEqual([
      [0, 'H0', 0],
      [0, 'H1', LINE],
      [0, '', 2 * LINE],
    ]);
    expect(tablesOf(layout)[0]!.slice(0, 2)).toEqual([1, TOP]);
    // The table opens the page the same way in mode 15.
    expect(tablesOf(layoutOf(heads(2) + blank + table() + tail, 15))[0]![0]).toBe(1);
  });

  test('takes the first part from the room the lines left before they moved', () => {
    // 258.5pt hold three rows, 194pt. The three lines move to 262.35 and end at 379.95.
    const layout = layoutOf(heads(3) + blank + table() + tail);
    expect(linesOf(layout).slice(0, 4)).toEqual([
      [0, 'H0', 0],
      [0, 'H1', 262.35],
      [0, 'H2', 301.55],
      [0, '', 340.75],
    ]);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 1]);
    expectNoOverlap(layout);
  });

  test('keeps every row that the moved lines leave room for', () => {
    // The 200pt row does not fit, so three 60pt rows make the first part. H1 moves to 248.35
    // and ends 127.75pt above the body bottom: room for two of them.
    const layout = layoutOf(
      heads(2) + table({ heights: [1200, 1200, 1200, 4000, 4000, 4000] }) + tail
    );
    expect(linesOf(layout)[1]).toEqual([0, 'H1', 248.35]);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 2]);
    expectNoOverlap(layout);
  });

  test('ends the first page after the first part when more room is left', () => {
    // One 60pt row fits above a 300pt row. H1 ends at 167.55, but the 300pt row stays below it.
    const layout = layoutOf(heads(2) + table({ heights: [1200, 6000, 6000] }) + tail);
    expect(linesOf(layout)[1]).toEqual([0, 'H1', 128.35]);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 1]);
    expectNoOverlap(layout);
  });

  test('moves two headings of a landscape page past a wide table with uneven rows', () => {
    const body =
      paragraph('H0') +
      paragraph('H1') +
      blank.replace('784', '400') +
      table({
        width: 13560,
        heights: [610, 1766, 2572, 2132, 2132, 2132],
        distances: 'w:leftFromText="180" w:rightFromText="180"',
      }) +
      tail;
    const layout = layoutOf(body, 14, { width: 16838 });
    // 316.9pt hold three rows: 30.5 + 88.3 + 128.6 = 247.4pt.
    expect(linesOf(layout)[1]).toEqual([0, 'H1', 315.75]);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 1]);
    expectNoOverlap(layout);
  });

  test('measures a margin anchor and exact rows the same way', () => {
    const page = layoutOf(heads(2) + table() + tail);
    for (const shape of [
      { anchor: 'margin', y: 1368 },
      { rule: 'exact' },
    ] as const satisfies readonly TableShape[]) {
      const layout = layoutOf(heads(2) + table(shape) + tail);
      expect(linesOf(layout).slice(0, 2)).toEqual(linesOf(page).slice(0, 2));
      expect(tablesOf(layout)).toEqual(tablesOf(page));
    }
  });

  test('keeps a line that ends exactly at the top of the table', () => {
    // The table starts at 78.4 or one twip higher. Only the second place reaches H1.
    const tops = (count: number, y: number) =>
      linesOf(layoutOf(heads(count) + table({ y }) + tail))
        .slice(0, count)
        .map(([, , top]) => top);
    expect(tops(3, 3369)).toEqual([0, LINE, 354.4]);
    expect(tops(2, 3368)).toEqual([0, 354.35]);
  });

  test('adds the text distances of the table to the space it takes', () => {
    const layout = layoutOf(
      heads(2) + table({ distances: 'w:topFromText="100" w:bottomFromText="100"' }) + tail
    );
    expect(linesOf(layout)[1]).toEqual([0, 'H1', 349.35]);
    expectNoOverlap(layout);
  });

  test('moves a line whose space after reaches the table', () => {
    // H1 ends at 58.8, but its 20pt of space after reaches past 68.35.
    const body = paragraph('H0', { line: 392 }) + paragraph('H1', { after: 400 }) + table() + tail;
    expect(linesOf(layoutOf(body))[1]).toEqual([0, 'H1', 344.35]);
  });

  test('splits a paragraph around the table at the first covered line', () => {
    // 90 fixed-width characters fill two lines, so the paragraph covers 39.2 to 117.6.
    const long = paragraph('word '.repeat(24).trim());
    const layout = layoutOf(long + table() + tail);
    const [fragment] = layout.pages[0]!.fragments;
    if (fragment?.kind !== 'paragraph') throw new Error('Missing paragraph');
    const tops = fragment.lines.map((line) => line.box.y);
    expect(tops).toHaveLength(2);
    expect(tops[0]).toBe(0);
    expect(tops[1]).toBeCloseTo(344.35, 5);
    for (const span of fragment.lines[1]!.spans) expect(span.box.y).toBeGreaterThan(344);
    expect(fragment.box.y).toBe(0);
    expect(fragment.box.height).toBeCloseTo(344.35 + LINE, 5);
    expect(textOf(fragment).replaceAll('|', '')).toHaveLength(119);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 1]);
    expectNoOverlap(layout);
  });

  test('continues the text after the table on its last page', () => {
    const layout = layoutOf(heads(2) + table() + tail);
    const last = tablesOf(layout).at(-1)!;
    expect(linesOf(layout).at(-1)!.slice(0, 2)).toEqual([last[0], 'Tail']);
    const rows = tablesOf(layout).reduce((sum, [, , count]) => sum + count, 0);
    expect(rows).toBe(10);
  });
});

interface UnevenRow {
  readonly lines: number;
  /** `w:trHeight` in points, `atLeast`. */
  readonly min?: number;
  readonly trPr?: string;
  /** `w:vMerge` of the first cell. */
  readonly merge?: 'restart' | 'continue';
}

/** A 455pt table 87.5pt from the page left, with `lines` exact 16pt lines in the second cell. */
function unevenTable(rows: readonly UnevenRow[], y = 3168): string {
  const line = paragraph('T', { line: 320 });
  const cell = (width: number, content: string, tcPr = '') =>
    `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/>${tcPr}</w:tcPr>${content}</w:tc>`;
  const body = rows.map(
    ({ lines, min, trPr = '', merge }) =>
      `<w:tr><w:trPr>${trPr}${min ? `<w:trHeight w:hRule="atLeast" w:val="${min * 20}"/>` : ''}</w:trPr>` +
      cell(3100, line, merge ? `<w:vMerge w:val="${merge}"/>` : '') +
      `${cell(6000, line.repeat(lines))}</w:tr>`
  );
  return (
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" ' +
    `w:horzAnchor="page" w:tblpX="1750" w:tblpY="${y}"/>` +
    '<w:tblW w:type="dxa" w:w="9100"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="3100"/><w:gridCol w:w="6000"/></w:tblGrid>${body.join('')}</w:tbl>`
  );
}

// The three lines before the table end at 117.6, so 297.7pt are left for the first part.
describe('the next row of the first part', () => {
  const lines = [1, 1, 8, 6, 4, 4, 4, 4];
  const minima = [30, 84, 128, 106, 82, 82, 82, 82];
  const rowsOf = (change: (row: UnevenRow, index: number) => UnevenRow = (row) => row) =>
    lines.map((count, index) => change({ lines: count }, index));
  const layoutWith = (rows: readonly UnevenRow[]) =>
    layoutOf(heads(2) + blank + unevenTable(rows) + tail);

  /** The lines before the table move below a first part of `height`, and one row stays. */
  const expectMoved = (layout: SemanticLayout, height: number) => {
    const top = Math.round((TOP + height) * 100) / 100;
    expect(linesOf(layout).slice(0, 3)).toEqual([
      [0, 'H0', 0],
      [0, 'H1', top],
      [0, '', Math.round((top + LINE) * 100) / 100],
    ]);
    expect(tablesOf(layout)[0]).toEqual([0, TOP, 1]);
    expect(tablesOf(layout)[1]!.slice(0, 2)).toEqual([1, 0]);
    expectNoOverlap(layout);
  };
  /** Lines of the next row make the first part too tall for the moved lines to fit. */
  const expectKept = (layout: SemanticLayout) => {
    expect(linesOf(layout).slice(0, 3)).toEqual([
      [0, 'H0', 0],
      [0, 'H1', LINE],
      [0, '', 2 * LINE],
    ]);
    expect(tablesOf(layout)[0]!.slice(0, 2)).toEqual([1, TOP]);
  };

  test.each([4, 5, 6, 8])('adds none of its %p lines when its minimum does not fit', (count) => {
    // Three rows take 30 + 84 + 128 = 242pt. The 55.7pt below them do not hold 106pt.
    const rows = rowsOf((row, index) => ({
      lines: index === 3 ? count : row.lines,
      min: minima[index]!,
    }));
    expectMoved(layoutWith(rows), 242);
  });

  test('adds its lines when it has no minimum, or a minimum that fits', () => {
    expectKept(layoutWith(rowsOf()));
    expectKept(
      layoutWith(rowsOf((row, index) => ({ ...row, min: index === 3 ? 50 : minima[index]! })))
    );
  });

  test('adds no lines when w:cantSplit keeps it whole on a fresh page', () => {
    // 16 + 16 + 128 + 96 = 256pt. Two lines of the fifth row fit below them.
    expectMoved(layoutWith(rowsOf((row) => ({ ...row, trPr: '<w:cantSplit/>' }))), 256);
    expectKept(layoutWith(rowsOf((row) => ({ ...row, trPr: '<w:cantSplit w:val="0"/>' }))));
  });

  test('adds its lines when no page holds a w:cantSplit row', () => {
    const rows = [1, 1, 8, 30, 4].map((count) => ({ lines: count, trPr: '<w:cantSplit/>' }));
    expectKept(layoutWith(rows));
  });

  test('adds its lines when it belongs to a vertical merge', () => {
    for (const first of [2, 3]) {
      const rows = rowsOf((row, index) => ({
        ...row,
        min: minima[index]!,
        ...(index === first ? { merge: 'restart' as const } : {}),
        ...(index === first + 1 ? { merge: 'continue' as const } : {}),
      }));
      expectKept(layoutWith(rows));
    }
  });

  test('adds its lines when its minimum does not fit below repeated header rows', () => {
    // The body holds the 400pt minimum, but not below the 100pt header row. 14 lines and the
    // 80pt below the last one fit, so the 404pt part ends at the page edge, 505.3 down.
    const rows = [
      { lines: 1, min: 100, trPr: '<w:tblHeader/>' },
      { lines: 20, min: 400 },
    ];
    const [first] = tablesOf(layoutOf(unevenTable(rows, 7801) + tail));
    expect(first!.slice(0, 2)).toEqual([0, 101.3]);
  });
});

interface KeptTableRow {
  /** Exact height of each line in points. */
  readonly line: number;
  readonly count: number;
  readonly trPr?: string;
}

interface KeptTableShape {
  readonly rows?: readonly KeptTableRow[];
  readonly anchor?: 'page' | 'margin';
  readonly y?: number;
  readonly distances?: string;
  readonly tblPr?: string;
}

const KEEP = '<w:cantSplit/>';
const FIRST_ROW: KeptTableRow = { line: 100, count: 1 };
const KEPT_ROW: KeptTableRow = { line: 15, count: 40, trPr: KEEP };

/** A 468pt wide table 80pt down the body. Each line holds its own text, `R<row>L<line>`. */
function keptRowTable({
  rows = [FIRST_ROW, KEPT_ROW],
  anchor = 'margin',
  y = 1601,
  distances = '',
  tblPr = '',
}: KeptTableShape = {}): string {
  const body = rows.map(({ line, count, trPr = '' }, row) => {
    const lines = Array.from({ length: count }, (_, index) =>
      paragraph(`R${row}L${index}`, { line: line * 20 })
    );
    return (
      `<w:tr><w:trPr>${trPr}</w:trPr>` +
      `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="9360"/></w:tcPr>${lines.join('')}</w:tc></w:tr>`
    );
  });
  return (
    `<w:tbl><w:tblPr><w:tblpPr ${distances} w:vertAnchor="${anchor}" w:horzAnchor="margin" w:tblpY="${y}"/>` +
    `<w:tblW w:type="dxa" w:w="9360"/>${tblPr}<w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>${body.join('')}</w:tbl>`
  );
}

/** The text of every table line, in placed order. */
const cellTextsOf = (layout: SemanticLayout) =>
  layout.pages.flatMap((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'table'
        ? fragment.rows.flatMap((row) =>
            row.cells.flatMap((cell) =>
              cell.blocks.flatMap((block) =>
                block.kind === 'paragraph'
                  ? block.lines.map((line) => line.spans.map((span) => span.text).join(''))
                  : []
              )
            )
          )
        : []
    )
  );

const textsOf = (rows: readonly KeptTableRow[]) =>
  rows.flatMap(({ count }, row) => Array.from({ length: count }, (_, line) => `R${row}L${line}`));

// w:cantSplit (CT_OnOff, §17.4.6). The page is 612pt by 792pt with 72pt margins, so the body is
// 648pt tall. Five 20pt lines end at 100, and the table starts at 80. Its 100pt first row fits
// below the lines. Its 600pt second row does not, but a fresh page holds it.
describe('a next row that a fresh page keeps whole', () => {
  const page: PageShape = { height: 15840, margin: 1440 };
  const lines = Array.from({ length: 5 }, (_, index) => paragraph(`H${index}`, { line: 400 })).join(
    ''
  );
  const layoutWith = (shape?: KeptTableShape, mode?: number) =>
    layoutOf(lines + keptRowTable(shape) + tail, mode, page);

  /** The last line and the tail sit at these places, and the kept row opens the second page. */
  const expectPlaces = (layout: SemanticLayout, last: number, after: number) => {
    expect(linesOf(layout)).toEqual([
      [0, 'H0', 0],
      [0, 'H1', 20],
      [0, 'H2', 40],
      [0, 'H3', 60],
      [0, 'H4', last],
      [1, 'Tail', after],
    ]);
    expect(tablesOf(layout)).toEqual([
      [0, 80, 1],
      [1, 0, 1],
    ]);
    expect(cellTextsOf(layout)).toEqual(textsOf([FIRST_ROW, KEPT_ROW]));
    expectNoOverlap(layout);
  };

  test.each([11, 12, 14])('does not start above the moved line in mode %p', (mode) => {
    expectPlaces(layoutWith({}, mode), 180, 600);
  });

  test('does not start above the moved line with a page anchor', () => {
    expectPlaces(layoutWith({ anchor: 'page', y: 3041 }), 180, 600);
  });

  test('does not use the text distance below the first part', () => {
    expectPlaces(layoutWith({ distances: 'w:bottomFromText="200"' }), 190, 610);
  });

  // w:tblCellSpacing (§17.4.45) and w:trHeight (CT_Height, §17.4.80) with w:hRule="exact".
  const closings: [string, KeptTableShape][] = [
    ['cell spacing', { tblPr: '<w:tblCellSpacing w:w="60" w:type="dxa"/>' }],
    [
      'the closing rule of an exact row',
      {
        rows: [
          { line: 80, count: 1, trPr: '<w:trHeight w:hRule="exact" w:val="2000"/>' },
          KEPT_ROW,
        ],
        tblPr:
          '<w:tblBorders><w:bottom w:val="single" w:sz="48" w:space="0" w:color="000000"/></w:tblBorders>',
      },
    ],
  ];
  test.each(closings)('leaves room for %s below the first part', (_, shape) => {
    // Both need 6pt below the first row. Without that room the row would leave the page.
    const layout = layoutWith(shape);
    expect(tablesOf(layout)).toEqual([
      [0, 80, 1],
      [1, 0, 1],
    ]);
    const last = linesOf(layout)[4]!;
    expect(last.slice(0, 2)).toEqual([0, 'H4']);
    expect(last[2]).toBeGreaterThanOrEqual(186);
    expect(cellTextsOf(layout)).toEqual(textsOf([FIRST_ROW, KEPT_ROW]));
    expectNoOverlap(layout);
  });

  test('stays below repeated header rows on the next page', () => {
    // The 100pt header row and a 20pt row make the first part. The 525pt row follows the header.
    const rows: readonly KeptTableRow[] = [
      { ...FIRST_ROW, trPr: '<w:tblHeader/>' },
      { line: 20, count: 1 },
      { line: 15, count: 35, trPr: KEEP },
    ];
    const layout = layoutWith({ rows });
    expect(linesOf(layout)[4]).toEqual([0, 'H4', 200]);
    expect(tablesOf(layout)).toEqual([
      [0, 80, 2],
      [1, 0, 2],
    ]);
    expect(cellTextsOf(layout).filter((text) => text !== 'R0L0')).toEqual(textsOf(rows).slice(1));
    expectNoOverlap(layout);
  });

  test('splits below the first row where no line moves', () => {
    // In mode 15 the table opens the next page. The 468pt below its first row hold 31 lines.
    const modern = layoutWith({}, 15);
    expect(linesOf(modern)[4]).toEqual([0, 'H4', 80]);
    expect(tablesOf(modern)).toEqual([
      [1, 80, 2],
      [2, 0, 1],
    ]);
    expect(cellTextsOf(modern)).toEqual(textsOf([FIRST_ROW, KEPT_ROW]));

    // A table that starts a page covers no line. In mode 14 its rows run to the page edge.
    const fresh = layoutOf(keptRowTable() + tail, 14, page);
    expect(tablesOf(fresh)).toEqual([
      [0, 80, 2],
      [1, 0, 1],
    ]);
    expect(cellTextsOf(fresh)).toEqual(textsOf([FIRST_ROW, KEPT_ROW]));
  });

  test('matches a cold layout after edits', () => {
    const options = { measurer: createFixedMeasurer(), compatibilityMode: 14 };
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const base = lines + keptRowTable() + tail;
    const bodies = [
      base,
      lines + paragraph('H5', { line: 400 }) + keptRowTable() + tail,
      base,
      lines + keptRowTable({ rows: [FIRST_ROW, { ...KEPT_ROW, trPr: '' }] }) + tail,
      lines + keptRowTable({ rows: [{ ...FIRST_ROW, line: 120 }, KEPT_ROW] }) + tail,
      lines + keptRowTable({ rows: [FIRST_ROW, { ...KEPT_ROW, count: 41 }] }) + tail,
      lines + keptRowTable({ distances: 'w:bottomFromText="200"' }) + tail,
      base + tail,
      base,
    ];
    for (const [revision, body] of bodies.entries()) {
      const document = documentOf(body, page);
      const warm = layoutSemanticDocument(document, revision, { ...options, session, cache });
      expect(warm.pages).toEqual(layoutSemanticDocument(document, revision, options).pages);
      expectNoOverlap(warm);
      if (body === base) expectPlaces(warm, 180, 600);
    }
  });
});

describe('a breaking positioned table opens the next page', () => {
  const opensNextPage = (body: string, mode = 14) => {
    const layout = layoutOf(body, mode);
    expect(tablesOf(layout)[0]![0]).toBe(1);
    return layout;
  };

  test('in mode 15', () => {
    const layout = opensNextPage(heads(2) + table() + tail, 15);
    expect(linesOf(layout)[1]).toEqual([0, 'H1', LINE]);
  });

  test('when text fits beside it', () => {
    opensNextPage(heads(2) + table({ width: 6400 }) + tail);
  });

  test('when the first covered paragraph has borders', () => {
    const pPr =
      '<w:pBdr><w:top w:val="single" w:sz="8" w:space="1" w:color="000000"/><w:bottom w:val="single" w:sz="8" w:space="1" w:color="000000"/></w:pBdr>';
    opensNextPage(paragraph('H0') + paragraph('H1', { pPr }) + table() + tail);
  });

  test('when it covers an inline table', () => {
    const inline = table({ heights: [600] }).replace(/<w:tblpPr[^>]*>/, '');
    const layout = layoutOf(paragraph('H0') + inline + table() + tail);
    expect(tablesOf(layout).slice(0, 2)).toEqual([
      [0, LINE, 1],
      [1, TOP, 5],
    ]);
  });

  test('when the page or the first part cites a footnote', () => {
    const cite = (body: string) =>
      body.replace('</w:p>', '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>');
    // The notes alone change nothing: the table still starts below H0.
    expect(tablesOf(layoutWithNote(heads(2) + table() + tail))[0]).toEqual([0, TOP, 1]);
    for (const body of [cite(heads(2)) + table() + tail, heads(2) + cite(table()) + tail])
      expect(tablesOf(layoutWithNote(body))[0]![0]).toBe(1);
  });

  test('when another floating table shares the page', () => {
    const other = table({ y: 1801, width: 2000, heights: [400] });
    const layout = layoutOf(other + heads(2) + table() + tail);
    expect(
      tablesOf(layout)
        .slice(0, 2)
        .map(([page]) => page)
    ).toEqual([0, 1]);
  });

  test('when its cell paragraphs share a text frame', () => {
    const framed = table({
      cell: paragraph('T', {
        line: 280,
        pPr: '<w:framePr w:hAnchor="margin" w:vAnchor="page" w:y="3168"/>',
      }),
    }).replace(/<w:tblpPr[^>]*>/, '');
    const layout = layoutOf(heads(2) + framed + tail);
    expect(linesOf(layout)).toContainEqual([0, 'H1', LINE]);
  });
});

describe('an incremental layout with moved lines', () => {
  test('matches a cold layout after edits above, in, and below the table', () => {
    const options = { measurer: createFixedMeasurer(), compatibilityMode: 14 };
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const bodies = [
      heads(2) + table() + tail,
      heads(2) + table() + tail,
      heads(2) + blank + table() + tail,
      heads(3) + blank + table() + tail,
      heads(1) + table() + tail,
      heads(2) + table({ heights: [600, 1640, 1640, 1640, 1640, 1640] }) + tail,
      heads(2) + table() + tail + tail,
      heads(2) + table() + tail,
    ];
    for (const [revision, body] of bodies.entries()) {
      const document = documentOf(body);
      const warm = layoutSemanticDocument(document, revision, { ...options, session, cache });
      expect(warm.pages).toEqual(layoutSemanticDocument(document, revision, options).pages);
    }
  });
});
