// A table that opens a multi-column section below the previous section's text.
//
// The section shares its page with that text (w:type="continuous", CT_SectType, ECMA-376 Part 1
// §17.6.22), so each of its columns on that page (w:cols, CT_Columns, §17.6.4) starts below the
// text and is as short as the first. A row that fits in none of them continues on the next page.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument, type SemanticLayout } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LINE_PT = 14;
/** Letter with 1in margins: 648pt of content, or 46 lines and 4pt. */
const CONTENT_PT = 648;

const para = (text: string, pPr = '', after = 0) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="${after * 20}" w:line="${LINE_PT * 20}" ` +
  `w:lineRule="exact"/>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const lines = (count: number, name: string) =>
  Array.from({ length: count }, (_, index) => para(`${name}${index + 1}`)).join('');
const section = (columns: number) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="0" w:footer="0"/>' +
  `<w:cols w:num="${columns}" w:space="720"/></w:sectPr>`;
const row = (content: string, trPr = '') =>
  `<w:tr><w:trPr>${trPr}</w:trPr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>` +
  `${content}</w:tc></w:tr>`;
const spacedTable = (spacing: string, ...rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>${spacing}<w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
const table = (...rows: string[]) => spacedTable('', ...rows);

/** `w:trHeight` for an exact height of `count` lines. */
const exactly = (count: number) => `<w:trHeight w:val="${count * LINE_PT * 20}" w:hRule="exact"/>`;

/** `above` one-column lines, then a section of `columns` columns that opens with `content`. */
function layout(
  above: number,
  content: string,
  { columns = 2, after = 0, compatibilityMode = 15 } = {}
): SemanticLayout {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${lines(above - 1, 'above')}` +
      para('end', section(1), after) +
      `${content}${para('below')}${section(columns)}</w:body></w:document>`,
    { partName: '/word/document.xml' }
  );
  if (!read.ok) throw new Error(read.error.reason);
  return layoutSemanticDocument(read.part, 0, {
    measurer: createFixedMeasurer(6, LINE_PT),
    compatibilityMode,
  });
}

/** Page, left, top, and line count of each table row fragment. */
function rowsOf(result: SemanticLayout) {
  return result.pages.flatMap((page, index) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind !== 'table'
        ? []
        : fragment.rows.map((placed) => ({
            page: index + 1,
            x: fragment.box.x,
            y: placed.box.y,
            lines: placed.cells[0]!.blocks.reduce(
              (count, block) => count + (block.kind === 'paragraph' ? block.lines.length : 0),
              0
            ),
          }))
    )
  );
}

describe('a table row that fits in no column left on the page', () => {
  for (const columns of [2, 3]) {
    test(`moves a w:cantSplit row whole to the next page from ${columns} columns`, () => {
      const result = layout(43, table(row(lines(6, 'cell'), '<w:cantSplit/>')), { columns });
      expect(rowsOf(result)).toEqual([{ page: 2, x: 0, y: 0, lines: 6 }]);
    });
  }

  for (const columns of [2, 3]) {
    // 45 lines and the space after them reach the page bottom, so no column has room.
    const after = CONTENT_PT - 45 * LINE_PT;

    test(`moves an ordinary row when none of ${columns} columns has room`, () => {
      const result = layout(45, table(row(para('cell'))), { columns, after });
      expect(rowsOf(result)).toEqual([{ page: 2, x: 0, y: 0, lines: 1 }]);
    });

    test(`moves a row with an exact height when none of ${columns} columns has room`, () => {
      const result = layout(45, table(row(para('cell'), exactly(6))), { columns, after });
      expect(rowsOf(result)).toEqual([{ page: 2, x: 0, y: 0, lines: 1 }]);
    });
  }

  test('keeps a row with an exact height in the next column that has any room', () => {
    // Each row is taller than a page, so it fills the column it moves to.
    const tall = row(para('cell'), exactly(50));
    const result = layout(20, table(tall, tall), { columns: 4 });
    const lefts = rowsOf(result).map(({ page, x }) => [page, x]);
    expect(lefts).toEqual([
      [1, 126],
      [1, 252],
    ]);
  });

  test('keeps a row with an exact height that fits a page in the next column', () => {
    // 88pt are left in each column and the row needs 140pt, so the column cuts it off.
    const result = layout(40, table(row(para('cell'), exactly(10))));
    expect(rowsOf(result)).toEqual([{ page: 1, x: 252, y: 40 * LINE_PT, lines: 1 }]);
  });

  test('splits a w:cantSplit row taller than a page from the top of the next page', () => {
    const result = layout(43, table(row(lines(50, 'cell'), '<w:cantSplit/>')));
    expect(rowsOf(result).map(({ page, y, lines: count }) => ({ page, y, count }))).toEqual([
      { page: 2, y: 0, count: 46 },
      { page: 2, y: 0, count: 4 },
    ]);
  });

  test('keeps that row whole on the next page before compatibility mode 15', () => {
    const tall = table(row(lines(50, 'cell'), '<w:cantSplit/>'));
    const result = layout(43, tall, { compatibilityMode: 14 });
    expect(rowsOf(result)).toEqual([{ page: 2, x: 0, y: 0, lines: 50 }]);
  });

  for (const compatibilityMode of [14, 15]) {
    test(`repeats no header alone in the columns it passes in mode ${compatibilityMode}`, () => {
      const content = table(
        row(para('head'), '<w:tblHeader/>'),
        row(lines(6, 'cell'), '<w:cantSplit/>')
      );
      const result = layout(43, content, { columns: 3, compatibilityMode });
      const repeatsAlone = result.pages.flatMap((page) =>
        page.fragments.filter(
          (fragment) => fragment.kind === 'table' && fragment.rows.every((r) => r.isHeaderRepeat)
        )
      );
      expect(repeatsAlone).toEqual([]);
      expect(rowsOf(result).slice(-2)).toMatchObject([
        { page: 2, x: 0, y: 0, lines: 1 },
        { page: 2, x: 0, y: LINE_PT, lines: 6 },
      ]);
    });
  }

  test('repeats no header alone in a table with cell spacing before mode 15', () => {
    // 211.5pt are left: 14 lines and the gaps around them need 212.5pt.
    const content = spacedTable(
      '<w:tblCellSpacing w:w="110" w:type="dxa"/>',
      row(para('head'), '<w:tblHeader/>'),
      row(para('first')),
      row(lines(14, 'cell'), '<w:cantSplit/>')
    );
    const result = layout(30, content, { columns: 3, after: 16.5, compatibilityMode: 14 });
    for (const page of result.pages)
      for (const fragment of page.fragments)
        if (fragment.kind === 'table')
          expect(fragment.rows.every((placed) => placed.isHeaderRepeat)).toBe(false);
    expect(rowsOf(result).at(-1)).toMatchObject({ page: 2, lines: 14 });
  });

  test('keeps the header repeat above a row that fits the column without it before mode 15', () => {
    // 46pt are left in each column: 3 lines fit, and the repeat with 3 lines does not.
    const kept = row(lines(3, 'cell'), '<w:cantSplit/>');
    const content = table(row(para('head'), '<w:tblHeader/>'), row(para('first')), kept);
    const result = layout(43, content, { compatibilityMode: 14 });
    expect(rowsOf(result).map(({ page, lines: count }) => [page, count])).toEqual([
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 3],
    ]);
  });

  test('keeps a w:cantSplit row in the next column when that column has room', () => {
    const kept = row(lines(3, 'cell'), '<w:cantSplit/>');
    const result = layout(41, table(kept, kept));
    expect(rowsOf(result).map(({ page, lines: count }) => [page, count])).toEqual([
      [1, 3],
      [1, 3],
    ]);
    expect(rowsOf(result)[1]!.x).toBeGreaterThan(0);
  });
});
