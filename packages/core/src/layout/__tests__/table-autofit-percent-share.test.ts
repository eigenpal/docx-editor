import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';
import { equalShareSpannedWidths, equalShareWidenedWidths } from '../table-autofit-distribution.ts';

// A percentage AutoFit table whose every cell states a percentage width: once a column widens
// to its minimum, the other columns each give up an equal part of what it grew by. A column
// that part takes below its own minimum keeps the minimum, and the next column gives up the
// difference. The expected widths below hold to the 0.24pt their rules
// are placed at, in both the current and the legacy layout.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const near = (actual: readonly number[] | undefined, expected: readonly number[]) => {
  expect(actual).toBeDefined();
  expected.forEach((width, column) =>
    expect(Math.abs(actual![column]! - width)).toBeLessThan(0.25)
  );
};

test('the other columns give up equal parts, whatever their widths', () => {
  // 900/1000/1500/1600 of a 467.52pt table; the first column widens to an unbreakable word.
  near(
    equalShareWidenedWidths([84.15, 93.5, 140.25, 149.6], [196.56, 37.92, 14.16, 14.16]),
    [196.56, 55.92, 102.72, 112.32]
  );
  // Two columns widen; the two others give up the sum in equal parts.
  near(
    equalShareWidenedWidths([84.15, 46.75, 168.3, 168.3], [196.56, 76.8, 37.92, 14.16]),
    [196.56, 76.8, 96.96, 97.2]
  );
});

test('a column held at its minimum passes the rest to the next column', () => {
  near(
    equalShareWidenedWidths([84.15, 37.4, 172.98, 172.98], [196.56, 14.16, 37.92, 14.16]),
    [196.56, 14.16, 121.2, 135.6]
  );
  near(
    equalShareWidenedWidths([84.15, 65.45, 158.96, 158.96], [196.56, 37.92, 37.92, 14.16]),
    [196.56, 37.92, 111.6, 121.44]
  );
  // An 80% table.
  near(
    equalShareWidenedWidths([67.32, 74.8, 112.2, 119.68], [196.56, 37.92, 14.16, 14.16]),
    [196.56, 37.92, 62.88, 76.56]
  );
});

test('no rule settles a table whose last columns cannot give way', () => {
  expect(equalShareWidenedWidths([50, 50], [40, 40])).toBeUndefined();
  expect(equalShareWidenedWidths([10, 50, 20], [40, 10, 19])).toBeUndefined();
});

function widths(prefs: readonly number[], texts: readonly string[], options: Options = {}) {
  const rule = (side: string) => `<w:${side} w:val="single" w:sz="4"/>`;
  const sides = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(rule).join('');
  const grid = prefs.map((pref) => `<w:gridCol w:w="${Math.round((pref * 9000) / 5000)}"/>`);
  const type = options.cellType ?? 'pct';
  const cells = prefs.map(
    (pref, column) =>
      `<w:tc>${type === 'none' ? '' : `<w:tcPr><w:tcW w:w="${pref}" w:type="${type}"/></w:tcPr>`}` +
      `<w:p><w:r><w:t>${texts[column]}</w:t></w:r></w:p></w:tc>`
  );
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>` +
    `<w:tblBorders>${sides}</w:tblBorders></w:tblPr><w:tblGrid>${grid.join('')}</w:tblGrid>` +
    `<w:tr>${cells.join('')}</w:tr></w:tbl><w:p/></w:body></w:document>`;
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = layoutSemanticDocument(parsed.part, 0, {
    ...(options.mode !== undefined ? { compatibilityMode: options.mode } : {}),
    geometry: { width: 470, height: 700, margin: { top: 10, right: 10, bottom: 10, left: 20 } },
    measurer: createFixedMeasurer(5, 12),
  });
  const table = result.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  return table.rows[0]!.cells.map((cell) => cell.box.width);
}
interface Options {
  readonly mode?: number;
  readonly cellType?: 'pct' | 'dxa' | 'none';
}

const WIDE = 'x'.repeat(30);

test('columns with equal preferences stay equal, whatever their text', () => {
  for (const mode of [15, 14, undefined]) {
    const [first, ...rest] = widths(
      [900, 1366, 1366, 1366],
      [WIDE, 'ab', 'a few longer words', 'cd'],
      {
        mode,
      }
    );
    const total = first! + rest.reduce((sum, width) => sum + width, 0);
    expect(first!).toBeGreaterThan((total * 900) / 5000 + 20);
    expect(rest[1]!).toBeCloseTo(rest[0]!, 6);
    expect(rest[2]!).toBeCloseTo(rest[0]!, 6);
  }
});

test('unequal preferences give up the same width each', () => {
  const plain = widths([900, 1000, 1500, 1600], [WIDE, 'ab', 'cd', 'ef'], { mode: 15 });
  const texts = widths([900, 1000, 1500, 1600], [WIDE, 'a few longer words', 'cd', 'ef'], {
    mode: 15,
  });
  // The text in a column that gives way does not change the split.
  texts.forEach((width, column) => expect(width).toBeCloseTo(plain[column]!, 6));
  const total = plain.reduce((sum, width) => sum + width, 0);
  const lost = (column: number, pref: number) => (total * pref) / 5000 - plain[column]!;
  expect(lost(2, 1500)).toBeCloseTo(lost(1, 1000), 6);
  expect(lost(3, 1600)).toBeCloseTo(lost(1, 1000), 6);
});

test('cells without a preferred width stay sized by their content', () => {
  const texts = [WIDE, 'ab', 'a few longer words', 'cd'];
  const [, second, third] = widths([900, 1366, 1366, 1366], texts, { mode: 15, cellType: 'none' });
  expect(third! - second!).toBeGreaterThan(1);
});

// Cells that span columns (w:gridSpan, CT_DecimalNumber, ECMA-376 Part 1 §17.4.17) in a table
// where every w:tcW (CT_TblWidth, §17.4.71) and the w:tblW (§17.4.63) are percentages. AutoFit
// enlarges the columns of a spanning cell to its minimum (ST_TblLayoutType, §17.18.87).
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const exactly = (actual: readonly number[] | undefined, expected: readonly number[]) => {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((width, column) => expect(actual![column]!).toBeCloseTo(width, 6));
};

test('columns outside a widened span give up equal parts', () => {
  const columns = [105.386, 6.193, 24.973, 275.502];
  const need = 57.066;
  const widened = equalShareSpannedWidths(
    columns,
    [20, 0, 0, 20],
    [20, 6.193, 24.973, 20],
    [{ from: 1, count: 2, minimum: need }]
  )!;
  const share = (need - columns[1]! - columns[2]!) / 2;
  exactly(widened, [
    columns[0]! - share,
    (need * columns[1]!) / (columns[1]! + columns[2]!),
    (need * columns[2]!) / (columns[1]! + columns[2]!),
    columns[3]! - share,
  ]);
  // The edge of the last column, from the reference.
  expect(Math.abs(widened[0]! + need - 149.28)).toBeLessThan(0.25);
});

test('a column inside a widened span can narrow, and only the net gain counts', () => {
  const columns = [100, 6, 44, 150];
  const widened = equalShareSpannedWidths(
    columns,
    [20, 15, 11, 20],
    [20, 15, 11, 20],
    [{ from: 1, count: 2, minimum: 52 }]
  )!;
  exactly([widened[0]!, widened[3]!], [99, 149]);
  expect(widened[1]! + widened[2]!).toBeCloseTo(52, 6);
  expect(widened[1]!).toBeGreaterThanOrEqual(15);
  expect(widened[2]!).toBeLessThan(44);
});

test('columns without a cell of their own give way with the others', () => {
  // The last column needs 2pt more. Columns 1 and 2 have no cell of their own.
  const spans = [
    { from: 0, count: 2, minimum: 40 },
    { from: 1, count: 2, minimum: 30 },
  ];
  exactly(equalShareSpannedWidths([50, 40, 60, 30], [20, 0, 0, 32], [20, 40, 60, 32], spans), [
    50 - 2 / 3,
    40 - 2 / 3,
    60 - 2 / 3,
    32,
  ]);
  // A hairline column keeps a hairline and passes the rest to the next column.
  exactly(
    equalShareSpannedWidths([50, 1.5, 60, 30], [20, 0, 0, 33], [20, 1.5, 60, 33], spans),
    [49, 1, 58.5, 33]
  );
});

test('spans that the equal parts cannot hold keep the other fit', () => {
  const columns = [50, 40, 60, 30];
  const settle = (...spans: { from: number; count: number; minimum: number }[]) =>
    equalShareSpannedWidths(columns, [20, 0, 0, 30], columns, spans);
  // The first two columns give up 10pt that their own spanning cell needs.
  expect(
    settle({ from: 0, count: 2, minimum: 88 }, { from: 2, count: 2, minimum: 100 })
  ).toBeUndefined();
  // Two spans that share a column both need more.
  expect(
    settle({ from: 0, count: 2, minimum: 95 }, { from: 1, count: 2, minimum: 110 })
  ).toBeUndefined();
  // A span across the whole table, and spans that leave the grid.
  expect(settle({ from: 0, count: 4, minimum: 200 })).toBeUndefined();
  expect(settle({ from: 3, count: 2, minimum: 100 })).toBeUndefined();
  // Nothing widens.
  expect(settle({ from: 0, count: 2, minimum: 80 })).toBeUndefined();
});

test('a wider span that a narrower one already widens adds no gain', () => {
  const settled = equalShareSpannedWidths(
    [50, 40, 60, 30],
    [0, 0, 0, 0],
    [50, 40, 60, 30],
    [
      { from: 0, count: 2, minimum: 100 },
      { from: 0, count: 3, minimum: 154 },
    ]
  )!;
  expect(sum(settled.slice(0, 2))).toBeCloseTo(100, 6);
  exactly(settled.slice(2), [55, 25]);
});

interface SpannedCell {
  readonly text?: string;
  readonly pct: number;
  readonly span?: number;
  readonly type?: string;
  readonly extra?: string;
}

/** The painted cell widths of a 5000-fiftieths table whose grid takes 400/600/1400/3000/3600. */
function spannedTable(
  rows: readonly (readonly SpannedCell[])[],
  {
    mode = 15,
    table = '<w:tblW w:w="5000" w:type="pct"/>',
    view = 'all-markup' as 'all-markup' | 'proposed',
  } = {}
) {
  const cell = ({ text = 'c', pct, span = 1, type = 'pct', extra = '' }: SpannedCell) =>
    `<w:tc><w:tcPr><w:tcW w:w="${pct}" w:type="${type}"/>` +
    (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
    `${extra}</w:tcPr><w:p>${text.startsWith('<') ? text : `<w:r><w:t>${text}</w:t></w:r>`}</w:p></w:tc>`;
  const grid = [400, 600, 1400, 3000, 3600];
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>${table}</w:tblPr>` +
    `<w:tblGrid>${grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
    rows.map((cells) => `<w:tr>${cells.map(cell).join('')}</w:tr>`).join('') +
    '</w:tbl><w:p/></w:body></w:document>';
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = layoutSemanticDocument(parsed.part, 0, {
    compatibilityMode: mode,
    displayMode: view,
    geometry: { width: 470, height: 700, margin: { top: 10, right: 10, bottom: 10, left: 10 } },
    measurer: createFixedMeasurer(5, 12),
  });
  const placed = result.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  return placed.rows.map((row) => row.cells.map((entry) => entry.box.width));
}
// 20/30/70/150/180pt of a 450pt table: a fiftieth of a percent is 0.09pt.
const spanning = (text: string, type?: string): SpannedCell[] => [
  { pct: 556, span: 2, text, ...(type ? { type } : {}) },
  { pct: 778 },
  { pct: 1667 },
  { pct: 2000 },
];
const PLAIN: SpannedCell[] = [{ pct: 1333, span: 3 }, { pct: 1667 }, { pct: 2000 }];

test('a spanning cell widens its columns, and the others give up the same width', () => {
  for (const mode of [14, 15]) {
    const before = spannedTable([spanning('c'), PLAIN], { mode });
    const after = spannedTable([spanning('x'.repeat(16)), PLAIN], { mode });
    const lost = [1, 2, 3].map((index) => before[0]![index]! - after[0]![index]!);
    expect(after[0]![0]! - before[0]![0]!).toBeCloseTo(sum(lost), 4);
    expect(lost[0]!).toBeGreaterThan(5);
    expect(lost[1]!).toBeCloseTo(lost[0]!, 4);
    expect(lost[2]!).toBeCloseTo(lost[0]!, 4);
    expect(sum(after[0]!)).toBeCloseTo(sum(before[0]!), 4);
  }
});

test('hidden tracked text in a column keeps its room beside a widened span', () => {
  const deleted =
    `<w:del w:id="1" w:author="A"><w:r><w:delText>${'x'.repeat(45)}</w:delText></w:r></w:del>` +
    '<w:r><w:t>c</w:t></w:r>';
  const rows = [spanning('x'.repeat(16)), [...PLAIN.slice(0, 2), { pct: 2000, text: deleted }]];
  const [all, proposed] = (['all-markup', 'proposed'] as const).map((view) =>
    spannedTable(rows, { view })
  );
  expect(all![1]![2]!).toBeGreaterThan(185);
  proposed!.forEach((row, index) => exactly(row, all![index]!));
});

test('other tables with spanning cells keep their fit', () => {
  const word = 'x'.repeat(16);
  const lost = (rows: readonly (readonly SpannedCell[])[], options = {}) => {
    const plain = rows.map((cells) => cells.map((entry) => ({ ...entry, text: 'c' })));
    const before = spannedTable(plain, options)[0]!;
    const after = spannedTable(rows, options)[0]!;
    return [1, 2, 3].map((index) => before[index]! - after[index]!);
  };
  // One cell without a percentage, in the first row or in a vertical merge continuation.
  const continued: SpannedCell[] = [
    { pct: 1333, span: 3 },
    { pct: 1667 },
    { pct: 3600, type: 'dxa', extra: '<w:vMerge/>' },
  ];
  const others: (readonly [readonly (readonly SpannedCell[])[], object])[] = [
    [[spanning(word, 'auto'), PLAIN], {}],
    [[spanning(word), continued], {}],
    [[spanning(word), PLAIN], { table: '<w:tblW w:w="9000" w:type="dxa"/>' }],
  ];
  for (const [rows, options] of others) {
    const parts = lost(rows, options);
    expect(parts[2]! - parts[0]!).toBeGreaterThan(1);
  }
});
