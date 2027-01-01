// Cut and paste of whole table rows (#2539, #2540).
//
// Copied whole rows (`tr`, ECMA-376 Part 1, 17.4.78) pasted at a caret in a cell (`tc`, 17.4.65)
// go above the caret's row, in the same table (`tbl`, 17.4.37), and keep their cell
// properties (`tcPr`, 17.4.69), such as the cell fill (`shd`, 17.4.32). A cut of whole rows
// removes them from the table, as Delete row does.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { createClipboardHandlers } from '../surface-input.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

const FILLS = ['FF0000', '00FF00', '0000FF', 'FFFF00'];
const cell = (text: string, fill?: string) =>
  '<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>' +
  (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '') +
  `</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (name: string, fill?: string) =>
  `<w:tr>${cell(`${name}1`, fill)}${cell(`${name}2`, fill)}${cell(`${name}3`, fill)}</w:tr>`;
const GRID =
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const TABLE = `<w:tbl><w:tblPr/>${GRID}${['a', 'b', 'c', 'd'].map((name, at) => row(name, FILLS[at])).join('')}</w:tbl>`;
const BODY =
  '<w:p><w:r><w:t>before</w:t></w:r></w:p>' + TABLE + '<w:p><w:r><w:t>after</w:t></w:r></w:p>';

function mount(source = BODY, mode: 'editing' | 'suggesting' = 'editing') {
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
  const caretIn = (text: string, offset = 0) => {
    const id = surface.session
      .paragraphIds()
      .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
    if (!id) throw new Error(`no paragraph ${text}`);
    surface.setSelection({
      anchor: { paragraphId: id, offset },
      head: { paragraphId: id, offset },
    });
  };
  return { editor, surface, saved, caretIn };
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
    const rows = [...block.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((r) =>
      [...r[0].matchAll(/<w:tc>.*?<\/w:tc>/gs)].map((c) => text(c[0])).join('|')
    );
    blocks.push(`T[${rows.join(' / ')}]`);
  }
  return blocks;
}

/** The fill of the first cell of each row of the first table. */
function rowFills(xml: string): (string | null)[] {
  const tableXml = xml.match(/<w:tbl>.*<\/w:tbl>/s)?.[0] ?? '';
  return [...tableXml.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map(
    (r) => r[0].match(/<w:shd [^>]*w:fill="([0-9A-F]+)"/)?.[1] ?? null
  );
}

const ORIGINAL = 'T[a1|a2|a3 / b1|b2|b3 / c1|c2|c3 / d1|d2|d3]';

describe('copied rows pasted into a table of the other direction', () => {
  // `bidiVisual` (`CT_OnOff`, ECMA-376 Part 1, 17.4.1) applies to the whole table and has no
  // row exception form (`CT_TblPrExBase`, 17.4.60): pasted rows take the target's direction.
  const RTL_PR = '<w:tblPr><w:bidiVisual/></w:tblPr>';
  const table = (tblPr: string, names: string[]) =>
    `<w:tbl>${tblPr}${GRID}${names.map((name) => row(name)).join('')}</w:tbl>`;
  const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const tables = (xml: string) => xml.match(/<w:tbl>.*?<\/w:tbl>/gs) ?? [];

  test.each(['<w:tblPr/>', ''])(
    'a left-to-right row with properties %j joins a right-to-left table',
    async (properties) => {
      const source = table(properties, ['a', 'b']) + para('mid') + table(RTL_PR, ['r', 's']);
      const { surface, saved, caretIn } = mount(source + para('after'));
      selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 2 });
      const copied = surface.copyFlavours();
      caretIn('s2');
      expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
      const xml = await saved();
      expect(outline(xml)).toEqual([
        'T[a1|a2|a3 / b1|b2|b3]',
        'mid',
        'T[r1|r2|r3 / a1|a2|a3 / s1|s2|s3]',
        'after',
      ]);
      expect(tables(xml)[1]).toContain('<w:bidiVisual/>');
      surface.undo();
      expect(outline(await saved())[2]).toBe('T[r1|r2|r3 / s1|s2|s3]');
    }
  );

  test('a right-to-left row joins a left-to-right table and follows its direction', async () => {
    const source = table(RTL_PR, ['r', 's']) + para('mid') + table('<w:tblPr/>', ['a', 'b']);
    const { surface, saved, caretIn } = mount(source + para('after'));
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('b2');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(outline(xml)[2]).toBe('T[a1|a2|a3 / r1|r2|r3 / b1|b2|b3]');
    expect(tables(xml)).toHaveLength(2);
    expect(tables(xml)[1]).not.toContain('bidiVisual');
  });
});

describe('copied rows pasted at a caret in a cell (#2539)', () => {
  test('go above the caret row in the same table, with their own fills', async () => {
    const { surface, saved, caretIn } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('d2', 1);
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    // The caret stays where it was, in the caret row.
    surface.type('X');
    const xml = await saved();
    expect(outline(xml)).toEqual([
      'before',
      'T[a1|a2|a3 / b1|b2|b3 / c1|c2|c3 / b1|b2|b3 / d1|dX2|d3]',
      'after',
    ]);
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
    expect(rowFills(xml)).toEqual([FILLS[0], FILLS[1], FILLS[2], FILLS[1], FILLS[3]]);
  });

  test('a copy of the whole table pastes as rows too', async () => {
    const { editor, surface, saved, caretIn } = mount();
    caretIn('a1');
    expect(editor.exec({ type: 'selectTableRegion', region: 'table' })).toMatchObject({ ok: true });
    const copied = surface.copyFlavours();
    caretIn('b1');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(outline(xml)).toEqual([
      'before',
      'T[a1|a2|a3 / a1|a2|a3 / b1|b2|b3 / c1|c2|c3 / d1|d2|d3 / b1|b2|b3 / c1|c2|c3 / d1|d2|d3]',
      'after',
    ]);
  });

  test('one undo step removes the paste, and redo puts it back', async () => {
    const { editor, surface, saved, caretIn } = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('c1');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual(['before', ORIGINAL, 'after']);
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual([
      'before',
      'T[a1|a2|a3 / b1|b2|b3 / a1|a2|a3 / c1|c2|c3 / d1|d2|d3]',
      'after',
    ]);
  });

  test('in suggesting mode the pasted rows are proposed insertions', async () => {
    const { surface, saved, caretIn } = mount(BODY, 'suggesting');
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('c1');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    const rows = [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((m) => m[0]);
    expect(rows).toHaveLength(5);
    expect(rows[2]).toMatch(/<w:trPr>.*<w:ins [^>]*w:author="Reviewer"/s);
    for (const at of [0, 1, 3, 4]) expect(rows[at]).not.toContain('<w:ins ');
  });

  test('the paste command lands the rows the same way', async () => {
    const { editor, surface, saved, caretIn } = mount();
    selectCellRectangle(surface, { row: 3, column: 0 }, { row: 3, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('a3', 2);
    expect(editor.exec({ type: 'paste', text: copied.text, html: copied.html! })).toMatchObject({
      ok: true,
    });
    expect(outline(await saved())).toEqual([
      'before',
      'T[d1|d2|d3 / a1|a2|a3 / b1|b2|b3 / c1|c2|c3 / d1|d2|d3]',
      'after',
    ]);
  });

  test('text selected in a cell counts as the caret: the rows go above, and the text stays', async () => {
    const { surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    const copied = surface.copyFlavours();
    const id = surface.session
      .paragraphIds()
      .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === 'd2')!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 0 },
      head: { paragraphId: id, offset: 2 },
    });
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(outline(xml)).toEqual([
      'before',
      'T[a1|a2|a3 / b1|b2|b3 / c1|c2|c3 / b1|b2|b3 / d1|d2|d3]',
      'after',
    ]);
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
  });

  test('a caret in a vertically merged row takes the rows above the whole merge', async () => {
    const merged =
      `<w:p/><w:tbl><w:tblPr/>${GRID}${row('a', FILLS[0])}` +
      '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>m</w:t></w:r></w:p></w:tc>' +
      `${cell('b2')}${cell('b3')}</w:tr>` +
      '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>' +
      `${cell('c2')}${cell('c3')}</w:tr></w:tbl><w:p/>`;
    const { surface, saved, caretIn } = mount(merged);
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('c2');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(outline(xml)).toEqual(['¶', 'T[a1|a2|a3 / a1|a2|a3 / m|b2|b3 / |c2|c3]', '¶']);
    expect(xml.match(/<w:vMerge/g)).toHaveLength(2);
  });

  test('a table in a content-locked control refuses the rows, and no nested table lands', async () => {
    const locked =
      '<w:p/><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
      TABLE +
      '</w:sdtContent></w:sdt><w:p/>';
    const source = mount();
    selectCellRectangle(source.surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    const copied = source.surface.copyFlavours();
    const { surface, saved, caretIn } = mount(locked);
    caretIn('c2');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(false);
    const xml = await saved();
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
    expect(xml.match(/<w:tr[ >]/g)).toHaveLength(4);
    expect(surface.state().lastRejection).toBeTruthy();
  });

  test('a table whose rows sit in a content control refuses the rows with a reason', async () => {
    const wrapped = TABLE.replace(
      /(<w:tr>.*?<\/w:tr>)(<w:tr>.*?<\/w:tr>)/s,
      '$1<w:sdt><w:sdtPr/><w:sdtContent>$2</w:sdtContent></w:sdt>'
    );
    const source = mount();
    selectCellRectangle(source.surface, { row: 0, column: 0 }, { row: 0, column: 2 });
    const copied = source.surface.copyFlavours();
    const { surface, saved, caretIn } = mount(`<w:p/>${wrapped}<w:p/>`);
    caretIn('c2');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(false);
    const xml = await saved();
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
    expect(surface.state().lastRejection).toContain('inside a content control');
  });

  test('pasted rows keep their fills after save and reopen', async () => {
    const first = mount();
    selectCellRectangle(first.surface, { row: 2, column: 0 }, { row: 2, column: 2 });
    const copied = first.surface.copyFlavours();
    first.caretIn('a1');
    expect(first.surface.pasteRich(copied.text, copied.html)).toBe(true);
    const bytes = new Uint8Array(await first.editor.save());
    const container = document.createElement('div');
    document.body.append(container);
    const reopened = createDocxEditor({ container, document: bytes });
    cleanups.push(() => {
      reopened.destroy();
      container.remove();
    });
    const xml = strFromU8(unzipSync(new Uint8Array(await reopened.save()))['word/document.xml']!);
    expect(rowFills(xml)).toEqual([FILLS[2], FILLS[0], FILLS[1], FILLS[2], FILLS[3]]);
  });
});

describe('a paste at a caret that does not hold whole rows', () => {
  test('a copy of some cells of a row adds no rows to the table', async () => {
    const { surface, saved, caretIn } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 });
    const copied = surface.copyFlavours();
    caretIn('d2');
    surface.pasteRich(copied.text, copied.html);
    const xml = await saved();
    const outer = xml.match(/<w:tbl>.*<\/w:tbl>/s)![0];
    expect(outer.match(/<w:tr[ >]/g)!.length).toBeLessThan(6);
    expect(outline(xml)[1]).not.toContain('b1|b2|b3 / d1');
  });

  test('a table from another application at a caret in a cell lands in the cell', async () => {
    const { surface, saved, caretIn } = mount();
    caretIn('d2');
    surface.pasteRich(
      'x\ty',
      '<html><body><table><tr><td>x</td><td>y</td></tr></table></body></html>'
    );
    const xml = await saved();
    // The outer table keeps its four rows; the pasted table nests in the cell.
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
  });

  test('plain text at a caret in a cell lands as text', async () => {
    const { surface, saved, caretIn } = mount();
    caretIn('d2', 1);
    surface.pasteRich('b1\tb2\tb3', null);
    const xml = await saved();
    expect(xml.match(/<w:tr[ >]/g)).toHaveLength(4);
    expect(xml).toContain('db1\tb2\tb32');
  });

  test('copied rows at a caret outside a table land as a table', async () => {
    const { surface, saved, caretIn } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    const copied = surface.copyFlavours();
    caretIn('after', 5);
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(outline(xml)[1]).toBe(ORIGINAL);
  });
});

describe('a cut of whole rows (#2540)', () => {
  test('removes the rows and copies them, and one undo step restores them', async () => {
    const { editor, surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 2, column: 2 });
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual(['before', 'T[a1|a2|a3 / d1|d2|d3]', 'after']);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    const restored = await saved();
    expect(outline(restored)).toEqual(['before', ORIGINAL, 'after']);
    expect(rowFills(restored)).toEqual(FILLS);
  });

  test('the cut event removes a row selected with selectTableRegion', async () => {
    const { editor, surface, saved, caretIn } = mount();
    caretIn('c2');
    expect(editor.exec({ type: 'selectTableRegion', region: 'row' })).toMatchObject({ ok: true });
    const written: Record<string, string> = {};
    const event = new Event('cut', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (type: string, value: string) => (written[type] = value) },
    });
    createClipboardHandlers(surface).onCut(event);
    expect(event.defaultPrevented).toBe(true);
    expect(written['text/plain']).toContain('c1');
    expect(written['text/html']).toContain('data-docx-fragment-rows="whole"');
    expect(outline(await saved())).toEqual([
      'before',
      'T[a1|a2|a3 / b1|b2|b3 / d1|d2|d3]',
      'after',
    ]);
  });

  test('cut and paste at a caret moves the rows with their fills', async () => {
    const { editor, surface, saved, caretIn } = mount();
    selectCellRectangle(surface, { row: 3, column: 0 }, { row: 3, column: 2 });
    const copied = surface.copyFlavours();
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    caretIn('b1');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(outline(xml)).toEqual([
      'before',
      'T[a1|a2|a3 / d1|d2|d3 / b1|b2|b3 / c1|c2|c3]',
      'after',
    ]);
    expect(rowFills(xml)).toEqual([FILLS[0], FILLS[3], FILLS[1], FILLS[2]]);
  });

  test('cut and paste over a selected row moves the rows', async () => {
    const { editor, surface, saved } = mount();
    const asRows = { asRows: true };
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 2 }, asRows);
    const copied = surface.copyFlavours();
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    selectCellRectangle(surface, { row: 2, column: 0 }, { row: 2, column: 2 }, asRows);
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const xml = await saved();
    expect(outline(xml)).toEqual([
      'before',
      'T[b1|b2|b3 / c1|c2|c3 / a1|a2|a3 / d1|d2|d3]',
      'after',
    ]);
    expect(rowFills(xml)).toEqual([FILLS[1], FILLS[2], FILLS[0], FILLS[3]]);
  });

  test('a cut of some cells of a row clears them and keeps the row', async () => {
    const { editor, surface, saved } = mount();
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 1 });
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual([
      'before',
      'T[a1|a2|a3 / ||b3 / c1|c2|c3 / d1|d2|d3]',
      'after',
    ]);
  });

  test('a cut of every row removes the table, as Delete row does', async () => {
    const { editor, surface, saved } = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 3, column: 2 });
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    const xml = await saved();
    expect(xml).not.toContain('<w:tbl>');
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(outline(await saved())).toEqual(['before', ORIGINAL, 'after']);
  });

  test('in suggesting mode the cut rows are proposed deletions', async () => {
    const { editor, surface, saved } = mount(BODY, 'suggesting');
    selectCellRectangle(surface, { row: 1, column: 0 }, { row: 1, column: 2 });
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    const xml = await saved();
    const rows = [...xml.matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((m) => m[0]);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatch(/<w:trPr>.*<w:del [^>]*w:author="Reviewer"/s);
    for (const at of [0, 2, 3]) expect(rows[at]).not.toContain('<w:del ');
  });

  test('in suggesting mode a cut of every row copies them and proposes to delete each', async () => {
    const { surface, saved } = mount(BODY, 'suggesting');
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 3, column: 2 });
    const written: Record<string, string> = {};
    const event = new Event('cut', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (type: string, value: string) => (written[type] = value) },
    });
    createClipboardHandlers(surface).onCut(event);
    expect(written['text/plain']).toContain('a1');
    expect(written['text/plain']).toContain('d3');
    const xml = await saved();
    expect(outline(xml)).toEqual(['before', ORIGINAL, 'after']);
    expect(xml.match(/<w:trPr>(?:(?!<\/w:trPr>).)*<w:del /gs)).toHaveLength(4);
    expect(surface.state().lastRejection).toBeNull();
  });
});

describe('row boundaries with wrapped cells', () => {
  const xml = (content: string) => `<w:customXml w:element="Gate">${content}</w:customXml>`;
  const control = (content: string) =>
    `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const schedule = (wrap: (s: string) => string) =>
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `<w:tr>${wrap(cell('A'))}${cell('B')}</w:tr><w:tr>${cell('C')}${wrap(cell('D'))}</w:tr>` +
    '</w:tbl><w:p><w:r><w:t>End</w:t></w:r></w:p>';

  for (const [label, wrap] of [
    ['custom XML', xml],
    ['a control', control],
    ['both wrappers', (s: string) => xml(control(s))],
  ] as const) {
    test(`cutting one column preserves the other column inside ${label}`, async () => {
      const { surface, editor, saved } = mount(schedule(wrap));
      selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
      const copied = surface.copyFlavours();
      expect(copied.text).toBe('B\nD');
      expect(editor.exec({ type: 'cut' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[A| / C|]', 'End']);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[A|B / C|D]', 'End']);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[A| / C|]', 'End']);
      selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
      expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
      expect(outline(await saved())).toEqual(['T[A|B / C|D]', 'End']);
    });
  }

  for (const [label, wrap] of [
    ['custom XML', xml],
    ['a control', control],
  ] as const) {
    test(`copying one column when both cells share ${label} includes only selected cells`, async () => {
      const table = schedule((s) => s)
        .replace(cell('A') + cell('B'), wrap(cell('A') + cell('B')))
        .replace(cell('C') + cell('D'), wrap(cell('C') + cell('D')));
      const { surface, editor, saved } = mount(table);
      selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
      const copied = surface.copyFlavours();
      expect(copied.text).toBe('B\nD');
      expect(copied.html).not.toContain('>A<');
      expect(copied.html).not.toContain('>C<');
      expect(editor.exec({ type: 'cut' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[A| / C|]', 'End']);
      selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
      expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
      expect(outline(await saved())).toEqual(['T[A|B / C|D]', 'End']);
    });

    test(`a whole row with ${label} pastes above the caret without losing a cell`, async () => {
      const { surface, editor, saved, caretIn } = mount(schedule(wrap));
      selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 1 }, { asRows: true });
      const copied = surface.copyFlavours();
      expect(copied.text).toBe('A\tB');
      expect(editor.exec({ type: 'cut' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[C|D]', 'End']);
      caretIn('D');
      expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
      const pasted = await saved();
      expect(outline(pasted)).toEqual(['T[A|B / C|D]', 'End']);
      expect(pasted.split(wrap === xml ? '<w:customXml ' : '<w:sdtContent>')).toHaveLength(3);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[C|D]', 'End']);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(outline(await saved())).toEqual(['T[A|B / C|D]', 'End']);
    });
  }

  test('different grids keep the pasted table intact above the selected row', async () => {
    const source = mount(schedule(xml));
    selectCellRectangle(
      source.surface,
      { row: 0, column: 0 },
      { row: 0, column: 1 },
      { asRows: true }
    );
    const copied = source.surface.copyFlavours();
    const { surface, saved, caretIn } = mount(schedule(xml).replace('w:w="2000"', 'w:w="3000"'));
    caretIn('B');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    expect(outline(await saved())).toEqual(['T[A|B]', 'T[A|B / C|D]', 'End']);
  });

  test('a merge marker in an unselected cell cannot turn a cut into row deletion', async () => {
    const marker = (s: string) => xml(cell(s).replace('<w:tcPr>', '<w:tcPr><w:vMerge/>'));
    const table = schedule((s) => s)
      .replace(cell('A'), marker('A'))
      .replace(cell('C'), marker('C'));
    const { surface, editor, saved } = mount(table);
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
    expect(surface.copyFlavours().text).toBe('B\nD');
    expect(editor.exec({ type: 'cut' }).ok).toBe(true);
    expect(outline(await saved())).toEqual(['T[A| / C|]', 'End']);
  });

  test('a foreign wrapper beside an XML cell keeps the hidden cell during a cut', async () => {
    const hidden = `<x:extra xmlns:x="urn:extra">${cell('Hidden')}</x:extra>`;
    const { surface, editor, saved } = mount(schedule(xml).replace(cell('B'), cell('B') + hidden));
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 1 }, { asRows: true });
    const copied = surface.copyFlavours();
    expect(copied.text).toBe('A\tB');
    expect(copied.html).not.toContain('>Hidden<');
    expect(editor.exec({ type: 'cut' }).ok).toBe(true);
    expect(outline(await saved())).toEqual(['T[||Hidden / C|D]', 'End']);
  });

  test('pasting above a vertical merge uses the row with the XML merge start', async () => {
    const source = mount(schedule(xml));
    selectCellRectangle(
      source.surface,
      { row: 0, column: 0 },
      { row: 0, column: 1 },
      { asRows: true }
    );
    const copied = source.surface.copyFlavours();
    const merged = schedule(xml)
      .replace(cell('A'), cell('Start').replace('<w:tcPr>', '<w:tcPr><w:vMerge w:val="restart"/>'))
      .replace(cell('C'), cell('').replace('<w:tcPr>', '<w:tcPr><w:vMerge/>'));
    const { surface, saved, caretIn } = mount(merged);
    caretIn('D');
    expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
    const pasted = await saved();
    expect(outline(pasted)).toEqual(['T[A|B / Start|B / |D]', 'End']);
    expect(pasted.split('<w:vMerge')).toHaveLength(3);
  });

  test('typing after deleting the final row starts in the same column', async () => {
    const { editor, saved, caretIn } = mount(schedule(xml));
    caretIn('D');
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(outline(await saved())).toEqual(['T[A|XB]', 'End']);
  });

  test('a row with one wrapped cell still has a destination for the caret', async () => {
    const single = (s: string) => `<w:tr>${xml(cell(s))}</w:tr>`;
    const { editor, saved, caretIn } = mount(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
        single('North') +
        single('South') +
        '</w:tbl><w:p/>'
    );
    caretIn('South');
    const remove = { type: 'deleteRow' } as const;
    expect(editor.can(remove).ok).toBe(true);
    expect(editor.exec(remove).ok).toBe(true);
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(outline(await saved())[0]).toBe('T[XNorth]');
  });
});
