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
/** `w:trHeight` for a minimum height of `count` lines. */
const atLeast = (count: number) =>
  `<w:trHeight w:val="${count * LINE_PT * 20}" w:hRule="atLeast"/>`;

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

  test('moves a row with an exact height past columns that would cut it off', () => {
    // 88pt are left in each column and the row needs 140pt.
    for (const columns of [2, 3]) {
      const result = layout(40, table(row(para('cell'), exactly(10))), { columns });
      expect(rowsOf(result)).toEqual([{ page: 2, x: 0, y: 0, lines: 1 }]);
    }
  });

  test('gives each row with an exact height over the page a column of the next page', () => {
    const tall = row(para('cell'), exactly(50));
    const result = layout(20, table(tall, tall), { columns: 4 });
    expect(rowsOf(result).map(({ page, x, y }) => [page, x, y])).toEqual([
      [2, 0, 0],
      [2, 126, 0],
    ]);
  });

  test('keeps a row with an exact height in the next column when that column has room', () => {
    const content = table(row(lines(2, 'first')), row(para('cell'), exactly(6)));
    const result = layout(40, content);
    expect(rowsOf(result)).toMatchObject([
      { page: 1, x: 0 },
      { page: 1, x: 252, y: 40 * LINE_PT },
    ]);
  });

  for (const compatibilityMode of [14, 15]) {
    const mode = `in mode ${compatibilityMode}`;

    test(`moves a row past columns that cannot hold its minimum height ${mode}`, () => {
      const cell = row(para('cell'), atLeast(10));
      const options = { columns: 3, compatibilityMode };
      expect(rowsOf(layout(40, table(cell), options))).toEqual([{ page: 2, x: 0, y: 0, lines: 1 }]);
      const second = rowsOf(layout(38, table(row(para('first')), cell), options));
      expect(second).toMatchObject([
        { page: 1, x: 0 },
        { page: 2, x: 0, y: 0 },
      ]);
    });

    test(`moves a row with a minimum height over the page to the next page ${mode}`, () => {
      const content = table(row(para('cell'), atLeast(50)));
      const [first] = rowsOf(layout(40, content, { compatibilityMode }));
      expect(first).toMatchObject({ page: 2, x: 0, y: 0 });
    });

    test(`keeps a row in the next column that holds its minimum height ${mode}`, () => {
      const content = table(row(lines(2, 'first')), row(para('cell'), atLeast(6)));
      expect(rowsOf(layout(40, content, { compatibilityMode }))).toMatchObject([
        { page: 1, x: 0 },
        { page: 1, x: 252, y: 40 * LINE_PT },
      ]);
    });

    for (const [name, trPr] of [
      ['w:cantSplit', '<w:cantSplit/>'],
      ['exact-height', exactly(8)],
      ['minimum-height', atLeast(8)],
    ] as const) {
      test(`places the header rows above a ${name} row on the next page ${mode}`, () => {
        const content = table(row(para('head'), '<w:tblHeader/>'), row(lines(8, 'cell'), trPr));
        const placed = rowsOf(layout(42, content, { columns: 3, compatibilityMode }));
        // Before mode 15 the authored header stays, and the next page repeats it.
        const authored = compatibilityMode < 15 ? [{ page: 1, x: 0, y: 42 * LINE_PT }] : [];
        expect(placed).toMatchObject([
          ...authored,
          { page: 2, x: 0, y: 0, lines: 1 },
          { page: 2, x: 0, y: LINE_PT, lines: 8 },
        ]);
      });
    }
  }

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

  for (const compatibilityMode of [14, 15]) {
    const mode = `in mode ${compatibilityMode}`;

    for (const [name, trPr] of [
      ['w:cantSplit', '<w:cantSplit/>'],
      ['exact-height', exactly(3)],
      ['minimum-height', atLeast(3)],
    ] as const) {
      test(`moves a ${name} row that fits a column only without the header repeat ${mode}`, () => {
        // 46pt are left in each column: 3 lines fit, and the repeat with 3 lines does not.
        const cell = row(lines(3, 'cell'), trPr);
        const content = table(row(para('head'), '<w:tblHeader/>'), row(para('first')), cell);
        const placed = rowsOf(layout(43, content, { columns: 3, compatibilityMode }));
        expect(placed.map(({ page, x, lines: count }) => [page, x, count])).toEqual([
          [1, 0, 1],
          [1, 0, 1],
          [2, 0, 1],
          [2, 0, 3],
        ]);
      });
    }

    test(`moves rows that keep with the next row past columns that cannot hold them ${mode}`, () => {
      // 88pt are left in each column, and the two rows need 112pt.
      const next = Array.from({ length: 4 }, () => para('kept', '<w:keepNext/>')).join('');
      const group = [row(next), row(lines(4, 'cell'), '<w:cantSplit/>')];
      const options = { columns: 3, compatibilityMode };
      const moved = [
        { page: 2, x: 0, y: 0 },
        { page: 2, x: 0, y: 4 * LINE_PT },
      ];
      expect(rowsOf(layout(40, table(...group), options))).toMatchObject(moved);
      const below = table(row(lines(2, 'top')), ...group);
      expect(rowsOf(layout(40, below, options))).toMatchObject([{ page: 1, x: 0 }, ...moved]);
    });

    test(`keeps rows that keep with the next row in a column that holds them ${mode}`, () => {
      const kept = row(para('kept', '<w:keepNext/>'));
      const content = table(row(lines(4, 'top')), kept, row(lines(3, 'cell'), '<w:cantSplit/>'));
      const [, ...group] = rowsOf(layout(40, content, { compatibilityMode }));
      expect(group).toMatchObject([
        { page: 1, x: 252 },
        { page: 1, x: 252 },
      ]);
    });
  }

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

describe('an exact-height row in balanced columns below other text', () => {
  // Another continuous section follows, so the columns share their content evenly.
  const balanced = (count: number, below: number, compatibilityMode: number) =>
    rowsOf(
      layout(
        40,
        table(...Array.from({ length: count }, () => row(lines(10, 'cell'), exactly(10)))) +
          lines(below, 'after') +
          para('balanced', section(3)),
        { columns: 1, compatibilityMode }
      )
    );

  test.each([14, 15])('stays whole on the next page in mode %i', (mode) => {
    for (const below of [0, 6]) {
      expect(balanced(1, below, mode)).toEqual([{ page: 2, x: 0, y: 0, lines: 10 }]);
    }
  });

  test.each([14, 15])('takes a column for each row in mode %i', (mode) => {
    expect(balanced(2, 2, mode)).toEqual([
      { page: 2, x: 0, y: 0, lines: 10 },
      { page: 2, x: expect.any(Number), y: 0, lines: 10 },
    ]);
  });
});

describe('a header that no page holds together with the row below it', () => {
  const tallHeader = (height: string, compatibilityMode: number) =>
    rowsOf(
      layout(16, table(row(lines(20, 'head'), '<w:tblHeader/>'), row(lines(28, 'cell'), height)), {
        columns: 3,
        compatibilityMode,
      })
    );

  test.each(['<w:cantSplit/>', exactly(28)])('the row still takes the next page: %s', (height) => {
    expect(tallHeader(height, 15)).toEqual([
      { page: 1, x: 0, y: 16 * LINE_PT, lines: 20 },
      { page: 2, x: 0, y: 0, lines: 28 },
    ]);
    // Before mode 15 the header repeats there, and the row runs past the margin below it.
    expect(tallHeader(height, 14)).toEqual([
      { page: 1, x: 0, y: 16 * LINE_PT, lines: 20 },
      { page: 2, x: 0, y: 0, lines: 20 },
      { page: 2, x: 0, y: 20 * LINE_PT, lines: 28 },
    ]);
  });
});
