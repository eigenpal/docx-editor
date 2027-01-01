// A table pasted over whole selected rows lands as rows above them, in the same table (#2479).
//
// `tbl` (ECMA-376 Part 1 §17.4.37), `tr` (§17.4.78), `tblGrid` (§17.4.48), `tblPr` (§17.4.59),
// `tblPrEx` (§17.4.60), `tblStyle` (§17.4.62), and the inserted-row mark `ins` (§17.13.5.17).

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { selectedRowsPasteTarget } from '../cell-selection-rows.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const table = (tblPr: string) =>
  `<w:tbl>${tblPr}<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
  `<w:tr>${cell('a1')}${cell('a2')}</w:tr><w:tr>${cell('b1')}${cell('b2')}</w:tr></w:tbl>`;
const BORDERS =
  '<w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>' +
  '</w:tblBorders></w:tblPr>';
const body = (tblPr = BORDERS) =>
  '<w:p><w:r><w:t>before</w:t></w:r></w:p>' +
  table(tblPr) +
  '<w:p><w:r><w:t>after</w:t></w:r></w:p>';

const html = (rows: string) => `<html><body><table border="1">${rows}</table></body></html>`;
const TWO_BY_TWO = html('<tr><td>ha</td><td>hb</td></tr><tr><td>hc</td><td>hd</td></tr>');

function mount(source = body(), mode: 'editing' | 'suggesting' = 'editing') {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(source),
    author: 'Reviewer',
    modules: [reviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  expect(editor.setEditingMode(mode)).toMatchObject({ ok: true });
  const surface = editor.surface!;
  const saved = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!)
      .replace(/.*<w:body>/s, '')
      .replace(/<w:sectPr.*/s, '');
  return { editor, surface, saved };
}

/** The cell texts of each table in `xml`, row by row, and the paragraphs between them. */
function outline(xml: string): string[] {
  const blocks: string[] = [];
  const text = (fragment: string) =>
    [...fragment.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  const pattern = /<w:tbl>.*?<\/w:tbl>|<w:p(?: [^>]*)?\/>|<w:p[ >].*?<\/w:p>/gs;
  for (const match of xml.matchAll(pattern)) {
    const block = match[0];
    if (!block.startsWith('<w:tbl>')) {
      blocks.push(text(block) || '¶');
      continue;
    }
    const rows = [...block.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((row) =>
      [...row[0].matchAll(/<w:tc>.*?<\/w:tc>/gs)].map((c) => text(c[0])).join('|')
    );
    blocks.push(`T[${rows.join(' / ')}]`);
  }
  return blocks;
}

/** Selected as rows, as the row grip and Select row do. */
const ROWS = { asRows: true };

test('an unavailable row target does not blame a content control', () => {
  const { surface } = mount();
  selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 1 }, ROWS);
  const cells = surface.state().cellSelection!;
  const part = surface.session.part();
  expect(selectedRowsPasteTarget(part, cells)).toMatchObject({ tableId: cells.tableId });
  expect(selectedRowsPasteTarget(part, { ...cells, tableId: 'missing' })).toBe(
    'rows cannot be pasted at this selection'
  );
});

describe('inserting rows when a table contains a wrapped row', () => {
  const second = `<w:tr>${cell('b1')}${cell('b2')}</w:tr>`;
  const cases = [
    ['custom XML', `<w:customXml w:element="Route">${second}</w:customXml>`],
    ['a content control', `<w:sdt><w:sdtPr/><w:sdtContent>${second}</w:sdtContent></w:sdt>`],
  ] as const;
  for (const [label, wrapped] of cases) {
    for (const region of ['row', 'table'] as const) {
      test(`Select ${region} refuses a row insertion before a row inside ${label} without clearing cells`, async () => {
        const source = mount(body().replace('a1', 'First').replace('b1', 'Last'));
        selectCellRectangle(source.surface, { row: 0, column: 0 }, { row: 1, column: 1 }, ROWS);
        const copied = source.surface.copyFlavours();
        const { editor, surface, saved } = mount(body().replace(second, wrapped));
        const first = { paragraphId: surface.session.paragraphIds()[1]!, offset: 0 };
        surface.setSelection({ anchor: first, head: first });
        expect(editor.exec({ type: 'selectTableRegion', region }).ok).toBe(true);
        const before = await saved();
        const selected = surface.state().cellSelection;
        for (const paste of [copied, { text: 'ha\thb\nhc\thd', html: TWO_BY_TWO }]) {
          expect(surface.pasteRich(paste.text, paste.html)).toBe(false);
          expect(surface.state().lastRejection).toContain('rows cannot be pasted');
          expect(await saved()).toBe(before);
          expect(surface.state().cellSelection).toEqual(selected);
        }
      });
    }
    test(`copying a row inside ${label} keeps it above the destination rows`, async () => {
      const source = mount(body().replace(second, wrapped));
      selectCellRectangle(source.surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
      const copied = source.surface.copyFlavours();
      expect(copied.html).toContain('data-docx-fragment-rows="whole"');
      const { surface, editor, saved } = mount(body().replace('b1', 'First').replace('b2', 'Last'));
      selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 1 }, ROWS);
      const before = await saved();
      expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
      const after = await saved();
      expect(outline(after)).toEqual(['before', 'T[b1|b2]', 'T[a1|a2 / First|Last]', 'after']);
      expect(after).toContain(label === 'custom XML' ? 'w:element="Route"' : '<w:sdtContent>');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await saved()).toBe(before);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(outline(after));
    });
  }
});

describe('a table pasted over selected rows', () => {
  test('goes above the first selected row, in the same table, and keeps the caret there', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    surface.type('X');
    const xml = await saved();
    expect(outline(xml)).toEqual(['before', 'T[a1|a2 / ha|hb / hc|hd / Xb1|b2]', 'after']);
  });

  test('a table copied from a browser page, with its wrapper markup, lands as rows', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich(
      'ha\thb\nhc\thd\n',
      `<meta charset='utf-8'><table border="1" style="color: rgb(0, 0, 0); font-family: Times;">` +
        '<tbody><tr><td>ha</td><td>hb</td></tr><tr><td>hc</td><td>hd</td></tr></tbody></table>' +
        '<br class="Apple-interchange-newline">'
    );
    expect(outline(await saved())).toEqual(['before', 'T[a1|a2 / ha|hb / hc|hd / b1|b2]', 'after']);
  });

  test('the paste command after selectTableRegion lands the rows the same way', async () => {
    const { editor, surface, saved } = mount();
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[3]!, offset: 0 },
      head: { paragraphId: ids[3]!, offset: 0 },
    });
    expect(editor.exec({ type: 'selectTableRegion', region: 'table' })).toMatchObject({ ok: true });
    expect(editor.exec({ type: 'paste', text: 'ha', html: TWO_BY_TWO })).toMatchObject({
      ok: true,
    });
    expect(outline(await saved())).toEqual(['before', 'T[ha|hb / hc|hd / a1|a2 / b1|b2]', 'after']);
  });

  test('over the whole table goes above its first row', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    expect(outline(await saved())).toEqual(['before', 'T[ha|hb / hc|hd / a1|a2 / b1|b2]', 'after']);
  });

  test('takes the pasted table properties, and the old rows keep theirs as row exceptions', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    const xml = await saved();
    const rows = [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((m) => m[0]);
    expect(rows).toHaveLength(4);
    // The old rows state the selected table's borders; the pasted rows need no exception.
    expect(rows[0]).toContain('<w:tblPrEx>');
    expect(rows[3]).toContain('<w:tblPrEx>');
    expect(rows[1]).not.toContain('<w:tblPrEx>');
  });

  test('a wider table shares one grid with the selected rows', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich(
      'wa\twb\twc',
      html('<tr><td>wa</td><td>wb</td><td>wc</td></tr><tr><td>wd</td><td>we</td><td>wf</td></tr>')
    );
    const xml = await saved();
    expect(outline(xml)).toEqual(['before', 'T[a1|a2 / wa|wb|wc / wd|we|wf / b1|b2]', 'after']);
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
  });

  test('splits a table with another style, and the pasted table goes between the parts', async () => {
    const { surface, saved } = mount(body('<w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr>'));
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    surface.type('X');
    const xml = await saved();
    expect(outline(xml)).toEqual(['before', 'T[a1|a2]', 'T[ha|hb / hc|hd]', 'T[Xb1|b2]', 'after']);
    expect(xml.match(/<w:tblStyle w:val="TableGrid"\/>/g)).toHaveLength(2);
  });

  test('a table with one cell pastes its content between the parts', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('x1', html('<tr><td><b>x1</b></td></tr>'));
    const xml = await saved();
    expect(outline(xml)).toEqual(['before', 'T[a1|a2]', 'x1', 'T[b1|b2]', 'after']);
    expect(xml).toContain('<w:b/>');
  });

  test('one undo step removes the paste', async () => {
    const { editor, surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual(['before', 'T[a1|a2 / b1|b2]', 'after']);
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual(['before', 'T[a1|a2 / ha|hb / hc|hd / b1|b2]', 'after']);
  });

  test('in suggesting mode the pasted rows are proposed insertions', async () => {
    const { surface, saved } = mount(body(), 'suggesting');
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    // The line break a browser copy adds after the table is proposed too, and still ignored.
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO + '<br class="Apple-interchange-newline">');
    const xml = await saved();
    const rows = [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((m) => m[0]);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatch(/<w:trPr>.*<w:ins [^>]*w:author="Reviewer"/s);
    expect(rows[2]).toMatch(/<w:trPr>.*<w:ins /s);
    expect(rows[0]).not.toContain('<w:ins ');
    expect(rows[3]).not.toContain('<w:ins ');
  });

  test('rows copied in the editor paste the same way', async () => {
    const source = mount(
      table(BORDERS).replace(
        /a1|a2|b1|b2/g,
        (m) => ({ a1: 'c1', a2: 'c2', b1: 'd1', b2: 'd2' })[m]!
      ) + '<w:p/>'
    );
    selectCellRectangle(source.surface, { row: 0, column: 0 }, { row: 1, column: 1 }, ROWS);
    const flavours = source.surface.copyFlavours();
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich(flavours.text, flavours.html);
    expect(outline(await saved())).toEqual(['before', 'T[a1|a2 / c1|c2 / d1|d2 / b1|b2]', 'after']);
  });

  test('over some cells of a row, the pasted table adds no rows', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 0 });
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    const xml = await saved();
    expect(xml.match(/<w:tr[ >]/g)).toHaveLength(2);
  });

  test('a selected row inside a vertical merge takes the whole merge, and the rows go above it', async () => {
    const merged =
      '<w:p/><w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>m</w:t></w:r></w:p></w:tc>' +
      `${cell('a2')}</w:tr>` +
      '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>' +
      `${cell('b2')}</w:tr></w:tbl><w:p/>`;
    const { surface, saved } = mount(merged);
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('ha\thb\nhc\thd', TWO_BY_TWO);
    const xml = await saved();
    // The selection holds the merged cell, which starts one row up, so nothing splits the merge.
    expect(outline(xml)).toEqual(['¶', 'T[ha|hb / hc|hd / m|a2 / |b2]', '¶']);
    expect(xml.match(/<w:vMerge/g)).toHaveLength(2);
  });

  test('pasted paragraphs over whole rows add no rows', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 }, ROWS);
    surface.pasteRich('para', '<html><body><p><b>para</b></p></body></html>');
    const xml = await saved();
    expect(xml.match(/<w:tr[ >]/g)).toHaveLength(2);
  });
});
