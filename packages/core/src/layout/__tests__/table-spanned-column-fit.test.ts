// A column that only spanning cells cover has no content minimum of its own, so it gives way
// when an automatic-width table has to narrow. See w:tcW (CT_TblWidth, ECMA-376 Part 1
// §17.4.71), w:gridSpan (CT_DecimalNumber, §17.4.17), w:tblLayout (CT_TblLayoutType, §17.4.52),
// and ST_TblLayoutType (§17.18.87).
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { TextMeasurer } from '../semantic-records.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';

const NAMESPACES = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
].join(' ');
const AUTO = '<w:tblW w:w="0" w:type="auto"/>';
const MARGINS =
  '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>';
const SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
const RULES = `<w:tblBorders>${SIDES.map((side) => `<w:${side} w:val="single" w:sz="4"/>`).join('')}</w:tblBorders>`;
const TEXT_WIDTH = 468;
const MARGIN = 5.4;
/** What a column without content of its own keeps. */
const HAIRLINE = 1;

/** 12pt sans-serif advances: 6.674pt for a digit and 8.004pt for a capital letter. */
const advance = (text: string) =>
  [...text].reduce((sum, char) => sum + (/[0-9]/.test(char) ? 6.674 : 8.004), 0);
const measurer: TextMeasurer = {
  measure: advance,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const picture = (widthPt: number) => {
  const extent = `cx="${Math.round(widthPt * 12700)}" cy="127000"`;
  return (
    `<w:r><w:drawing><wp:inline><wp:extent ${extent}/><wp:docPr id="1" name="p"/><a:graphic>` +
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
    '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    `<a:blip r:embed="rId1"/></pic:blipFill><pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm>` +
    '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline>' +
    '</w:drawing></w:r>'
  );
};
type Cell = readonly [twips: number, span?: number, content?: string, cellProperties?: string];
const cell = ([width, span = 1, content = run('A20'), extra = '']: Cell, type = 'dxa') =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="${type}"/>` +
  (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
  `${extra}</w:tcPr><w:p>${content}</w:p></w:tc>`;
const row = (...cells: Cell[]) => `<w:tr>${cells.map((entry) => cell(entry)).join('')}</w:tr>`;

interface Options {
  readonly mode?: number;
  readonly tblPr?: string;
  readonly view?: 'all-markup' | 'proposed' | 'original';
  readonly measurer?: TextMeasurer;
}

function layout(grid: readonly number[], rows: string, options: Options = {}) {
  const read = readOoxmlPart(
    `<w:document ${NAMESPACES}><w:body><w:tbl><w:tblPr>${options.tblPr ?? AUTO + RULES}` +
      `${MARGINS}</w:tblPr><w:tblGrid>` +
      grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('') +
      `</w:tblGrid>${rows}</w:tbl><w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const table = layoutSemanticDocument(read.part, 1, {
    measurer: options.measurer ?? measurer,
    compatibilityMode: options.mode ?? 15,
    displayMode: options.view ?? 'all-markup',
    inlineDrawingLayout: layoutContext(read.part),
  }).pages[0]!.fragments[0]!;
  if (table.kind !== 'table') throw new Error('Missing table');
  return table;
}

/** The inner and trailing column edges from the table's left edge, in points. */
function edges(grid: readonly number[], rows: string, options?: Options): number[] {
  const table = layout(grid, rows, options);
  const seen = new Map<number, number>();
  for (const placed of table.rows)
    for (const { box, gridColumn, gridSpan } of placed.cells)
      seen.set(gridColumn + gridSpan, box.x + box.width - table.box.x);
  return [...seen].sort(([a], [b]) => a - b).map(([, edge]) => edge);
}

/** Widths above their minimums give up what does not fit, in proportion to that slack. */
function spread(preferred: readonly number[], minimums: readonly number[], room: number) {
  const grown = preferred.map((width, index) => Math.max(width, minimums[index]!));
  const total = grown.reduce((sum, width) => sum + width, 0);
  const slack = total - minimums.reduce((sum, width) => sum + width, 0);
  const share = Math.max(0, total - room) / slack;
  let edge = 0;
  return grown.map((width, index) => (edge += width - share * (width - minimums[index]!)));
}

function expectEdges(actual: readonly number[], expected: readonly number[], tolerance: number) {
  expect(actual).toHaveLength(expected.length);
  for (const [index, edge] of expected.entries())
    expect(Math.abs(actual[index]! - edge)).toBeLessThanOrEqual(tolerance);
}

describe('a picture wider than its column', () => {
  const GRID = [1800, 3700, 1949, 1911];
  const NIL = '<w:tcBorders><w:left w:val="nil"/><w:right w:val="nil"/></w:tcBorders>';
  const rows = (pictureWidth: number) => [
    row([1400, 1, picture(pictureWidth), NIL], [7960, 3, run('A20'), NIL]),
    row([9360, 4]),
    row([5500, 2], [1930, 1, run('AA20')], [1930]),
    row([9360, 4]),
  ];

  test('takes its room from the column that only spanning cells cover too', () => {
    // The columns ask for 70, 205, 96.5 and 96.5pt, and the picture needs 90pt and margins.
    expectEdges(edges(GRID, rows(90).join('')), [100.8, 286.32, 377.52, 468], 0.3);
    // With the borders of the merged row first, the 0.5pt frame also comes out of the grid.
    const framed = edges(GRID, rows(90).reverse().join(''));
    expectEdges(framed, [100.8, 286.1, 377.2, 467.5], 0.3);
    expect(framed.at(-1)).toBeCloseTo(467.5, 6);
    expectEdges(edges(GRID, rows(63).join('')), [73.8, 276.4, 372.2, 468], 0.3);
  });

  test('moves no other edge while the picture fits', () => {
    expectEdges(edges(GRID, rows(44).join('')), [70, 275, 371.5, 468], 0.01);
  });
});

describe('cells wider than the text column', () => {
  const GRID = [2376, 1236, 936, 1800, 1020, 1992];
  const SPANS = [
    [2, 1, 1, 2],
    [1, 3, 1, 1],
    [3, 1, 2],
  ];
  /** Rows whose cells state 7% more than the grid columns they cover. */
  const rows = SPANS.map((spans) => {
    let start = 0;
    return row(
      ...spans.map((span): Cell => {
        const covered = GRID.slice(start, (start += span));
        return [Math.round(1.07 * covered.reduce((sum, width) => sum + width, 0)), span];
      })
    );
  });
  const PREFERRED = [2542, 1323, 1002, 1926, 1091, 2132].map((width) => width / 20);

  test('each column gives way above its own content', () => {
    for (const order of [rows, [...rows].reverse()]) {
      const actual = edges(GRID, order.join(''));
      expectEdges(
        actual.slice(0, 4),
        [2352, 3547, 4512, 6317].map((edge) => edge / 20),
        0.27
      );
      expect(actual[5]).toBeCloseTo(TEXT_WIDTH - 0.5, 5);
    }
  });

  test('an older table gives way the same way, over its wider room', () => {
    // Its content meets the text edges, so the table reaches past them by its margins.
    const room = TEXT_WIDTH + 2 * MARGIN;
    const tblPr = `${AUTO}<w:tblInd w:w="0" w:type="dxa"/>${RULES}`;
    const minimum = advance('A20') + 2 * MARGIN;
    const minimums = PREFERRED.map((_, column) => (column === 1 ? HAIRLINE : minimum));
    for (const mode of [12, 14])
      expectEdges(
        edges(GRID, rows.join(''), { mode, tblPr }),
        spread(PREFERRED, minimums, room),
        0.1
      );
  });

  test('the same cells keep their widths where they fit', () => {
    const widths = [2300, 1200, 900, 1700, 1000, 1900];
    const fitting = SPANS.map((spans) => {
      let start = 0;
      return row(
        ...spans.map((span): Cell => {
          const covered = widths.slice(start, (start += span));
          return [covered.reduce((sum, width) => sum + width, 0), span];
        })
      );
    }).join('');
    let edge = 0;
    const expected = widths.map((width) => (edge += width / 20));
    for (const mode of [12, 14, 15]) expectEdges(edges(GRID, fitting, { mode }), expected, 1e-6);
  });
});

describe('what a column across the span keeps', () => {
  // Preferences of 150, 150 and 300pt over a 468pt text column.
  const GRID = [3000, 3000, 6000];
  const PREFERRED = [150, 150, 300];
  const NO_RULES = { tblPr: AUTO };
  const table = (spanned: string, first = run('A20')) =>
    row([6000, 2, spanned], [6000]) + row([3000, 1, first], [9000, 2]);
  const minimum = advance('A20') + 2 * MARGIN;

  test('nothing of its own when the spanning content is short', () => {
    expectEdges(
      edges(GRID, table(run('A20')), NO_RULES),
      spread(PREFERRED, [minimum, HAIRLINE, minimum], TEXT_WIDTH),
      1e-6
    );
  });

  test('its share of a word that the spanning cell holds', () => {
    const word = 'A'.repeat(34);
    const placed = layout(GRID, table(run(word)), NO_RULES);
    const spanning = placed.rows[0]!.cells[0]!;
    const block = spanning.blocks[0]!;
    if (block.kind !== 'paragraph') throw new Error('Missing paragraph');
    // 272.1pt and the margins leave less than the 300pt the two columns ask for.
    expect(block.lines).toHaveLength(1);
    expect(spanning.box.width).toBeGreaterThanOrEqual(advance(word) + 2 * MARGIN - 1e-6);
    expect(spanning.box.width).toBeLessThan(300);
    expect(placed.box.width).toBeCloseTo(TEXT_WIDTH, 5);
  });

  test('a point at least when no minimum fits', () => {
    const actual = edges(GRID, table(run('A20'), run('A'.repeat(80))), NO_RULES);
    expect(actual[2]).toBeCloseTo(TEXT_WIDTH, 5);
    expect(actual[1]! - actual[0]!).toBeGreaterThanOrEqual(1 - 1e-6);
    expect(actual[2]! - actual[1]!).toBeGreaterThanOrEqual(2 * MARGIN);
  });

  test('a right-to-left table mirrors the widths', () => {
    const ltr = edges(GRID, table(run('A20')), NO_RULES);
    const rtl = edges(GRID, table(run('A20')), { tblPr: `<w:bidiVisual/>${AUTO}` });
    expectEdges(rtl, [TEXT_WIDTH - ltr[1]!, TEXT_WIDTH - ltr[0]!, TEXT_WIDTH], 1e-6);
  });

  test('hidden insertions and deletions keep their room in every view', () => {
    const revised =
      `<w:del w:id="1" w:author="A"><w:r><w:delText>${'A'.repeat(34)}</w:delText></w:r></w:del>` +
      `<w:ins w:id="2" w:author="B">${run(' A20')}</w:ins>`;
    const all = edges(GRID, table(revised), NO_RULES);
    expect(all[1]!).toBeGreaterThan(edges(GRID, table(run('A20')), NO_RULES)[1]! + 10);
    for (const view of ['proposed', 'original'] as const)
      expectEdges(edges(GRID, table(revised), { ...NO_RULES, view }), all, 1e-6);
  });
});

describe('a spanning cell wider than its columns ask for', () => {
  /** A label that needs 25.5pt with its margins, so the picture sets the minimum. */
  const SHORT = run('1A');
  const holding = (widthPt: number) => `${SHORT}</w:p><w:p>${picture(widthPt)}`;
  /** Two rows that split three columns after the second and after the first. */
  const table = (columns: readonly number[], spanned: string, first = SHORT, last = SHORT) => {
    const [a, b, c] = columns.map((width) => width * 20) as [number, number, number];
    return {
      grid: [a, b, c],
      rows: [row([a + b, 2, SHORT], [c, 1, last]), row([a, 1, first], [b + c, 2, spanned])],
    };
  };
  const widthsOf = (columns: readonly number[], rows: string, options?: Options) =>
    edges(
      columns.map((width) => width * 20),
      rows,
      options
    ).map((edge, index, all) => edge - (all[index - 1] ?? 0));
  const LEGACY = { mode: 14, tblPr: `${AUTO}<w:tblInd w:w="0" w:type="dxa"/>${RULES}` };

  const cases: readonly (readonly [number[], number, number[], number[]?])[] = [
    // Column preferences, picture width, and widths in modes 15 and 14, all in points.
    [[150, 170, 147.5], 310, [137, 169, 161.4], [147.6, 169.68, 161.58]],
    [[150, 170, 147.5], 342, [114.5, 175.2, 177.6], [126, 175.2, 177.56]],
    [[120, 97.5, 250], 340, [111.6, 97, 258.8]],
    // Free space: the last column widens and no column narrows.
    [[120, 100, 150], 243, [120, 100, 161.5]],
  ];
  for (const [columns, width, modern, legacy] of cases)
    test(`${columns.join('/')}pt around a ${width}pt picture`, () => {
      const { rows } = table(columns, holding(width));
      for (const order of [rows, [...rows].reverse()]) {
        const actual = widthsOf(columns, order.join(''));
        expectEdges(actual, modern, 0.5);
        expect(actual[1]! + actual[2]!).toBeGreaterThanOrEqual(width + 2 * MARGIN - 1e-6);
        if (legacy) expectEdges(widthsOf(columns, order.join(''), LEGACY), legacy, 0.5);
      }
    });

  test('a long word takes its room like a picture', () => {
    const columns = [150, 170, 147.5];
    const word = 'A'.repeat(40);
    const actual = widthsOf(columns, table(columns, run(word)).rows.join(''));
    const drawn = widthsOf(columns, table(columns, holding(advance(word))).rows.join(''));
    // Drawing extents round to a fraction of a twip.
    expectEdges(actual, drawn, 0.02);
  });

  test('a column takes more of the need for wider content of its own', () => {
    const columns = [150, 170, 147.5];
    const last = widthsOf(columns, table(columns, holding(310), SHORT, picture(90)).rows.join(''));
    // Shares of 320.8pt by 170 and by 147.5 + 100.8.
    expect(last[2]).toBeCloseTo((320.8 * 248.3) / 418.3, 1);
    expect(last.reduce((sum, width) => sum + width, 0)).toBeCloseTo(467.5, 5);
  });

  test('the content minimum of a neighbor still holds', () => {
    const columns = [40, 170, 147.5];
    const actual = widthsOf(columns, table(columns, holding(342), picture(90)).rows.join(''));
    expect(actual[0]).toBeGreaterThanOrEqual(100.8 - 1e-6);
    expect(actual[1]! + actual[2]!).toBeGreaterThanOrEqual(352.8 - 1e-6);
  });

  test('only the widest of the cells across the same columns counts, in any order', () => {
    const columns = [150, 170, 147.5];
    const wide = table(columns, holding(342)).rows;
    const narrower = table(columns, holding(325)).rows[1]!;
    const expected = widthsOf(columns, wide.join(''));
    for (const rows of [
      [...wide, narrower],
      [narrower, ...wide],
      [...wide, wide[1]!],
    ])
      expectEdges(widthsOf(columns, rows.join('')), expected, 1e-6);
  });

  test('every overlapping cell keeps its content', () => {
    const columns = [100, 90, 80, 100];
    const spanning = (across: number, widthPt: number, content = holding(widthPt)): Cell => [
      across * 20,
      2,
      content,
    ];
    const rows = [
      row([2000, 1, SHORT], spanning(170, 190), [2000, 1, SHORT]),
      row(spanning(190, 150), spanning(180, 185)),
    ];
    for (const order of [rows, [...rows].reverse()]) {
      const actual = widthsOf(columns, order.join(''));
      expect(actual[1]! + actual[2]!).toBeGreaterThanOrEqual(200.8 - 1e-6);
      expect(actual[0]! + actual[1]!).toBeGreaterThanOrEqual(160.8 - 1e-6);
      expect(actual[2]! + actual[3]!).toBeGreaterThanOrEqual(195.8 - 1e-6);
      expect(actual.reduce((sum, width) => sum + width, 0)).toBeLessThanOrEqual(467.5 + 1e-6);
    }
  });

  test('a right-to-left table mirrors the widths', () => {
    const columns = [150, 170, 147.5];
    const rows = table(columns, holding(342)).rows.join('');
    const ltr = widthsOf(columns, rows, { tblPr: AUTO });
    const rtl = edges(
      columns.map((width) => width * 20),
      rows,
      { tblPr: `<w:bidiVisual/>${AUTO}` }
    );
    expectEdges(rtl, [ltr[2]!, ltr[2]! + ltr[1]!, TEXT_WIDTH], 1e-6);
  });

  test('deleted content that a view hides keeps its room', () => {
    const columns = [150, 170, 147.5];
    const deleted =
      `<w:del w:id="1" w:author="A"><w:r><w:delText>${'A'.repeat(42)}</w:delText></w:r></w:del>` +
      `<w:ins w:id="2" w:author="B">${SHORT}</w:ins>`;
    const rows = table(columns, deleted).rows.join('');
    for (const options of [{}, LEGACY]) {
      const all = widthsOf(columns, rows, options);
      expect(all[1]! + all[2]!).toBeGreaterThanOrEqual(advance('A'.repeat(42)) + 2 * MARGIN - 1e-6);
      for (const view of ['proposed', 'original'] as const)
        expectEdges(widthsOf(columns, rows, { ...options, view }), all, 1e-6);
    }
  });

  test('a cell with more content than the text column holds keeps the ordinary fit', () => {
    const columns = [150, 170, 147.5];
    const actual = widthsOf(columns, table(columns, holding(600)).rows.join(''));
    // The middle column, which has no content of its own, still counts its whole preference.
    expectEdges(actual, [21.44, 293.77, 152.29], 0.01);
  });
});

describe('text that wraps in a column beside those that only spanning cells cover', () => {
  /** 10pt sans-serif advances, in thousandths of an em. */
  const ADVANCES: Readonly<Record<string, number>> = {
    ...{ A: 667, B: 667, C: 722, D: 722, E: 667, F: 611 },
    ...{ a: 556, e: 556, l: 222, n: 556, o: 556, u: 556, v: 500, ' ': 278, '0': 556 },
  };
  const small: TextMeasurer = {
    measure: (text) => [...text].reduce((sum, char) => sum + ADVANCES[char]! / 100, 0),
    lineMetrics: () => ({ height: 11.5, baseline: 9 }),
  };
  const OPTIONS = { tblPr: AUTO, measurer: small };
  // Preferences of 234, 39, 78 and 117pt fill the text column. No cell measures the middle two.
  const GRID = [4680, 780, 1560, 2340];
  const rows = (extra = '') => [
    row([4680, 1, run('A00') + extra], [4680, 3, run('B00')]),
    row([7020, 3, `${run('C00')}</w:p><w:p>${picture(378)}`], [2340, 1, run('D00')]),
    row([5460, 2, run('E00')], [3900, 2, run('F00')]),
  ];
  const paragraph = (content: string) => `</w:p><w:p>${content}`;
  const edgesWith = (extra?: string, options: Partial<Options> = {}) =>
    edges(GRID, rows(extra).join(''), { ...OPTIONS, ...options });
  const LABEL = [268.8, 308.88, 388.8, TEXT_WIDTH];

  const cases: readonly (readonly [string, string, readonly number[]])[] = [
    ['a short label', '', LABEL],
    ['a paragraph of shorter words', paragraph(run('one '.repeat(14))), LABEL],
    ['a longer word', paragraph(run('value '.repeat(6))), [270.72, 310.08, 388.8, TEXT_WIDTH]],
    ['a picture', paragraph(picture(160)), [301.44, 334.8, 401.52, TEXT_WIDTH]],
  ];
  for (const [name, extra, expected] of cases)
    test(`${name} counts by what cannot wrap`, () => {
      for (const order of [rows(extra), rows(extra).reverse()])
        expectEdges(edges(GRID, order.join(''), OPTIONS), expected, 0.3);
    });

  test('more lines of the same words move no edge', () => {
    const label = edgesWith();
    for (const count of [1, 14, 60])
      expectEdges(edgesWith(paragraph(run('one '.repeat(count)))), label, 1e-6);
  });

  test('the same words without a place to wrap move the edges', () => {
    const joined = edgesWith(paragraph(run('one'.repeat(6))));
    expect(joined[0]!).toBeGreaterThan(edgesWith()[0]! + 10);
  });

  test('a right-to-left table mirrors the widths', () => {
    const words = paragraph(run('one '.repeat(14)));
    const [first, second, third] = edgesWith(words) as [number, number, number];
    expectEdges(
      edgesWith(words, { tblPr: `<w:bidiVisual/>${AUTO}` }),
      [TEXT_WIDTH - third, TEXT_WIDTH - second, TEXT_WIDTH - first, TEXT_WIDTH],
      1e-6
    );
  });
});

describe('the ordinary fit stays', () => {
  const GRID = [3000, 3000, 6000];
  const LEFT = row([6000, 2], [6000]);
  const RIGHT = row([3000], [9000, 2]);
  /** Columns that shrink together, each in proportion to its width. */
  const PROPORTIONAL = [117, 234, 468];

  test('where no absolute cell ends at an edge', () => {
    const automatic = `<w:tr>${cell([0, 2], 'auto')}${cell([6000])}</w:tr>`;
    expectEdges(edges(GRID, RIGHT, { tblPr: AUTO }), [117, 468], 1e-6);
    expectEdges(edges(GRID, automatic + RIGHT, { tblPr: AUTO }), PROPORTIONAL, 1e-6);
  });

  test('where one cell is automatic or a percentage', () => {
    for (const type of ['auto', 'pct']) {
      const mixed = `<w:tr>${cell([5000, 3], type)}</w:tr>`;
      expectEdges(edges(GRID, LEFT + RIGHT + mixed, { tblPr: AUTO }), PROPORTIONAL, 1e-6);
    }
  });

  test('where a row skips a column', () => {
    const skipped =
      '<w:tr><w:trPr><w:gridBefore w:val="1"/><w:wBefore w:w="3000" w:type="dxa"/></w:trPr>' +
      `${cell([9000, 2])}</w:tr>`;
    expectEdges(edges(GRID, LEFT + RIGHT + skipped, { tblPr: AUTO }), PROPORTIONAL, 1e-6);
  });

  test('in a row that a revision inserts', () => {
    const inserted = LEFT.replace(
      '<w:tr>',
      '<w:tr><w:trPr><w:ins w:id="3" w:author="A"/></w:trPr>'
    );
    expectEdges(edges(GRID, inserted + RIGHT, { tblPr: AUTO }), PROPORTIONAL, 1e-6);
  });

  test('in a fixed table and in a table that states a width', () => {
    const fixed = `${AUTO}<w:tblLayout w:type="fixed"/>`;
    expectEdges(edges(GRID, LEFT + RIGHT, { tblPr: fixed }), [150, 300, 600], 1e-6);
    // Both rows agree on every edge, so the stated width has its own refit.
    const stated = edges(GRID, LEFT + RIGHT, { tblPr: '<w:tblW w:w="8000" w:type="dxa"/>' });
    expect(stated[2]).toBeCloseTo(400, 5);
  });
});
