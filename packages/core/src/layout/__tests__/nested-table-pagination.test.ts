import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { applyTreeOp, type TreeDocOp } from '../../store/store/tree-ops.ts';
import { createLayoutSession, layoutSemanticDocument, linesOf } from '../index.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (content: string, properties = '') =>
  `<w:tr><w:trPr>${properties}</w:trPr><w:tc>${content}</w:tc></w:tr>`;
const table = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="1800" w:type="dxa"/>
  <w:tblCellMar>${['top', 'bottom', 'left', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('')}</w:tblCellMar>
  </w:tblPr><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid>${rows}</w:tbl>`;
const options = {
  geometry: { width: 120, height: 60, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  measurer: {
    measure: (text: string) => text.length * 4,
    lineMetrics: () => ({ height: 10, baseline: 8 }),
  },
};
function source(inner: string, outerProperties = '', prefixes = 3) {
  const prefix = Array.from({ length: prefixes }, (_, i) => p(`prefix ${i}`)).join('');
  const xml = `<w:document xmlns:w="${W}"><w:body>${prefix}
    ${table(row(inner, outerProperties))}${p('after')}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const ordinary = () => table(Array.from({ length: 5 }, (_, i) => row(p(`inner ${i}`))).join(''));

test('nested rows fill the remaining band and resume without duplicates or changed source', () => {
  const part = source(ordinary());
  const original = serializeOoxmlPart(part);
  const layout = layoutSemanticDocument(part, 0, options);
  expect(layout.pages).toHaveLength(2);
  const nested = layout.pages.flatMap((page) =>
    page.fragments.flatMap((block) =>
      block.kind === 'table'
        ? block.rows.flatMap((row) =>
            row.cells.flatMap((cell) =>
              cell.blocks.filter((child): child is TableFragmentRecord => child.kind === 'table')
            )
          )
        : []
    )
  );
  expect(nested.map((t) => t.rows.length)).toEqual([3, 2]);
  expect(nested.map((t) => t.fragmentIndex)).toEqual([0, 1]);
  expect(new Set(nested.map((t) => t.id)).size).toBe(2);
  expect(nested.flatMap((t) => t.rows.map((row) => row.rowIndex))).toEqual([0, 1, 2, 3, 4]);
  expect(nested.map((t) => [t.box.y, t.box.height])).toEqual([
    [30, 30],
    [0, 20],
  ]);
  const lines = linesOf(layout);
  expect(lines.map((line) => line.spans.map((span) => span.text).join(''))).toEqual([
    'prefix 0',
    'prefix 1',
    'prefix 2',
    'inner 0',
    'inner 1',
    'inner 2',
    'inner 3',
    'inner 4',
    'after',
  ]);
  expect(new Set(lines.map((line) => line.id)).size).toBe(lines.length);
  expect(serializeOoxmlPart(part)).toBe(original);
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...options, session }).pages).toEqual(
      layout.pages
    );
});

test('an atomic outer row still carries its nested table whole', () => {
  const layout = layoutSemanticDocument(source(ordinary(), '<w:cantSplit/>'), 0, options);
  expect(layout.pages).toHaveLength(2);
  expect(layout.pages[0]!.fragments.every((block) => block.kind !== 'table')).toBe(true);
});

test('a nested row that cannot start here moves whole before its later rows continue', () => {
  const inner = table(row(p('a') + p('b') + p('c') + p('d'), '<w:cantSplit/>') + row(p('e')));
  const layout = layoutSemanticDocument(source(inner), 0, options);
  expect(layout.pages[0]!.fragments.every((block) => block.kind !== 'table')).toBe(true);
  expect(linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''))).toEqual([
    'prefix 0',
    'prefix 1',
    'prefix 2',
    'a',
    'b',
    'c',
    'd',
    'e',
    'after',
  ]);
});

const texts = (layout: ReturnType<typeof layoutSemanticDocument>) =>
  linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => p(`${prefix}${i}`)).join('');
const nestedFragments = (layout: Pick<ReturnType<typeof layoutSemanticDocument>, 'pages'>) =>
  layout.pages.flatMap((page) =>
    page.fragments.flatMap((block) =>
      block.kind === 'table'
        ? block.rows.flatMap((row) =>
            row.cells.flatMap((cell) =>
              cell.blocks.filter((child): child is TableFragmentRecord => child.kind === 'table')
            )
          )
        : []
    )
  );

// A nested table (`w:tbl`, `CT_Tbl`, ECMA-376 Part 1 §17.4.37) breaks between rows where the band
// ends, and its header rows do not repeat (`w:tblHeader`, `CT_OnOff`, §17.4.49). From
// compatibility mode 15 on (`w:compatSetting`, `CT_CompatSetting`, §17.15.3.4), the table moves
// whole when only some of its header rows fit, or when all of them fit but no part of the row after
// them does. Modes 14 and 11 keep the header rows that fit.
// Each test checks the rows that fit on each page.
// `nested-heading-row-break.test.ts` covers a page end inside a header row.
const HEADER = '<w:tblHeader/>';
const headed = (headers: number, count: number) =>
  table(
    Array.from({ length: count }, (_, i) => row(p(`T${i}`), i < headers ? HEADER : '')).join('')
  );
/** The nested row ordinals on each page. */
const nestedRows = (layout: ReturnType<typeof layoutSemanticDocument>) =>
  nestedFragments(layout).map((fragment) => fragment.rows.map((placed) => placed.rowIndex));
const expectNoRepeat = (layout: ReturnType<typeof layoutSemanticDocument>, count: number) => {
  expect(texts(layout).filter((text) => text.startsWith('T'))).toEqual(
    Array.from({ length: count }, (_, i) => `T${i}`)
  );
  const rows = nestedFragments(layout).flatMap((fragment) => fragment.rows);
  expect(rows.some((placed) => placed.isHeaderRepeat)).toBe(false);
};

// The rows of a four-row nested table on page 1 and on page 2. A page holds six 10pt lines.
const THREE_THEN_ONE: number[][] = [[0, 1, 2], [3]];
const TWO_THEN_TWO: number[][] = [
  [0, 1],
  [2, 3],
];
const ONE_THEN_THREE: number[][] = [[0], [1, 2, 3]];
const ALL_ON_PAGE_2: number[][] = [[], [0, 1, 2, 3]];
/** Leading lines, header rows, the breaks in modes 14 and 11, and the breaks in mode 15. */
const HEADER_BREAKS = [
  [3, 0, THREE_THEN_ONE, THREE_THEN_ONE],
  [3, 1, THREE_THEN_ONE, THREE_THEN_ONE],
  [3, 2, THREE_THEN_ONE, THREE_THEN_ONE],
  [4, 0, TWO_THEN_TWO, TWO_THEN_TWO],
  [4, 1, TWO_THEN_TWO, TWO_THEN_TWO],
  [4, 2, TWO_THEN_TWO, ALL_ON_PAGE_2],
  [5, 0, ONE_THEN_THREE, ONE_THEN_THREE],
  [5, 1, ONE_THEN_THREE, ALL_ON_PAGE_2],
  [5, 2, ONE_THEN_THREE, ALL_ON_PAGE_2],
] as const;

for (const compatibilityMode of [15, 14, 11])
  for (const [prefixes, headers, legacy, modern] of HEADER_BREAKS)
    test(`a nested table with ${headers} header rows below ${prefixes} lines in mode ${compatibilityMode}`, () => {
      const at = { ...options, compatibilityMode };
      const expected = compatibilityMode === 15 ? modern : legacy;
      const part = source(headed(headers, 4), '', prefixes);
      const original = serializeOoxmlPart(part);
      const layout = layoutSemanticDocument(part, 0, at);
      expect(layout.pages).toHaveLength(2);
      // A page without nested rows holds no part of the outer table either.
      expect(
        layout.pages.map((page) => page.fragments.some((block) => block.kind === 'table'))
      ).toEqual(expected.map((rows) => rows.length > 0));
      expect(
        layout.pages.map((page) =>
          nestedFragments({ pages: [page] }).map((t) => ({
            rows: t.rows.map((placed) => placed.rowIndex),
            y: t.box.y,
            height: t.box.height,
          }))
        )
      ).toEqual(
        expected.map((rows, page) =>
          rows.length === 0
            ? []
            : [{ rows, y: page === 0 ? prefixes * 10 : 0, height: rows.length * 10 }]
        )
      );
      expectNoRepeat(layout, 4);
      expect(serializeOoxmlPart(part)).toBe(original);
      const session = createLayoutSession();
      for (let revision = 0; revision < 2; revision++)
        expect(layoutSemanticDocument(part, revision, { ...at, session }).pages).toEqual(
          layout.pages
        );
    });

test('w:cantSplit on the outer row still moves a nested table with header rows whole', () => {
  // `w:cantSplit` (`CT_OnOff`, ECMA-376 Part 1 §17.4.6).
  for (const compatibilityMode of [15, 14, 11])
    for (const headers of [1, 2]) {
      const part = source(headed(headers, 4), '<w:cantSplit/>');
      const layout = layoutSemanticDocument(part, 0, { ...options, compatibilityMode });
      expect(layout.pages).toHaveLength(2);
      expect(layout.pages[0]!.fragments.every((block) => block.kind !== 'table')).toBe(true);
      expect(nestedRows(layout)).toEqual([[0, 1, 2, 3]]);
      expectNoRepeat(layout, 4);
    }
});

test('a nested header table splits below earlier outer rows and a line in its cell', () => {
  // 24 lines on a page. The outer rows and the leading line take `before + 1` of them.
  const geometry = { ...options.geometry, height: 240 };
  const float =
    '<w:tblPr><w:tblpPr w:horzAnchor="margin" w:vertAnchor="page" w:tblpX="40" w:tblpY="1"/>';
  for (const compatibilityMode of [15, 14])
    for (const floating of [false, true])
      for (const headers of [0, 1, 2])
        for (const [before, onFirstPage] of [
          [9, 14],
          [15, 8],
        ] as const) {
          const plain = table(
            Array.from({ length: before }, (_, i) => row(p(`P${i}`))).join('') +
              row(p('lead') + headed(headers, 18) + many('U', 10))
          );
          const outer = floating ? plain.replace('<w:tblPr>', float) : plain;
          const xml = `<w:document xmlns:w="${W}"><w:body>${outer}${p('after')}</w:body></w:document>`;
          const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
          if (!result.ok) throw new Error(result.reason);
          const layout = layoutSemanticDocument(result.part, 0, {
            ...options,
            geometry,
            compatibilityMode,
          });
          const label = { compatibilityMode, floating, headers, before };
          const all = Array.from({ length: 18 }, (_, i) => i);
          expect({ ...label, pages: layout.pages.length, rows: nestedRows(layout) }).toEqual({
            ...label,
            pages: 2,
            rows: [all.slice(0, onFirstPage), all.slice(onFirstPage)],
          });
          expectNoRepeat(layout, 18);
        }
});

test('edits move the break of a nested header table as a fresh layout does', () => {
  let part = source(headed(2, 4));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = layoutSemanticDocument(part, 0, { ...options, session, cache });
  const prefix = first.pages[0]!.fragments[0]!;
  const header = nestedFragments(first)[0]!.rows[0]!.cells[0]!.blocks[0]!;
  if (prefix.kind !== 'paragraph' || header.kind !== 'paragraph')
    throw new Error('expected paragraphs');
  // The text before the table grows to two lines and back. Then the first header row grows.
  const edits: [TreeDocOp, number[][]][] = [
    [
      { op: 'insertText', paragraphId: prefix.paragraphId, offset: 8, text: 'x'.repeat(25) },
      [
        [0, 1],
        [2, 3],
      ],
    ],
    [{ op: 'deleteText', paragraphId: prefix.paragraphId, start: 8, end: 33 }, [[0, 1, 2], [3]]],
    [
      { op: 'insertText', paragraphId: header.paragraphId, offset: 2, text: ' xxxxx'.repeat(5) },
      [
        [0, 1],
        [2, 3],
      ],
    ],
  ];
  for (const [index, [op, expected]] of edits.entries()) {
    const edit = applyTreeOp(part, op);
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const warm = layoutSemanticDocument(part, index + 1, { ...options, session, cache });
    const cold = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!cold.ok) throw new Error(cold.reason);
    expect(warm.pages).toEqual(layoutSemanticDocument(cold.part, 0, options).pages);
    expect(nestedRows(warm)).toEqual(expected);
  }
});

test('a nested row taller than the page splits inside its cell where it starts', () => {
  const part = source(table(row(p('first')) + row(many('x', 9)) + row(p('last'))));
  const layout = layoutSemanticDocument(part, 0, options);
  expect(texts(layout)).toEqual([
    'prefix 0',
    'prefix 1',
    'prefix 2',
    'first',
    ...Array.from({ length: 9 }, (_, i) => `x${i}`),
    'last',
    'after',
  ]);
  const nested = nestedFragments(layout);
  // The tall row starts below `first` on page 1 and continues on the next page.
  expect(nested[0]!.rows.map((row) => [row.rowIndex, row.hasContinuation === true])).toEqual([
    [0, false],
    [1, true],
  ]);
  expect(nested[1]!.rows[0]!.rowIndex).toBe(1);
  for (const page of layout.pages)
    for (const block of page.fragments)
      expect(block.box.y + block.box.height).toBeLessThanOrEqual(60.001);
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...options, session }).pages).toEqual(
      layout.pages
    );
});

test('a nested header table taller than a fresh page splits instead of failing', () => {
  const inner = table(row(p('head'), '<w:tblHeader/>') + row(many('y', 8)));
  const xml = `<w:document xmlns:w="${W}"><w:body>${table(row(inner))}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, options);
  expect(texts(layout)).toEqual(['head', ...Array.from({ length: 8 }, (_, i) => `y${i}`), '']);
  expect(layout.pages).toHaveLength(2);
});

const mergeCell = (content: string, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="900" w:type="dxa"/>${merge}</w:tcPr>${content}</w:tc>`;
/** Two rows whose first cells merge vertically under `head`. */
const mergedPair = (head: string, first: string, second: string) =>
  `<w:tr>${mergeCell(p(head), '<w:vMerge w:val="restart"/>')}${mergeCell(p(first))}</w:tr>` +
  `<w:tr>${mergeCell('<w:p/>', '<w:vMerge/>')}${mergeCell(p(second))}</w:tr>`;
const mergedTable = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="1800" w:type="dxa"/>
  <w:tblCellMar>${['top', 'bottom', 'left', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('')}</w:tblCellMar>
  </w:tblPr><w:tblGrid><w:gridCol w:w="900"/><w:gridCol w:w="900"/></w:tblGrid>${rows}</w:tbl>`;
const merged = () => mergedTable(mergedPair('m', 'a0', 'a1') + mergedPair('n', 'a2', 'a3'));

test('a nested table with vertical merges breaks between the rows of a merge', () => {
  // The nested table breaks where the band ends, here between the head row of the second
  // merge and the row that continues it. It does not move the table whole.
  const part = source(merged());
  const layout = layoutSemanticDocument(part, 0, options);
  expect(layout.pages).toHaveLength(2);
  expect(texts(layout)).toEqual([
    'prefix 0',
    'prefix 1',
    'prefix 2',
    'm',
    'a0',
    'a1',
    'n',
    'a2',
    'a3',
    'after',
  ]);
  const nested = nestedFragments(layout);
  expect(nested.map((t) => t.rows.map((row) => row.rowIndex))).toEqual([
    [0, 1, 2],
    [2, 3],
  ]);
  expect(nested.map((t) => [t.box.y, t.box.height])).toEqual([
    [30, 30],
    [0, 10],
  ]);
  // The head keeps its text on the first page. The merged cell continues on the next page
  // as an empty cell in a carried copy of its head row, which takes no height.
  const head = nested[0]!.rows[2]!.cells[0]!;
  expect([head.rowSpan, head.box.height]).toEqual([1, 10]);
  const carried = nested[1]!.rows[0]!.cells[0]!;
  expect(carried.blocks).toEqual([]);
  expect([carried.vMergeContinue, carried.paintInert === true, carried.box.height]).toEqual([
    false,
    false,
    10,
  ]);
  expect(nested[1]!.rows.map((row) => row.box.height)).toEqual([0, 10]);
  // The first merge fits the band, so it stays one cell over both of its rows.
  expect(nested[0]!.rows[0]!.cells[0]!.rowSpan).toBe(2);
  for (const page of layout.pages)
    for (const block of page.fragments)
      expect(block.box.y + block.box.height).toBeLessThanOrEqual(60.001);
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...options, session }).pages).toEqual(
      layout.pages
    );
});

test('edits move the break inside a nested merge as a fresh layout does', () => {
  let part = source(merged());
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = layoutSemanticDocument(part, 0, { ...options, session, cache });
  const prefix = first.pages[0]!.fragments[0]!;
  const head = nestedFragments(first)[0]!.rows[2]!.cells[0]!.blocks[0]!;
  if (prefix.kind !== 'paragraph' || head.kind !== 'paragraph')
    throw new Error('expected paragraphs');
  // The first paragraph grows to two lines, then to three, and then shrinks back to one.
  // Then the head of the second merge grows taller than its own row. That edit checks only
  // that the edited layout equals a fresh one.
  const edits: TreeDocOp[] = [
    { op: 'insertText', paragraphId: prefix.paragraphId, offset: 8, text: 'x'.repeat(25) },
    { op: 'insertText', paragraphId: prefix.paragraphId, offset: 33, text: 'x'.repeat(5) },
    { op: 'deleteText', paragraphId: prefix.paragraphId, start: 8, end: 38 },
    { op: 'insertText', paragraphId: head.paragraphId, offset: 1, text: ' nnnnnnnnnnn' },
  ];
  const breaks: number[][][] = [];
  for (const [index, op] of edits.entries()) {
    const edit = applyTreeOp(part, op);
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const warm = layoutSemanticDocument(part, index + 1, { ...options, session, cache });
    const cold = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!cold.ok) throw new Error(cold.reason);
    expect(warm.pages).toEqual(layoutSemanticDocument(cold.part, 0, options).pages);
    breaks.push(nestedFragments(warm).map((t) => t.rows.map((row) => row.rowIndex)));
  }
  expect(breaks.slice(0, 3)).toEqual([
    [
      [0, 1],
      [2, 3],
    ],
    [[0], [0, 1, 2, 3]],
    [
      [0, 1, 2],
      [2, 3],
    ],
  ]);
});

test('merged header rows of a nested table break where merged body rows break', () => {
  // `w:vMerge` (`CT_VMerge`, ECMA-376 Part 1 §17.4.84) from a header row joins the header rows.
  const withHeader = merged().replace('<w:tr>', `<w:tr><w:trPr>${HEADER}</w:trPr>`);
  expect(withHeader).not.toBe(merged());
  for (const prefixes of [3, 4, 5]) {
    const layout = layoutSemanticDocument(source(withHeader, '', prefixes), 0, options);
    const plain = layoutSemanticDocument(source(merged(), '', prefixes), 0, options);
    expect(nestedRows(layout)).toEqual(nestedRows(plain));
    expect(nestedFragments(layout).map((t) => t.box)).toEqual(
      nestedFragments(plain).map((t) => t.box)
    );
    expect(texts(layout)).toEqual(texts(plain));
    expect(
      nestedFragments(layout).some((t) => t.rows.some((placed) => placed.isHeaderRepeat))
    ).toBe(false);
  }
});

/** A plain row, then a merge whose head holds three lines over two one-line rows. */
const tallMerge = (rule: string) => {
  const tr = (cells: string) => `<w:tr><w:trPr>${rule}</w:trPr>${cells}</w:tr>`;
  return mergedTable(
    tr(mergeCell(p('r0')) + mergeCell(p('s0'))) +
      tr(
        mergeCell(p('m1') + p('m2') + p('m3'), '<w:vMerge w:val="restart"/>') + mergeCell(p('s1'))
      ) +
      tr(mergeCell('<w:p/>', '<w:vMerge/>') + mergeCell(p('s2')))
  );
};

for (const [name, rule, rows] of [
  [
    'auto',
    '',
    [
      [0, 1, 2],
      [1, 2],
    ],
  ],
  [
    'exact',
    '<w:trHeight w:val="240" w:hRule="exact"/>',
    [
      [0, 1],
      [1, 2],
    ],
  ],
] as const) {
  test(`a merge whose text outgrows its head row breaks beside its rows (${name} rows)`, () => {
    const part = source(tallMerge(rule));
    const layout = layoutSemanticDocument(part, 0, options);
    const nested = nestedFragments(layout);
    // The merged text starts beside its first row and continues beside its last row.
    expect(nested.map((t) => t.rows.map((row) => row.rowIndex))).toEqual(rows.map((r) => [...r]));
    expect(texts(layout)).toEqual(
      expect.arrayContaining(['r0', 's0', 'm1', 'm2', 'm3', 's1', 's2'])
    );
    expect(nested[1]!.rows[0]!.cells[0]!.rowSpan).toBe(2);
    const session = createLayoutSession();
    for (let revision = 0; revision < 2; revision++)
      expect(layoutSemanticDocument(part, revision, { ...options, session }).pages).toEqual(
        layout.pages
      );
  });
}
