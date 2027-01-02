// Cell selection polish (issue #2637). Selected cells (`w:tc`, CT_Tc, ECMA-376 Part 1, 17.4.65)
// hide the painted caret, and Delete rows (`w:tr`, 17.4.78) puts the caret in the row that takes
// the deleted rows' place.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (index: number) =>
  `<w:tr><w:tc>${p(`a${index}`)}</w:tc><w:tc>${p(`b${index}`)}</w:tc></w:tr>`;
const table = (rows: number) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  Array.from({ length: rows }, (_, index) => row(index)).join('') +
  `</w:tbl>${p('after')}`;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string): { editor: DocxEditorInstance; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body), author: 'Writer' });
  if (!editor.surface) throw new Error('surface failed to mount');
  editors.push(editor);
  return { editor, container };
}

function caretIn(editor: DocxEditorInstance, text: string, offset = 0): void {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((candidate) => paragraphTextFromLayout(surface.layout(), candidate) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  surface.setSelection({ anchor: { paragraphId: id, offset }, head: { paragraphId: id, offset } });
}

const caretText = (editor: DocxEditorInstance) => {
  const surface = editor.surface!;
  const { head } = surface.state().selection;
  return paragraphTextFromLayout(surface.layout(), head.paragraphId);
};

const paintedCaret = (container: HTMLElement) =>
  container.querySelector('.docx-editor-one-surface__caret');

test('a cell selection hides the painted caret, and a caret placed again shows it', () => {
  const { editor, container } = mount(table(3));
  caretIn(editor, 'a0', 1);
  editor.focus();
  expect(paintedCaret(container)).not.toBeNull();
  selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
  expect(paintedCaret(container)).toBeNull();
  // The cells keep a collapsed DOM selection in one cell: the browser's caret is hidden too.
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  expect(pages.style.getPropertyValue('caret-color')).toBe('transparent');
  // One selected cell is a cell selection too.
  selectCellRectangle(editor.surface!, { row: 2, column: 0 }, { row: 2, column: 0 });
  expect(paintedCaret(container)).toBeNull();
  caretIn(editor, 'a0', 1);
  editor.focus();
  expect(paintedCaret(container)).not.toBeNull();
});

test('Delete rows puts the caret in the row that takes their place, in the same column', () => {
  const { editor } = mount(table(5));
  selectCellRectangle(editor.surface!, { row: 1, column: 1 }, { row: 2, column: 1 });
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('b3');
  // A caret row deletes one row, and the caret moves down into the next row.
  caretIn(editor, 'a3');
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('a4');
});

test('Delete rows keeps the same column next to a row inside a content control', async () => {
  const { editor } = mount(
    table(4).replace(row(1), `<w:sdt><w:sdtPr/><w:sdtContent>${row(1)}</w:sdtContent></w:sdt>`)
  );
  const surface = editor.surface!;
  const remove = { type: 'deleteRow' } as const;
  selectCellRectangle(surface, { row: 3, column: 1 }, { row: 2, column: 1 });
  expect(editor.can(remove).ok).toBe(true);
  expect(editor.exec(remove).ok).toBe(true);
  expect(caretText(editor)).toBe('b1');
  expect(surface.session.bodyText()).toBe('a0\nb0\na1\nb1\nafter');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(surface.session.bodyText()).toContain('a3\nb3');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(caretText(editor)).toBe('b1');
  expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await editor.save(),
  });
  editors.push(reopened);
  expect(reopened.surface!.session.bodyText()).toBe('a0\nb0\na1\nXb1\nafter');
});

const markedRow = (i: number) =>
  row(i).replace('<w:tr>', '<w:tr><w:trPr><w:del w:author="Other" w:id="7"/></w:trPr>');

test('Typing after row deletion skips rows pending deletion, including enclosed rows', async () => {
  const marked = markedRow(1);
  const wrapped = `<w:customXml w:element="item">${marked}</w:customXml>`;
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${marked}</w:sdtContent></w:sdt>`;
  for (const [rows, source, expected] of [
    [row(0) + marked + row(2), 'a0', 'a2'],
    [row(0) + wrapped + row(2), 'b0', 'b2'],
    [row(0) + control + row(2), 'b2', 'b0'],
    [row(0) + wrapped, 'a0', 'after'],
  ] as const) {
    const { editor } = mount(table(1).replace(row(0), rows));
    caretIn(editor, source);
    expect(editor.can({ type: 'deleteRow' }).ok).toBe(true);
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(caretText(editor)).toBe(expected);
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(editor)).toBe(`X${expected}`);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toContain('>a1<');
    expect(xml).toContain('>b1<');
    expect(xml).toContain('<w:del ');
  }
});

test('Typing after deletion skips collapsed rows and hidden rows in nested tables', async () => {
  // w:hidden (CT_OnOff, §17.4.20) collapses this row because each
  // paragraph mark and run has w:vanish (CT_OnOff, §17.3.2.41).
  const hidden = '<w:rPr><w:vanish/></w:rPr>';
  const collapsed = row(1)
    .replace('<w:tr>', '<w:tr><w:trPr><w:hidden/></w:trPr>')
    .replaceAll('<w:p><w:r>', `<w:p><w:pPr>${hidden}</w:pPr><w:r>${hidden}`);
  const nested = table(2).replace(row(0), markedRow(4)).replace(p('after'), '');
  const enclosed = `<w:customXml w:element="item">${row(2).replace(p('a2'), nested + p('a2'))}</w:customXml>`;
  for (const [type, rows, source, expected, preserved] of [
    ['deleteRow', row(0) + collapsed + row(2), 'a0', 'a2', 'a1'],
    ['deleteColumn', collapsed + row(2), 'a2', 'b2', 'b1'],
    ['deleteRow', row(0) + enclosed, 'a0', 'a1', 'a4'],
    ['deleteColumn', row(0).replace(p('b0'), nested + p('b0')), 'a0', 'a1', 'a4'],
  ] as const) {
    const { editor } = mount(table(1).replace(row(0), rows));
    caretIn(editor, source);
    expect(editor.can({ type }).ok).toBe(true);
    expect(editor.exec({ type }).ok).toBe(true);
    expect(caretText(editor)).toBe(expected);
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(editor)).toBe(`X${expected}`);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toContain(`>${preserved}<`);
  }
});

test('Deleting the last visible row can use the empty paragraph after the final table', async () => {
  const { editor } = mount(table(2).replace(row(1), markedRow(1)).replace(p('after'), ''));
  caretIn(editor, 'b0');
  expect(editor.can({ type: 'deleteRow' }).ok).toBe(true);
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  expect(caretText(editor)).toBe('X');
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect(xml.indexOf('>X<')).toBeGreaterThan(xml.indexOf('</w:tbl>'));
});

test('Removing a vertical merge restart exposes only the visible nested text for typing', async () => {
  const merged = (i: number, kind: string) =>
    row(i).replace('<w:tc>', `<w:tc><w:tcPr><w:vMerge w:val="${kind}"/></w:tcPr>`);
  const first = merged(0, 'restart');
  const second = merged(1, 'continue');
  const nested = table(2)
    .replace(row(0), markedRow(4))
    .replace(row(1), row(3))
    .replace(p('after'), '');
  const content = second.replace(p('a1'), nested + p('a1'));
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  for (const [rows, track, expected, view, filter] of [
    [second + markedRow(2), false, 'a1', 'proposed', false],
    [second, true, 'a1', 'proposed', false],
    [content, true, 'a3', 'proposed', false],
    [control, false, 'a3', 'proposed', false],
    [second, true, 'after', 'all-markup', false],
    [control, false, 'a3', 'all-markup', true],
    [control, false, 'a3', 'all-markup', false],
  ] as const) {
    const { editor } = mount(table(1).replace(row(0), first + rows));
    if (track) editor.surface!.setEditingMode('suggest');
    editor.surface!.setRevisionDisplayMode(view);
    if (filter) editor.surface!.setRevisionAuthorVisible('Other', false);
    caretIn(editor, 'a0');
    expect(editor.can({ type: 'deleteRow' }).ok).toBe(true);
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(caretText(editor)).toBe(expected);
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(editor)).toBe(`X${expected}`);
    if (expected === 'a3') {
      const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
      expect(xml).toContain('>a4<');
    }
  }
});

test('A row pending deletion must not receive text when it takes over a vertical merge', () => {
  const withMerge = (content: string, value: string) =>
    content.replace('<w:tc>', `<w:tc><w:tcPr><w:vMerge w:val="${value}"/></w:tcPr>`);
  const a = withMerge(markedRow(0), 'restart');
  const b = withMerge(row(1), 'restart');
  const c = withMerge(row(2), 'continue');
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${c}</w:sdtContent></w:sdt>`;
  for (const last of [c, control]) {
    const { editor } = mount(table(1).replace(row(0), a + b + last));
    const surface = editor.surface!;
    surface.setRevisionDisplayMode('all-markup');
    caretIn(editor, 'a1');
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(caretText(editor)).toBe('after');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    surface.setRevisionDisplayMode('proposed');
    expect(caretText(editor)).toBe('Xafter');
  }
});

test('A hidden run after the table does not prevent deletion above a vertical merge', () => {
  const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r>';
  const ending = p('End').replace('<w:p>', `<w:p>${hidden}`);
  const merged = (text: string, value: string) =>
    `<w:tr><w:tc><w:tcPr><w:vMerge w:val="${value}"/></w:tcPr>${p(text)}</w:tc></w:tr>`;
  const rows = merged('A', 'restart') + merged('B', 'continue');
  const body = `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>${ending}`;
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${p('B')}</w:sdtContent></w:sdt>`;
  const wrapped = body.replace(p('B'), control);
  for (const [source, track, view, expected] of [
    [body, false, 'proposed', 'B'],
    [p('Intro') + body, true, 'all-markup', 'Intro'],
    [wrapped, false, 'proposed', 'B'],
    [wrapped, true, 'proposed', 'B'],
  ] as const) {
    const { editor } = mount(source);
    if (track) editor.surface!.setEditingMode('suggest');
    editor.surface!.setRevisionDisplayMode(view);
    caretIn(editor, 'A');
    expect(editor.can({ type: 'deleteRow' }).ok).toBe(true);
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(caretText(editor)).toBe(expected);
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(editor)).toBe(`X${expected}`);
  }
});

test('After deletion, typing cannot inherit the first run’s hidden text formatting', async () => {
  const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Secret</w:t></w:r>';
  const content = p('Visible').replace('<w:p>', `<w:p>${hidden}`);
  const enclosed = `<w:customXml w:element="item">${row(1).replace(p('a1'), content)}</w:customXml>`;
  for (const [type, body] of [
    ['deleteRow', table(2).replace(row(1), enclosed)],
    ['deleteColumn', table(1).replace(p('b0'), content)],
  ] as const) {
    const { editor } = mount(body);
    caretIn(editor, 'a0');
    expect(editor.exec({ type }).ok).toBe(true);
    expect(caretText(editor)).toBe('after');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(editor)).toBe('Xafter');
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toContain('>Secret<');
    expect(xml).toContain('>Visible<');
  }
});

test('Deleting the last row or the whole table skips pending deletions in the next table', async () => {
  const next = table(2).replace(row(0), markedRow(4));
  for (const type of ['deleteRow', 'deleteTable'] as const) {
    for (const track of [false, true]) {
      const { editor } = mount(table(1).replace(p('after'), next));
      if (track) editor.surface!.setEditingMode('suggest');
      caretIn(editor, 'a0');
      expect(editor.can({ type }).ok).toBe(true);
      expect(editor.exec({ type }).ok).toBe(true);
      expect(caretText(editor)).toBe('a1');
      expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
      expect(caretText(editor)).toBe('Xa1');
      const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
      expect(xml).toContain('>a4<');
      expect(xml).toContain('>b4<');
    }
  }
});

test('A table deletion needs a visible place to type, including for Backspace', () => {
  const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Secret</w:t></w:r>';
  const last = table(1).replace(p('after'), `<w:p>${hidden}</w:p>`);
  for (const track of [false, true]) {
    const { editor } = mount(last);
    const surface = editor.surface!;
    if (track) surface.setEditingMode('suggest');
    caretIn(editor, 'a0');
    const before = surface.session.part();
    const refusal = editor.can({ type: 'deleteTable' });
    expect(refusal).toMatchObject({
      ok: false,
      reason: 'this table change would leave no visible place to type',
    });
    expect(editor.exec({ type: 'deleteTable' })).toEqual(refusal);
    expect(editor.exec({ type: 'selectTableRegion', region: 'table' }).ok).toBe(true);
    surface.deleteBackward();
    expect(surface.session.part()).toBe(before);

    const other = mount(p('Before') + last).editor;
    if (track) other.surface!.setEditingMode('suggest');
    caretIn(other, 'a0');
    expect(other.exec({ type: 'selectTableRegion', region: 'table' }).ok).toBe(true);
    other.surface!.deleteBackward();
    expect(caretText(other)).toBe('Before');
    expect(other.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(other)).toBe('XBefore');
  }
});

test('Column deletion places the caret in the first visible row', () => {
  for (const track of [false, true]) {
    const { editor } = mount(table(2).replace(row(0), markedRow(0)));
    if (track) editor.surface!.setEditingMode('suggest');
    caretIn(editor, 'a1');
    expect(editor.can({ type: 'deleteColumn' }).ok).toBe(true);
    expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(true);
    expect(caretText(editor)).toBe('b1');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(caretText(editor)).toBe('Xb1');
  }
});

test('Delete rows cannot leave only a wrapped row with no cells', () => {
  const { editor } = mount(
    table(3).replace(row(2), '<w:customXml w:element="item"><w:tr/></w:customXml>')
  );
  const surface = editor.surface!;
  const original = surface.session.part();
  selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
  const remove = { type: 'deleteRow' } as const;
  expect(editor.can(remove).ok).toBe(false);
  expect(editor.exec(remove).ok).toBe(false);
  expect(surface.session.part()).toBe(original);
});

test('Delete rows requires a paragraph for the caret in the remaining cell', () => {
  const empty = '<w:tc><w:sdt><w:sdtPr/><w:sdtContent/></w:sdt></w:tc>';
  const last = `<w:customXml w:element="order"><w:tr>${empty}</w:tr></w:customXml>`;
  const { editor } = mount(table(2).replace(row(1), last));
  caretIn(editor, 'a0');
  const original = editor.surface!.session.part();
  expect(editor.can({ type: 'deleteRow' }).ok).toBe(false);
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(false);
  expect(editor.surface!.session.part()).toBe(original);
});

test('Row and column deletion skip preserved paragraphs when placing the caret', async () => {
  const hidden = `<extra:group xmlns:extra="urn:example">${p('Hidden')}</extra:group>`;
  const survivor = row(1).replace(p('a1'), hidden + p('Shown'));
  const wrapped = `<w:customXml w:element="order">${survivor}</w:customXml>`;
  const cases = [
    ['deleteRow', row(0) + survivor, 'XShown\nb1\nafter'],
    ['deleteRow', row(0) + wrapped, 'XShown\nb1\nafter'],
    ['deleteRow', wrapped + row(0), 'XShown\nb1\nafter'],
    ['deleteColumn', row(0).replace(p('b0'), hidden + p('Shown')), 'XShown\nafter'],
  ] as const;
  for (const [type, rows, expected] of cases) {
    const { editor } = mount(table(1).replace(row(0), rows));
    caretIn(editor, 'a0');
    expect(editor.exec({ type }).ok).toBe(true);
    expect(caretText(editor)).toBe('Shown');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    const saved = await editor.save();
    const xml = strFromU8(unzipSync(new Uint8Array(saved))['word/document.xml']!);
    expect(xml).toContain('>Hidden<');
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: saved,
    });
    editors.push(reopened);
    expect(reopened.surface!.session.bodyText()).toBe(expected);
  }
});

test('A split or column deletion beside a merge keeps typing in the visible paragraph', async () => {
  const hidden = `<extra:group xmlns:extra="urn:example">${p('Hidden')}</extra:group>`;
  const span = '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>';
  const grid = '<w:gridCol w:w="2000"/>';
  for (const action of ['split', 'merged', 'tracked']) {
    const cell = `<w:tc>${action === 'tracked' ? '' : span}${hidden}${p('Shown')}</w:tc>`;
    const other = `<w:tc>${p('Other')}</w:tc>`;
    const cells = action === 'split' ? cell + other : other + cell;
    const body = `<w:tbl><w:tblGrid>${grid.repeat(action === 'tracked' ? 2 : 3)}</w:tblGrid><w:tr>${cells}</w:tr></w:tbl>`;
    const { editor } = mount(body + p('after'));
    caretIn(editor, action === 'split' ? 'Shown' : 'Other');
    if (action === 'tracked') editor.surface!.setEditingMode('suggest');
    const result =
      action === 'split'
        ? editor.exec({ type: 'splitCell', rows: 1, cols: 2 })
        : editor.exec({ type: 'deleteColumn' });
    expect(result.ok).toBe(true);
    expect(caretText(editor)).toBe('Shown');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(editor.surface!.session.bodyText()).toContain('XShown');
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toContain('>Hidden<');
    if (action === 'tracked') expect(xml).toContain('<w:cellDel');
  }
});

test('A preserved paragraph alone cannot receive input after deletion', () => {
  const hidden = `<extra:group xmlns:extra="urn:example">${p('Hidden')}</extra:group>`;
  const cell = `<w:tc>${hidden}</w:tc>`;
  const spanning = cell.replace('<w:tc>', '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>');
  const merged = table(1)
    .replace('</w:tblGrid>', '<w:gridCol w:w="3000"/></w:tblGrid>')
    .replace(`<w:tc>${p('b0')}</w:tc>`, spanning);
  const cases = [
    ['deleteRow', table(2).replace(p('a1'), hidden), false],
    ['deleteColumn', table(1).replace(p('b0'), hidden), false],
    ['deleteColumn', table(1).replace(p('b0'), hidden), true],
    ['deleteColumn', merged, false],
  ] as const;
  for (const [type, body, track] of cases) {
    const { editor } = mount(body);
    caretIn(editor, 'a0');
    const surface = editor.surface!;
    if (track) surface.setEditingMode('suggest');
    const original = surface.session.part();
    expect(editor.can({ type }).ok).toBe(false);
    expect(editor.exec({ type }).ok).toBe(false);
    expect(surface.session.part()).toBe(original);
  }
});

test('Deleting the two right columns checks the cell that survives both operations', () => {
  const hidden = `<extra:group xmlns:extra="urn:example">${p('Hidden')}</extra:group>`;
  const body = table(1)
    .replace('</w:tblGrid>', '<w:gridCol w:w="3000"/></w:tblGrid>')
    .replace('</w:tr>', `<w:tc>${p('c0')}</w:tc></w:tr>`)
    .replace(p('a0'), hidden);
  for (const track of [false, true]) {
    const { editor } = mount(body);
    const surface = editor.surface!;
    if (track) surface.setEditingMode('suggest');
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 0, column: 2 });
    const original = surface.session.part();
    expect(editor.can({ type: 'deleteColumn' }).ok).toBe(false);
    expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(false);
    expect(surface.session.part()).toBe(original);
  }
});

test('A column already removed or marked is not a caret destination', async () => {
  for (const action of ['delete', 'mark', 'withdraw']) {
    const pending = action !== 'delete';
    const inserted =
      action === 'withdraw' ? '<w:tcPr><w:cellIns w:id="8" w:author="Writer"/></w:tcPr>' : '';
    const mark = pending ? '<w:tcPr><w:cellDel w:id="7" w:author="Other"/></w:tcPr>' : '';
    const empty = '<w:sdt><w:sdtPr/><w:sdtContent/></w:sdt>';
    const cells = (i: number) =>
      `<w:tr><w:tc>${inserted}${p(`a${i}`)}</w:tc><w:tc>${mark}${i ? p('b1') : empty}</w:tc><w:tc>${p(`c${i}`)}</w:tc></w:tr>`;
    const body = table(1)
      .replace('</w:tblGrid>', '<w:gridCol w:w="3000"/></w:tblGrid>')
      .replace(row(0), cells(0) + cells(1));
    const { editor } = mount(body);
    const surface = editor.surface!;
    if (pending) {
      surface.setEditingMode('suggest');
      caretIn(editor, 'a1');
    } else {
      selectCellRectangle(surface, { row: 1, column: 1 }, { row: 1, column: 2 });
    }
    expect(editor.can({ type: 'deleteColumn' }).ok).toBe(true);
    expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(true);
    expect(caretText(editor)).toBe(pending ? 'c0' : 'a0');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: await editor.save(),
    });
    editors.push(reopened);
    expect(reopened.surface!.session.bodyText()).toContain(pending ? 'Xc0' : 'Xa0');
    if (action === 'withdraw') expect(reopened.surface!.session.bodyText()).not.toContain('a1');
  }
});

test('Suggested deletion checks rows that stay in the table until review', () => {
  const hidden = `<extra:group xmlns:extra="urn:example">${p('Hidden')}</extra:group>`;
  const { editor } = mount(table(3).replace(p('a0'), hidden));
  const surface = editor.surface!;
  surface.setEditingMode('suggest');
  selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
  const original = surface.session.part();
  for (const type of ['deleteRow', 'deleteTable'] as const) {
    const refusal = editor.can({ type });
    expect(refusal).toMatchObject({
      ok: false,
      reason: 'this table change would leave no visible place to type',
    });
    expect(editor.exec({ type })).toEqual(refusal);
    expect(surface.session.part()).toBe(original);
  }
  expect(editor.exec({ type: 'selectTableRegion', region: 'table' }).ok).toBe(true);
  surface.deleteBackward();
  expect(surface.session.part()).toBe(original);
  surface.setEditingMode('edit');
  selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('b2');
});

test('A marked row stays available during the next row deletion', async () => {
  const empty = '<w:sdt><w:sdtPr/><w:sdtContent/></w:sdt>';
  const inserted = '<w:trPr><w:ins w:id="7" w:author="Writer"/></w:trPr>';
  for (const own of [false, true]) {
    const body = table(3).replace(p('a2'), empty);
    const { editor } = mount(own ? body.replace('<w:tr>', `<w:tr>${inserted}`) : body);
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
    const before = surface.session.part();
    // Marking the first row leaves a0 for the second operation.
    // Withdrawing it leaves the empty control in the next available cell.
    expect(editor.can({ type: 'deleteRow' }).ok).toBe(!own);
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(!own);
    if (own) {
      expect(surface.session.part()).toBe(before);
      continue;
    }
    expect(caretText(editor)).toBe('b2');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(surface.session.bodyText()).toContain('Xb2');
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml.match(/<w:del\b/g)).toHaveLength(2);
  }
});

test('A withdrawal removes the first row before the next suggestion checks its caret', () => {
  const empty = '<w:sdt><w:sdtPr/><w:sdtContent/></w:sdt>';
  const inserted = '<w:trPr><w:ins w:id="7" w:author="Writer"/></w:trPr>';
  const body = table(3).replace(p('a0'), empty).replace('<w:tr>', `<w:tr>${inserted}`);
  for (const type of ['deleteRow', 'deleteTable'] as const) {
    const { editor } = mount(body);
    const surface = editor.surface!;
    surface.setEditingMode('suggest');
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
    expect(editor.can({ type }).ok).toBe(true);
    expect(editor.exec({ type }).ok).toBe(true);
    expect(surface.session.bodyText()).not.toContain('b0');
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(surface.session.bodyText()).toContain(type === 'deleteRow' ? 'Xb2' : 'Xafter');
  }
});

test('The source cell fallback needs a paragraph when the only other row has no cells', () => {
  const hidden = `<extra:group xmlns:extra="urn:example">${p('Hidden')}</extra:group>`;
  const body = table(3).replace(row(2), '<w:tr/>');
  for (const visible of [false, true]) {
    const { editor } = mount(visible ? body : body.replace(p('a1'), hidden));
    const surface = editor.surface!;
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
    const before = surface.session.part();
    expect(editor.can({ type: 'deleteRow' }).ok).toBe(visible);
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(visible);
    if (!visible) expect(surface.session.part()).toBe(before);
  }
});

test('Delete rows checks the caret for each step of a rectangle deletion', () => {
  const empty = '<w:sdt><w:sdtPr/><w:sdtContent/></w:sdt>';
  const last = `<w:customXml w:element="order">${row(3)}</w:customXml>`;
  // The anchor in column two uses that column. The remaining operations use
  // column one. An empty control there must prevent any partial deletion.
  for (const index of [1, 2, 3]) {
    const body = table(4)
      .replace(row(3), last)
      .replace(p(`a${index}`), empty);
    const { editor } = mount(body);
    const surface = editor.surface!;
    const original = surface.session.part();
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 2, column: 1 });
    const remove = { type: 'deleteRow' } as const;
    expect(editor.can(remove).ok).toBe(index === 1);
    expect(editor.exec(remove).ok).toBe(index === 1);
    if (index === 1) expect(caretText(editor)).toBe('b3');
    else expect(surface.session.part()).toBe(original);
  }
});

test('Delete rows refuses a rectangle that skips a short enclosed row', () => {
  const short =
    '<w:tr><w:trPr><w:gridAfter w:val="1"/></w:trPr>' + `<w:tc>${p('a1')}</w:tc></w:tr>`;
  const { editor } = mount(
    table(3).replace(row(1), `<w:customXml w:element="order">${short}</w:customXml>`)
  );
  const surface = editor.surface!;
  const original = surface.session.part();
  selectCellRectangle(surface, { row: 0, column: 1 }, { row: 2, column: 1 });
  expect(editor.can({ type: 'deleteRow' }).ok).toBe(false);
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(false);
  expect(surface.session.part()).toBe(original);
});

test('Delete rows refuses a merge that would move through the selection into custom XML', () => {
  const merged = (index: number) =>
    row(index).replace(
      '<w:tc>',
      `<w:tc><w:tcPr><w:vMerge w:val="${index === 0 ? 'restart' : 'continue'}"/></w:tcPr>`
    );
  const direct = [0, 1, 2].map(merged).join('');
  const enclosed = `<w:customXml w:element="order">${merged(3)}</w:customXml>`;
  const { editor } = mount(table(1).replace(row(0), direct + enclosed));
  const surface = editor.surface!;
  const original = surface.session.part();
  selectCellRectangle(surface, { row: 0, column: 1 }, { row: 2, column: 1 });
  expect(editor.can({ type: 'deleteRow' }).ok).toBe(false);
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(false);
  expect(surface.session.part()).toBe(original);
});

test('Delete rows at the end of the table puts the caret in the row above', () => {
  const { editor } = mount(table(3));
  caretIn(editor, 'b2');
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('b1');
});

test('undo of Delete rows restores the rows, and redo puts the caret in the next row again', () => {
  const { editor } = mount(table(4));
  caretIn(editor, 'a1');
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('a2');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(editor.findMatches('a1')).toHaveLength(1);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(caretText(editor)).toBe('a2');
});

test('Delete rows keeps the grid column when the rows have different spans', () => {
  const { editor } = mount(
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('wide')}</w:tc><w:tc>${p('B')}</w:tc></w:tr>` +
      `<w:tr><w:tc>${p('x')}</w:tc><w:tc>${p('y')}</w:tc><w:tc>${p('z')}</w:tc></w:tr>` +
      `</w:tbl>${p('after')}`
  );
  caretIn(editor, 'B');
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('z');
});

test('the browser caret is not left hidden when the editor loses focus', () => {
  const { editor, container } = mount(table(2));
  caretIn(editor, 'a0', 1);
  editor.focus();
  selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  expect(pages.style.getPropertyValue('caret-color')).toBe('transparent');
  const outside = document.createElement('input');
  document.body.append(outside);
  outside.focus();
  selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 0, column: 1 });
  expect(pages.style.getPropertyValue('caret-color')).toBe('');
  outside.remove();
});

test('Delete rows reaches the first paragraph of a nested table in the next row', () => {
  const nested =
    '<w:tbl><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid>' +
    `<w:tr><w:tc>${p('inner')}</w:tc></w:tr></w:tbl>${p('below inner')}`;
  const { editor } = mount(
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
      `<w:tr><w:tc>${p('top')}</w:tc></w:tr>` +
      `<w:tr><w:tc>${nested}</w:tc></w:tr>` +
      `</w:tbl>${p('after')}`
  );
  caretIn(editor, 'top');
  expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(caretText(editor)).toBe('inner');
});
