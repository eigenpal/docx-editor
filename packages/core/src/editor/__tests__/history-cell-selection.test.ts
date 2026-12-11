// Undo and redo select the same cells (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65) that the step
// was made from. Undo of a clear, a Delete cells, a paste, or typing over cells selects the
// cells again; redo puts back the caret the edit left. A format applied to cells keeps them
// selected through undo and redo. Before, the step kept only the text range of the cells, so
// undo of a change to one selected cell selected the text in it instead of the cell.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { cellSelectionBetween } from '../../layout/semantic-cell-selection.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { documentBytes } from './shape-selection-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const GRID = `<w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(4)}</w:tblGrid>`;
const cell = (content: string) => `<w:tc>${content}</w:tc>`;
const row = (r: number) =>
  `<w:tr>${[1, 2, 3, 4].map((c) => cell(p(`L${r}${c}`) + p(`V${r}${c}`))).join('')}</w:tr>`;
const TABLE = `<w:tbl>${GRID}${row(1)}${row(2)}${row(3)}</w:tbl>`;
const NESTED_FIRST =
  `<w:tbl>${GRID}<w:tr>${cell(`<w:tbl>${GRID}<w:tr>${cell(p('Inner'))}</w:tr></w:tbl>${p('A1')}`)}` +
  `${cell(p('B1'))}${cell(p('C1'))}${cell(p('D1'))}</w:tr>` +
  `<w:tr>${cell(p('A2'))}${cell(p('B2'))}${cell(p('C2'))}${cell(p('D2'))}</w:tr></w:tbl>`;

function mount(body = p('Before') + TABLE + p('After'), header?: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const bytes = header === undefined ? docx(body) : documentBytes(body, header);
  const editor = createDocxEditor({ container, document: bytes });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  /** The selected cells as `rows:columns`, or null for a text selection. */
  const cells = () => {
    const selected = surface.state().cellSelection;
    if (!selected) return null;
    const { rows, columns, cellIds } = selected;
    return `${rows.from}-${rows.to}:${columns.from}-${columns.to} (${cellIds.length})`;
  };
  const text = (paragraphId: string) => paragraphTextFromLayout(surface.layout(), paragraphId);
  return { editor, surface, cells, text };
}

/** Select one cell of the first header table, by row and grid column. */
function selectHeaderCell(surface: PaginatedSurface, row: number, column: number): void {
  const table = surface
    .layout()
    .pages[0]!.header!.fragments.find((block) => block.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('no header table');
  const cell = table.rows[row]!.cells.find((candidate) => candidate.gridColumn === column)!;
  const address = {
    tableId: table.tableId,
    rowId: table.rows[row]!.id,
    cellId: cell.id,
    rowIndex: row,
    gridColumn: column,
    gridSpan: cell.gridSpan,
  };
  surface.setCellSelection(cellSelectionBetween(surface.layout(), address, address));
}

const step = (editor: DocxEditorInstance, type: 'undo' | 'redo') =>
  expect(editor.exec({ type }).ok).toBe(true);

describe('undo and redo of an edit made from selected cells', () => {
  test('undo of a clear selects the cleared block again; redo puts back the caret', () => {
    const { editor, surface, cells } = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.deleteForward();
    expect(cells()).toBeNull();
    step(editor, 'undo');
    expect(cells()).toBe('0-1:0-1 (4)');
    step(editor, 'redo');
    expect(cells()).toBeNull();
    step(editor, 'undo');
    expect(cells()).toBe('0-1:0-1 (4)');
  });

  test('undo of a clear of one selected cell selects that cell, not the text in it', () => {
    const { editor, surface, cells } = mount();
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 0, column: 1 });
    surface.deleteForward();
    step(editor, 'undo');
    expect(cells()).toBe('0-0:1-1 (1)');
  });

  test('a format applied to one cell keeps the cell selected through undo and redo', () => {
    const { editor, surface, cells } = mount();
    selectCellRectangle(surface, { row: 1, column: 2 }, { row: 1, column: 2 });
    expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    expect(cells()).toBe('1-1:2-2 (1)');
    step(editor, 'undo');
    expect(cells()).toBe('1-1:2-2 (1)');
    step(editor, 'redo');
    expect(cells()).toBe('1-1:2-2 (1)');
  });

  test('undo of Delete cells, a paste, and typing over cells selects the cells again', () => {
    const { editor, surface, cells } = mount();
    for (const edit of [
      () => expect(editor.exec({ type: 'deleteCells', shift: 'left' }).ok).toBe(true),
      () => expect(editor.exec({ type: 'deleteCells', shift: 'up' }).ok).toBe(true),
      () => surface.insertPlainText('X'),
      () => surface.type('Y'),
    ]) {
      selectCellRectangle(surface, { row: 1, column: 2 }, { row: 2, column: 3 });
      edit();
      expect(cells()).toBeNull();
      step(editor, 'undo');
      expect(cells()).toBe('1-2:2-3 (4)');
    }
  });

  test('a block whose first cell starts with a nested table comes back as the block', () => {
    const { editor, surface, cells } = mount(p('Before') + NESTED_FIRST + p('After'));
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(cells()).toBe('0-1:0-1 (4)');
    surface.deleteForward();
    step(editor, 'undo');
    expect(cells()).toBe('0-1:0-1 (4)');
  });

  test('a text selection inside a cell stays a text selection', () => {
    const { editor, surface, cells, text } = mount();
    const id = surface.session.paragraphIds().find((candidate) => text(candidate) === 'V22')!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 3 },
    });
    surface.deleteForward();
    step(editor, 'undo');
    expect(cells()).toBeNull();
    expect(surface.state().selection).toEqual({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 3 },
    });
  });

  test('a header cell comes back selected in the header, and not from the body', () => {
    const HEADER_TABLE = `<w:tbl>${GRID}${row(1)}</w:tbl>${p('Header after')}`;
    const { editor, surface, cells, text } = mount(p('Body text'), HEADER_TABLE);
    expect(surface.enterHeaderFooter({ rId: 'rIdH' })).toBe(true);
    selectHeaderCell(surface, 0, 1);
    surface.deleteForward();
    step(editor, 'undo');
    expect(cells()).toBe('0-0:1-1 (1)');

    surface.deleteForward();
    surface.exitHeaderFooter();
    const body = surface.session.paragraphIds().find((id) => text(id) === 'Body text')!;
    surface.setSelection({
      anchor: { paragraphId: body, offset: 2 },
      head: { paragraphId: body, offset: 2 },
    });
    step(editor, 'undo');
    expect(cells()).toBeNull();
    expect(surface.state().selection.head.paragraphId).toBe(body);
  });
});
