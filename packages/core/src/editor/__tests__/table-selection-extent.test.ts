// `snapshot().table` reports how many rows and grid columns the selection covers, so chrome
// can label "Delete rows" and "Delete columns" for the count the commands remove (#2322).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const GRID =
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const row = (cells: string[]) =>
  `<w:tr>${cells.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`;
// Three by three; A3 is merged down over rows 2 and 3.
const TABLE =
  `<w:tbl>${GRID}${row(['A1', 'B1', 'C1'])}` +
  `<w:tr><w:tc>${p('A2')}</w:tc><w:tc>${p('B2')}</w:tc><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${p('C2')}</w:tc></w:tr>` +
  `<w:tr><w:tc>${p('A3')}</w:tc><w:tc>${p('B3')}</w:tc><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc></w:tr>` +
  '</w:tbl><w:p/>';

const mounted: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of mounted.splice(0)) editor.destroy();
  document.body.innerHTML = '';
});

function mount(): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(TABLE) });
  if (!editor.surface) throw new Error('surface failed to mount');
  mounted.push(editor);
  return editor;
}

const extent = (editor: DocxEditorInstance) => {
  const table = editor.snapshot().table;
  return table ? { rows: table.selectedRows, columns: table.selectedColumns } : null;
};

describe('table selection extent', () => {
  test('a caret covers one row and one column', () => {
    const editor = mount();
    const id = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 1 },
    });
    expect(extent(editor)).toEqual({ rows: 1, columns: 1 });
  });

  test('a cell rectangle reports its height and width, and deleteRow removes that many', () => {
    const editor = mount();
    selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(extent(editor)).toEqual({ rows: 2, columns: 2 });
    expect(editor.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(editor.snapshot().table?.rows ?? 0).toBe(1);
  });

  test('a rectangle that reaches a merged cell grows to the whole merge', () => {
    const editor = mount();
    selectCellRectangle(editor.surface!, { row: 1, column: 1 }, { row: 1, column: 2 });
    expect(extent(editor)).toEqual({ rows: 2, columns: 2 });
  });

  test('one row across columns is one row and several columns', () => {
    const editor = mount();
    selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 0, column: 2 });
    expect(extent(editor)).toEqual({ rows: 1, columns: 3 });
  });
});
