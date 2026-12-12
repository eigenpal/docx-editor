// The bottom rule of a table's last row with an exact height lays out below that height.
//
// `w:trHeight` (CT_Height, ECMA-376 Part 1, 17.4.80) with `w:hRule="exact"` (ST_HeightRule,
// 17.18.37) fixes the row's own height. The row's bottom rule comes from the cell's
// `w:tcBorders/w:bottom` (CT_Border, 17.4.3), or else from the table's `w:tblBorders/w:bottom`
// (17.4.4); the cell border wins over the table border (17.4.66). The last row grows by its
// widest rule. A page or column break (`w:br`, CT_Br, ST_BrType, 17.3.3.1 and 17.18.4) inside
// a cell does not change that. Header and footer tables follow the same rule. A nested
// table keeps an isolated table bottom border inside its row.

import { expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { layoutNoteStory } from '../note-layout.ts';
import { flowBlocksInBox } from '../semantic-table-layout.ts';
import { caretAt } from '../semantic-interaction.ts';
import type {
  BlockFragmentRecord,
  SemanticLayout,
  TableFragmentRecord,
} from '../semantic-records.ts';
import { lay, load, measurer, read, styleCascade, W } from './table-row-keep-fixtures.ts';

const EXACT = 30;
const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const rule = (side: string, sz: number | 'nil') =>
  sz === 'nil'
    ? `<w:${side} w:val="nil"/>`
    : `<w:${side} w:val="single" w:sz="${sz}" w:space="0" w:color="000000"/>`;

interface TableOptions {
  /** `w:tblBorders/w:bottom` in eighths of a point. */
  readonly tableBottom?: number;
  readonly onlyRow?: boolean;
  readonly insideRule?: boolean;
  /** `w:tcBorders/w:bottom` of each cell of the last row; undefined leaves it out. */
  readonly cellBottoms?: readonly (number | 'nil' | undefined)[];
  readonly hRule?: 'exact' | 'atLeast';
  /** A run of this break type opens the first cell of the last row. */
  readonly cellBreak?: 'page' | 'column';
  readonly vAlign?: 'center' | 'bottom';
}

function table(options: TableOptions = {}): string {
  const borders =
    options.tableBottom === undefined
      ? ''
      : `<w:tblBorders>${rule('bottom', options.tableBottom)}${options.insideRule ? rule('insideH', 4) : ''}</w:tblBorders>`;
  const row = (last: boolean, texts: readonly string[]) =>
    `<w:tr><w:trPr><w:trHeight w:val="${EXACT * 20}" w:hRule="${options.hRule ?? 'exact'}"/></w:trPr>${texts
      .map((text, index) => {
        const bottom = last ? options.cellBottoms?.[index] : undefined;
        const tcBorders =
          bottom === undefined ? '' : `<w:tcBorders>${rule('bottom', bottom)}</w:tcBorders>`;
        const content =
          last && index === 0 && options.cellBreak
            ? `<w:p><w:r><w:br w:type="${options.cellBreak}"/></w:r><w:r><w:t>${text}</w:t></w:r></w:p>`
            : para(text);
        return `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcBorders}${options.vAlign ? `<w:vAlign w:val="${options.vAlign}"/>` : ''}</w:tcPr>${content}</w:tc>`;
      })
      .join('')}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>${borders}<w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
    (options.onlyRow ? '' : row(false, ['Alpha', 'Beta'])) +
    row(true, ['Gamma', 'Delta']) +
    '</w:tbl>'
  );
}

function tableOf(fragments: readonly BlockFragmentRecord[]): TableFragmentRecord {
  const found = fragments.find((fragment) => fragment.kind === 'table');
  if (!found || found.kind !== 'table') throw new Error('The table is missing');
  return found;
}

const bodyLayout = (tableXml: string, mode = 15) =>
  lay(load(para('Before') + tableXml + para('After')), mode);

/** The last row's height, and the gap from the table's bottom to the next paragraph. */
function bodyShape(layout: SemanticLayout) {
  const fragments = layout.pages[0]!.fragments;
  const found = tableOf(fragments);
  const after = fragments[fragments.indexOf(found) + 1]!;
  return {
    lastRow: found.rows.at(-1)!.box.height,
    gapToAfter: after.box.y - (found.box.y + found.box.height),
  };
}

for (const mode of [12, 14, 15]) {
  for (const [name, options, widthPt] of [
    ['one cell rule and one cell without a rule', { cellBottoms: [undefined, 18] }, 2.25],
    [
      'a cell rule beside a table rule of the same width',
      { tableBottom: 18, cellBottoms: [undefined, 18] },
      2.25,
    ],
    ['a nil cell rule beside the table rule', { tableBottom: 12, cellBottoms: ['nil'] }, 1.5],
  ] satisfies [string, TableOptions, number][]) {
    test(`mode ${mode}: an exact last row grows by its bottom rule: ${name}`, () => {
      const shape = bodyShape(bodyLayout(table(options), mode));
      expect(shape.lastRow).toBeCloseTo(EXACT + widthPt, 6);
      expect(shape.gapToAfter).toBeCloseTo(0, 6);
    });
  }
}

for (const [name, options] of [
  ['cell rules of two widths', { cellBottoms: [6, 24] }],
  ['a cell rule over a thinner table rule', { tableBottom: 4, cellBottoms: [undefined, 18] }],
] satisfies [string, TableOptions][])
  test(`an exact last row keeps its rules inside its authored height: ${name}`, () => {
    expect(bodyShape(bodyLayout(table(options))).lastRow).toBeCloseTo(EXACT, 6);
  });

// A merge continuation's own bottom rule closes its merged cell (`w:vMerge`, ECMA-376 Part 1
// §17.4.84), so it puts the rule below the authored height as any cell rule does.
test('an exact last row with a merge continuation and a cell without a rule puts its rule below', () => {
  const cell = (properties: string, content: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${properties}</w:tcPr>${content}</w:tc>`;
  const exact = `<w:trPr><w:trHeight w:val="${EXACT * 20}" w:hRule="exact"/></w:trPr>`;
  const xml =
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
    `<w:tr>${exact}${cell('<w:vMerge w:val="restart"/>', para('Head'))}${cell('', para('Beta'))}</w:tr>` +
    `<w:tr>${exact}${cell(`<w:vMerge/><w:tcBorders>${rule('bottom', 24)}</w:tcBorders>`, '<w:p/>')}` +
    `${cell('', para('Delta'))}</w:tr></w:tbl>`;
  expect(bodyShape(bodyLayout(xml)).lastRow).toBeCloseTo(EXACT + 3, 6);
});

// The table repeats its header row on each page and closes every page with its bottom rule.
for (const hRule of ['exact', 'atLeast', 'auto'] as const)
  test(`a page break in a cell of a table of ${hRule} rows with repeated header rows paginates as without it`, () => {
    const rows = (withBreak: boolean) =>
      Array.from({ length: 9 }, (_, index) => {
        const header = index === 0 ? '<w:tblHeader/>' : '';
        const first =
          withBreak && index === 3
            ? `<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>Row ${index}</w:t></w:r></w:p>`
            : para(`Row ${index}`);
        return (
          `<w:tr><w:trPr>${header}${hRule === 'auto' ? '' : `<w:trHeight w:val="${EXACT * 20}" w:hRule="${hRule}"/>`}</w:trPr>` +
          `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${first}</w:tc>` +
          `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${para('Cell')}</w:tc></w:tr>`
        );
      }).join('');
    const shapeOf = (withBreak: boolean) =>
      bodyLayout(
        `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblBorders>${rule('bottom', 12)}` +
          `${rule('insideH', 4)}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
          `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows(withBreak)}</w:tbl>`
      ).pages.map((page) =>
        page.fragments.map((fragment) =>
          fragment.kind === 'table'
            ? fragment.rows.map((row) => row.box.height.toFixed(3))
            : fragment.box.y.toFixed(3)
        )
      );
    const plain = shapeOf(false);
    expect(plain.length).toBeGreaterThan(1);
    expect(shapeOf(true)).toEqual(plain);
  });

test('an exact last row without a bottom rule keeps its authored height', () => {
  const nil = bodyShape(bodyLayout(table({ tableBottom: 12, cellBottoms: ['nil', 'nil'] })));
  expect(nil.lastRow).toBeCloseTo(EXACT, 6);
  expect(bodyShape(bodyLayout(table())).lastRow).toBeCloseTo(EXACT, 6);
});

test('an exact last row ends where an at-least row of the same height and rules ends', () => {
  const options = { cellBottoms: [undefined, 18] } satisfies TableOptions;
  const atLeast = bodyShape(bodyLayout(table({ ...options, hRule: 'atLeast' })));
  expect(bodyShape(bodyLayout(table(options)))).toEqual(atLeast);
});

for (const cellBreak of ['page', 'column'] as const)
  test(`a ${cellBreak} break in a cell leaves the closing rule below the exact height`, () => {
    const shape = bodyShape(bodyLayout(table({ tableBottom: 12, cellBreak })));
    expect(shape.lastRow).toBeCloseTo(EXACT + 1.5, 6);
    expect(shape.gapToAfter).toBeCloseTo(0, 6);
  });

for (const story of ['hdr', 'ftr'] as const)
  test(`a ${story === 'hdr' ? 'header' : 'footer'} table puts the closing rule below the exact height`, () => {
    const heightOf = (tableXml: string) => {
      const part = read(
        `<w:${story} xmlns:w="${W}">${tableXml}${para('')}</w:${story}>`,
        `/word/${story === 'hdr' ? 'header1' : 'footer1'}.xml`
      );
      const laid = layoutHeaderFooterStory(part, 300, measurer, 'test', undefined, styleCascade);
      return { table: tableOf(laid.fragments).box.height, flow: laid.flowHeight };
    };
    const ruled = heightOf(table({ tableBottom: 12 }));
    const bare = heightOf(table());
    expect(ruled.table).toBeCloseTo(2 * EXACT + 1.5, 6);
    expect(ruled.flow - bare.flow).toBeCloseTo(1.5, 6);
  });

test('a table in a cell keeps the closing rule inside its exact last row', () => {
  const outer = (inner: string) =>
    `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>` +
    `${inner}${para('Inside')}</w:tc></w:tr></w:tbl>`;
  const innerOf = (layout: SemanticLayout) =>
    tableOf(tableOf(layout.pages[0]!.fragments).rows[0]!.cells[0]!.blocks);
  const ruled = innerOf(bodyLayout(outer(table({ tableBottom: 12 }))));
  expect(ruled.box.height).toBeCloseTo(2 * EXACT, 6);
});

test('a single exact row reserves the widest border once, in either column order', () => {
  for (const cellBottoms of [
    [undefined, 18],
    [18, undefined],
    [18, 4],
    [4, 18],
  ]) {
    const xml = table({ onlyRow: true, tableBottom: 4, cellBottoms });
    const shape = bodyShape(bodyLayout(xml));
    expect(shape.lastRow).toBeCloseTo(EXACT + 2.25, 6);
    expect(shape.gapToAfter).toBeCloseTo(0, 6);
  }
});

test('the widest closing border sets the height below a horizontal grid', () => {
  const xml = table({ tableBottom: 4, cellBottoms: [18, undefined], insideRule: true });
  expect(bodyShape(bodyLayout(xml)).lastRow).toBeCloseTo(EXACT + 2.25, 6);
});

test('an exact row closes the horizontal grid of a nested table before the next paragraph', () => {
  for (const options of [{ tableBottom: 12, insideRule: true }, { cellBottoms: [12, 12] }]) {
    const outer =
      '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
      table(options) +
      para('Inside') +
      '</w:tc></w:tr></w:tbl>';
    const blocks = tableOf(bodyLayout(outer).pages[0]!.fragments).rows[0]!.cells[0]!.blocks;
    const inner = tableOf(blocks);
    expect(inner.box.height).toBeCloseTo(2 * EXACT + 1.5, 6);
    expect(blocks[1]!.box.y).toBeCloseTo(inner.box.y + inner.box.height, 6);
  }
});

test('typing in an exact last row with mixed rules keeps incremental layout equal to a fresh one', () => {
  let part = load(para('Before') + table({ cellBottoms: [undefined, 18] }) + para('After'));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = lay(part, 15, { session, cache });
  const cell = tableOf(first.pages[0]!.fragments).rows[1]!.cells[1]!;
  const paragraphId = (cell.blocks[0] as { paragraphId: string }).paragraphId;
  for (let offset = 0; offset < 6; offset++) {
    const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset, text: 'x ' });
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const incremental = lay(part, 15, { session, cache });
    expect(JSON.stringify(incremental.pages)).toBe(JSON.stringify(lay(part).pages));
  }
});

test('the caret in an exact last row stays inside the authored height, above the rule', () => {
  const layout = bodyLayout(table({ cellBottoms: [undefined, 18] }));
  const row = tableOf(layout.pages[0]!.fragments).rows[1]!;
  const cell = row.cells[1]!;
  const paragraphId = (cell.blocks[0] as { paragraphId: string }).paragraphId;
  const start = caretAt(layout, { paragraphId, offset: 0 }, measurer);
  const end = caretAt(layout, { paragraphId, offset: 5 }, measurer);
  expect(start).not.toBeNull();
  expect(end!.x).toBeGreaterThan(start!.x);
  expect(start!.y).toBeGreaterThanOrEqual(row.box.y);
  expect(start!.y + start!.height).toBeLessThanOrEqual(row.box.y + EXACT + 0.001);
});

// The cell without a rule aligns its text in the authored height, as the ruled cell does.
for (const vAlign of ['center', 'bottom'] as const)
  for (const where of ['body', 'header'] as const)
    test(`${vAlign}-aligned text in a ${where} exact row with mixed rules stays in the authored height`, () => {
      const xml = table({ cellBottoms: [undefined, 18], vAlign });
      let found: TableFragmentRecord;
      if (where === 'header') {
        const part = read(`<w:hdr xmlns:w="${W}">${xml}${para('')}</w:hdr>`, '/word/header1.xml');
        found = tableOf(
          layoutHeaderFooterStory(part, 300, measurer, 'test', undefined, styleCascade).fragments
        );
      } else found = tableOf(bodyLayout(xml).pages[0]!.fragments);
      const row = found.rows.at(-1)!;
      expect(row.box.height).toBeCloseTo(EXACT + 2.25, 6);
      const [bare, ruled] = row.cells.map((cell) => cell.blocks[0]!.box);
      expect(bare!.y).toBeCloseTo(ruled!.y, 6);
      expect(bare!.y + bare!.height - row.box.y).toBeLessThanOrEqual(EXACT + 0.001);
    });

// The fixture body holds five 30pt rows below the first paragraph; the sixth starts page two.
test('an exact row that ends a page with one ruled cell puts its rule below the row', () => {
  const rows = Array.from(
    { length: 9 },
    (_, index) =>
      `<w:tr><w:trPr><w:trHeight w:val="${EXACT * 20}" w:hRule="exact"/></w:trPr>` +
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${para(`Row ${index}`)}</w:tc>` +
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:tcBorders>${rule('bottom', 18)}</w:tcBorders>` +
      `</w:tcPr>${para('Cell')}</w:tc></w:tr>`
  ).join('');
  const layout = bodyLayout(
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`
  );
  const fragments = layout.pages.map((page) => tableOf(page.fragments));
  expect(fragments.length).toBeGreaterThan(1);
  for (const [index, fragment] of fragments.entries()) {
    const heights = fragment.rows.map((row) => row.box.height);
    expect(heights.at(-1)).toBeCloseTo(EXACT + 2.25, 6);
    // A continued page's first row left the rule above it on the previous page, and with it
    // the band it held for that rule (`table-exact-row-continued-band.test.ts`).
    expect(heights[0]).toBeCloseTo(index === 0 ? EXACT : EXACT - 2.25, 6);
    for (const height of heights.slice(1, -1)) expect(height).toBeCloseTo(EXACT, 6);
  }
});

// Typing above the nested table moves it toward the band end.
test('typing near a nested exact last row keeps incremental layout equal to a fresh one', () => {
  const outer =
    `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>` +
    `${para('Lead')}${table({ cellBottoms: [undefined, 18], vAlign: 'bottom' })}${para('Inside')}</w:tc></w:tr></w:tbl>`;
  let part = load(para('Before') + para('Filler') + para('Filler') + outer + para('After'));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = lay(part, 15, { session, cache });
  const cell = tableOf(first.pages[0]!.fragments).rows[0]!.cells[0]!;
  const lead = (cell.blocks[0] as { paragraphId: string }).paragraphId;
  const nested = tableOf(cell.blocks);
  const inner = (nested.rows[1]!.cells[1]!.blocks[0] as { paragraphId: string }).paragraphId;
  for (let step = 0; step < 12; step++) {
    const paragraphId = step % 2 === 0 ? lead : inner;
    const edit = applyTreeOp(part, {
      op: 'insertText',
      paragraphId,
      offset: 0,
      text: 'many words that wrap ',
    });
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const incremental = lay(part, 15, { session, cache });
    expect(JSON.stringify(incremental.pages)).toBe(JSON.stringify(lay(part).pages));
  }
});

const ruledRows = (count: number, pageBreakAt?: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      `<w:tr><w:trPr><w:trHeight w:val="${EXACT * 20}" w:hRule="exact"/></w:trPr>` +
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${
        index === pageBreakAt
          ? `<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>Row ${index}</w:t></w:r></w:p>`
          : para(`Row ${index}`)
      }</w:tc>` +
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${para('Cell')}</w:tc></w:tr>`
  ).join('');
const ruledTable = (rows: string, width = 4000) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblBorders>${rule('bottom', 24)}</w:tblBorders>` +
  `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
  `${rows}</w:tbl>`;

test('a body exact row that ends a page with a page break in a cell puts its rule below the row', () => {
  const layout = bodyLayout(ruledTable(ruledRows(9, 3)));
  const first = tableOf(layout.pages[0]!.fragments);
  expect(layout.pages.length).toBeGreaterThan(1);
  expect(first.rows.at(-1)!.box.height).toBeCloseTo(EXACT + 3, 6);
  expect(first.rows[0]!.box.height).toBeCloseTo(EXACT, 6);
  expect(first.rows.length).toBe(4);
});

// Footnote, endnote, and text box stories keep an exact last row's rule inside the row.
test('a footnote table keeps the closing rule inside its exact last row', () => {
  const notes = read(
    `<w:footnotes xmlns:w="${W}"><w:footnote w:id="1">${table({ tableBottom: 24 })}${para('')}</w:footnote></w:footnotes>`,
    '/word/footnotes.xml'
  );
  const note = layoutNoteStory(notes.root.children[0]!, 300, {
    measurer,
    producer: 'test',
    styleCascade,
  });
  expect(tableOf(note!.fragments).rows.at(-1)!.box.height).toBeCloseTo(EXACT, 6);
});

test('a text box table keeps the closing rule inside its exact last row', () => {
  const story = read(
    `<w:hdr xmlns:w="${W}">${table({ tableBottom: 24 })}${para('')}</w:hdr>`,
    '/word/header1.xml'
  );
  let line = 0;
  const flowIn = (textBoxStory: boolean) =>
    tableOf(
      flowBlocksInBox(
        story.root.children.filter((child) => child.kind !== 'textValue'),
        0,
        300,
        0,
        0,
        {
          measurer,
          producer: 'test',
          nextLineId: () => `line-${line++}`,
          styleCascade,
          tableNestingOffset: 1,
          ...(textBoxStory ? { textBoxStory: true as const } : {}),
        }
      ).blocks
    ).rows.at(-1)!.box.height;
  expect(flowIn(true)).toBeCloseTo(EXACT, 6);
  // The same story flow without the text box flag is a header or footer flow.
  expect(flowIn(false)).toBeCloseTo(EXACT + 3, 6);
});
