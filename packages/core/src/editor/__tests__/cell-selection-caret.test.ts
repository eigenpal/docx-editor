// Cell selection polish (issue #2637). Selected cells (`w:tc`, CT_Tc, ECMA-376 Part 1, 17.4.65)
// hide the painted caret, and Delete rows (`w:tr`, 17.4.78) puts the caret in the row that takes
// the deleted rows' place.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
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
