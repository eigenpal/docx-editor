// A row's `w:tblPrEx` (CT_TblPrEx, ECMA-376 §17.4.60) can state `w:tblBorders` (CT_TblBorders,
// §17.4.39), which replace the table's `w:tblBorders` (§17.4.38) for that row. The replacement
// also decides the space the row reserves for the horizontal rule above it: a row whose
// exception clears `w:insideH` (CT_Border, §17.4.22) reserves no band under another such row,
// and a thinner exception rule reserves its own width. A rule that the row above or a cell
// (`w:tcBorders`, CT_TcBorders, §17.4.66) still states keeps its band.

import { describe, expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { caretAt } from '../semantic-interaction.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../semantic-records.ts';
import {
  reuseTableRowsFromForTests,
  tableRowReuseTestRecorder,
  withoutTableRowReuse,
} from '../table-structure-rows.ts';
import { cell, lay, load, measurer, para } from './table-row-keep-fixtures.ts';

const SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
const border = (side: string, val: string, sz: number) =>
  `<w:${side} w:val="${val}" w:sz="${sz}" w:space="0" w:color="auto"/>`;
const borders = (val: string, sz: number, sides = SIDES) =>
  `<w:tblBorders>${sides.map((side) => border(side, val, sz)).join('')}</w:tblBorders>`;
const exception = (inner: string) => `<w:tblPrEx>${inner}</w:tblPrEx>`;
const CLEARED = exception(borders('none', 0));
/** A 3pt grid: every row is one exact 14pt line, so a row pitch is 14pt plus its band. */
const table = (rows: readonly string[], tblPr = '', sz = 24) =>
  `<w:tbl><w:tblPr>${tblPr}<w:tblW w:w="6000" w:type="dxa"/>${borders('single', sz)}` +
  '<w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${rows.join('')}</w:tbl>`;
const row = (name: string, tblPrEx = '', tcPr = '') =>
  `<w:tr>${tblPrEx}${cell(para(`${name}a`), tcPr)}${cell(para(`${name}b`), tcPr)}</w:tr>`;

/** The top of the first line of each row in one column, by page. */
function lineTops(layout: SemanticLayout, column = 0): number[][] {
  return layout.pages.map((page) => {
    const tops: number[] = [];
    for (const fragment of page.fragments) {
      if (fragment.kind !== 'table') continue;
      for (const tableRow of fragment.rows) {
        const block = tableRow.cells[column]?.blocks[0];
        if (block?.kind === 'paragraph') tops.push(block.box.y);
      }
    }
    return tops;
  });
}
const pitches = (tops: readonly number[]) =>
  tops.slice(1).map((top, index) => Math.round((top - tops[index]!) * 100) / 100);

describe('the band a row with a border exception reserves', () => {
  test('rows whose exception clears the inside horizontal rule reserve no band between them', () => {
    const layout = lay(
      load(
        table([
          row('A'),
          row('B', CLEARED),
          row('C', CLEARED),
          row('D', CLEARED),
          row('E'),
          row('F'),
        ])
      )
    );
    // A to B and D to E keep the table rule: the row without the exception still states it.
    expect(pitches(lineTops(layout)[0]!)).toEqual([17, 14, 14, 17, 17]);
  });

  test('a table without the exception reserves the rule above every row', () => {
    const layout = lay(load(table(['A', 'B', 'C', 'D', 'E', 'F'].map((name) => row(name)))));
    expect(pitches(lineTops(layout)[0]!)).toEqual([17, 17, 17, 17, 17]);
  });

  test('an exception that states only the inside horizontal rule decides the band', () => {
    const insideOnly = exception(borders('none', 0, ['insideH']));
    const outerOnly = exception(borders('none', 0, ['top', 'bottom']));
    const cleared = lay(
      load(table([row('A'), row('B', insideOnly), row('C', insideOnly), row('D')]))
    );
    expect(pitches(lineTops(cleared)[0]!)).toEqual([17, 14, 17]);
    // `w:top` and `w:bottom` of an exception do not apply between two rows of the table.
    const kept = lay(load(table([row('A'), row('B', outerOnly), row('C', outerOnly), row('D')])));
    expect(pitches(lineTops(kept)[0]!)).toEqual([17, 17, 17]);
  });

  test('a thinner exception rule reserves its own width', () => {
    const thin = exception(borders('single', 4));
    const layout = lay(load(table([row('A'), row('B', thin), row('C', thin), row('D')])));
    expect(pitches(lineTops(layout)[0]!)).toEqual([17, 14.5, 17]);
  });

  test('a cell border over the exception keeps its band', () => {
    const top = `<w:tcBorders>${border('top', 'single', 24)}</w:tcBorders>`;
    const layout = lay(
      load(table([row('A'), row('B', CLEARED), row('C', CLEARED, top), row('D', CLEARED)]))
    );
    expect(pitches(lineTops(layout)[0]!)).toEqual([17, 17, 14]);
  });

  test('a cleared first row reserves no band below the top of the table', () => {
    const plain = lay(load(table([row('A'), row('B'), row('C')])));
    const cleared = lay(load(table([row('A', CLEARED), row('B'), row('C')])));
    expect(lineTops(cleared)[0]![0]).toBeCloseTo(lineTops(plain)[0]![0]! - 3);
    // Row B has no exception: it states the rule between the two rows.
    expect(pitches(lineTops(cleared)[0]!)).toEqual([17, 17]);
  });

  test('the band of the row above shares the top margin of a cleared row', () => {
    // A 5pt top cell margin. The row above a cleared row still paints its rule, and the
    // cleared row, which states none, lets that rule use its top margin.
    const margin = '<w:tblCellMar><w:top w:w="100" w:type="dxa"/></w:tblCellMar>';
    const rows = [row('A'), row('B', CLEARED), row('C', CLEARED), row('D')];
    expect(pitches(lineTops(lay(load(table(rows, margin))))[0]!)).toEqual([19, 19, 22]);
    // A 6pt rule is wider than the margin: the cleared row adds the difference.
    expect(pitches(lineTops(lay(load(table(rows, margin, 48))))[0]!)).toEqual([20, 19, 25]);
    const plain = ['A', 'B', 'C', 'D'].map((name) => row(name));
    expect(pitches(lineTops(lay(load(table(plain, margin))))[0]!)).toEqual([22, 22, 22]);
  });

  test('a vertical merge through cleared rows reserves no band beside it', () => {
    const merged = (name: string, vMerge: string, tblPrEx = '') =>
      `<w:tr>${tblPrEx}${cell(para(`${name}a`), vMerge)}${cell(para(`${name}b`))}</w:tr>`;
    const layout = lay(
      load(
        table([
          row('A'),
          merged('B', '<w:vMerge w:val="restart"/>', CLEARED),
          merged('C', '<w:vMerge/>', CLEARED),
          merged('D', '<w:vMerge/>', CLEARED),
          row('E'),
        ])
      )
    );
    expect(pitches(lineTops(layout, 1)[0]!)).toEqual([17, 14, 14, 17]);
  });

  test('a right-to-left table reserves the same bands', () => {
    const rows = [row('A'), row('B', CLEARED), row('C', CLEARED), row('D')];
    const layout = lay(load(table(rows, '<w:bidiVisual/>')));
    expect(pitches(lineTops(layout)[0]!)).toEqual([17, 14, 17]);
  });

  test('more rows fit on a page when the exception clears the rule', () => {
    const names = Array.from({ length: 14 }, (_, index) => `R${index}`);
    const plain = lay(load(table(names.map((name) => row(name)))));
    const cleared = lay(load(table(names.map((name) => row(name, CLEARED)))));
    // 170pt body. Nine 17pt rows and the closing rule fit; twelve 14pt rows do.
    expect(lineTops(plain).map((tops) => tops.length)).toEqual([9, 5]);
    expect(lineTops(cleared).map((tops) => tops.length)).toEqual([12, 2]);
  });

  test('typing in an exception row keeps incremental layout equal to a full layout', () => {
    const restore = reuseTableRowsFromForTests(1);
    const recorder = tableRowReuseTestRecorder();
    try {
      const names = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
      let part = load(table([row('A'), ...names.map((name) => row(name, CLEARED)), row('Z')]));
      const session = createLayoutSession();
      const cache = createParagraphLayoutCache();
      const first = lay(part, 15, { session, cache });
      const ids = [...paragraphFragmentsOf(first.pages[0]!)].map((entry) => entry.paragraphId);
      // Rows hold two paragraphs each: `ids[8]` is the first cell of row E, `ids[10]` of row F.
      const target = ids[8]!;
      const below = ids[10]!;
      const before = caretAt(first, { paragraphId: below, offset: 0 }, measurer)!;
      for (let offset = 0; offset < 4; offset += 1) {
        const edit = applyTreeOp(part, {
          op: 'insertText',
          paragraphId: target,
          offset,
          text: 'x',
        });
        if (!edit.ok) throw new Error(edit.reason);
        part = edit.part;
        const incremental = lay(part, 15, { session, cache });
        const full = withoutTableRowReuse(() => lay(part));
        expect(JSON.stringify(incremental.pages)).toBe(JSON.stringify(full.pages));
        const position = { paragraphId: target, offset: offset + 1 };
        const caret = caretAt(incremental, position, measurer)!;
        expect(caret.x).toBeCloseTo(caretAt(full, position, measurer)!.x);
        // The row below stays one 14pt line under the edited row: no band opens between them.
        const next = caretAt(incremental, { paragraphId: below, offset: 0 }, measurer)!;
        expect(next.y).toBeCloseTo(before.y);
        expect(next.y - caret.y).toBeCloseTo(14);
      }
      // A second paragraph makes the edited row taller, and only the rows around it resolve
      // again. The row below moves down by that one line, and no band opens.
      const split = applyTreeOp(part, { op: 'splitParagraph', paragraphId: target, offset: 1 });
      if (!split.ok) throw new Error(split.reason);
      const incremental = lay(split.part, 15, { session, cache });
      const full = withoutTableRowReuse(() => lay(split.part));
      expect(JSON.stringify(incremental.pages)).toBe(JSON.stringify(full.pages));
      const moved = caretAt(incremental, { paragraphId: below, offset: 0 }, measurer)!;
      expect(moved.y - before.y).toBeCloseTo(14);
      expect(recorder.windows).toBeGreaterThan(0);
    } finally {
      recorder.dispose();
      restore();
    }
  });
});
