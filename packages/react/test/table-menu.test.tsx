// The table menus: the menu that a row, column, or table grip opens. A grip press selects the
// row (`w:tr`, ECMA-376 Part 1, 17.4.78), the column (`w:gridCol`, 17.4.16), or the table
// (`w:tbl`, 17.4.37), and `DocxEditor.TableMenu` renders the packaged rows for it, with the same
// default-set and in-place override contract as the context menu.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, type render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { TableMenu, useTableMenu } from '../src/editor/contextmenu/index.ts';
import { TABLE_2X2, t, mountDocument } from './context-menu-support.tsx';

afterEach(() => {
  cleanup();
});

function caretInFirstCell(editor: () => DocxEditorInstance): void {
  act(() => {
    const paragraphId = editor().surface!.session.paragraphIds()[0]!;
    editor().surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 0 },
    });
  });
}

function pressGrip(view: ReturnType<typeof render>, selector: string): HTMLButtonElement {
  const grip = view.container.querySelector<HTMLButtonElement>(selector)!;
  act(() => {
    fireEvent.click(grip, { detail: 1 });
  });
  return grip;
}

const menu = () => document.querySelector<HTMLElement>('.docx-table-menu');
const slots = () =>
  [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].map(
    (row) => row.dataset.slot ?? row.textContent
  );

describe('DocxEditor.TableMenu', () => {
  test('a row grip opens the packaged row menu, not the engine menu', () => {
    const { view, editor } = mountDocument(TABLE_2X2, <TableMenu t={t} />);
    caretInFirstCell(editor);
    const grip = pressGrip(view, '.docx-table-row-handle');
    expect(view.container.querySelector('.docx-table-handle-menu')).toBeNull();
    expect(menu()?.dataset.kind).toBe('row');
    // Placed and shown: a reset of the placement must not hide the menu after it is placed.
    expect(menu()!.style.visibility).toBe('visible');
    expect(menu()?.getAttribute('aria-label')).toBe('table.rowOptions');
    expect(slots()).toEqual([
      'table.insertRowAbove',
      'table.insertRowBelow',
      'table.moveRowUp',
      'table.moveRowDown',
      'table.selectRow',
      'table.deleteRow',
    ]);
    expect(grip.getAttribute('aria-expanded')).toBe('true');
    // The grip selected the row, so the rows act on it.
    expect(editor().surface!.state().cellSelection?.rows).toEqual({ from: 0, to: 0 });
  });

  test('a second full press on the grip closes the menu; a press elsewhere closes it too', () => {
    const { view, editor } = mountDocument(TABLE_2X2, <TableMenu t={t} />);
    caretInFirstCell(editor);
    const grip = pressGrip(view, '.docx-table-row-handle');
    expect(menu()).not.toBeNull();
    // The press lands on the grip: the menu leaves it to the grip's click, which closes it.
    const at = grip.getBoundingClientRect();
    act(() => {
      fireEvent.pointerDown(grip, { clientX: at.left, clientY: at.top, button: 0 });
      fireEvent.pointerUp(grip, { clientX: at.left, clientY: at.top, button: 0 });
      fireEvent.click(grip, { detail: 1, clientX: at.left, clientY: at.top });
    });
    expect(menu()).toBeNull();
    expect(grip.getAttribute('aria-expanded')).toBe('false');
    pressGrip(view, '.docx-table-row-handle');
    expect(menu()).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(document.body, { clientX: at.right + 500, clientY: at.bottom + 500 });
    });
    expect(menu()).toBeNull();
    expect(grip.getAttribute('aria-expanded')).toBe('false');
  });

  test('a column grip opens the column rows; a table grip opens the table rows', () => {
    const { view, editor } = mountDocument(TABLE_2X2, <TableMenu t={t} />);
    caretInFirstCell(editor);
    pressGrip(view, '.docx-table-column-handle');
    expect(slots()).toEqual([
      'table.insertColumnLeft',
      'table.insertColumnRight',
      'table.moveColumnLeft',
      'table.moveColumnRight',
      'table.selectColumn',
      'table.deleteColumn',
    ]);
    act(() => {
      fireEvent.keyDown(menu()!, { key: 'Escape' });
    });
    expect(menu()).toBeNull();
    pressGrip(view, '.docx-table-select-handle');
    expect(slots()).toEqual(['table.selectTable', 'table.deleteTable']);
  });

  test('a host hides a row, adds its own, and changes an icon in place', () => {
    const chosen: string[] = [];
    const { view, editor } = mountDocument(
      TABLE_2X2,
      <TableMenu t={t}>
        <TableMenu.DeleteTableRow hidden />
        <TableMenu.InsertRowAbove icon={<span data-testid="custom-icon" />} />
        <TableMenu.Item label="Comment on row" onSelect={() => chosen.push('comment')} />
      </TableMenu>
    );
    caretInFirstCell(editor);
    pressGrip(view, '.docx-table-row-handle');
    expect(slots()).toEqual([
      'table.insertRowAbove',
      'table.insertRowBelow',
      'table.moveRowUp',
      'table.moveRowDown',
      'table.selectRow',
      'Comment on row',
    ]);
    expect(menu()!.querySelector('[data-testid="custom-icon"]')).not.toBeNull();
    const item = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1)!;
    act(() => {
      fireEvent.click(item);
    });
    expect(chosen).toEqual(['comment']);
    expect(menu()).toBeNull();
    // A row override for the row menu stays out of the column menu.
    pressGrip(view, '.docx-table-column-handle');
    expect(slots()).not.toContain('table.insertRowAbove');
  });

  test('preset={false} renders the rows in written order', () => {
    const { view, editor } = mountDocument(
      TABLE_2X2,
      <TableMenu t={t} kinds={['row']} preset={false}>
        <TableMenu.DeleteTableRow />
        <TableMenu.Separator />
        <TableMenu.InsertRowBelow />
      </TableMenu>
    );
    caretInFirstCell(editor);
    pressGrip(view, '.docx-table-row-handle');
    expect(slots()).toEqual(['table.deleteRow', 'table.insertRowBelow']);
  });

  test('a packaged row runs its command on the selected row, as one undo step', () => {
    const { view, editor } = mountDocument(TABLE_2X2, <TableMenu t={t} />);
    caretInFirstCell(editor);
    pressGrip(view, '.docx-table-row-handle');
    const before = editor().surface!.session.paragraphIds().length;
    const insert = menu()!.querySelector<HTMLElement>('[data-slot="table.insertRowBelow"]')!;
    act(() => {
      fireEvent.click(insert);
    });
    expect(editor().surface!.session.paragraphIds().length).toBe(before + 2);
    expect(menu()).toBeNull();
    act(() => {
      editor().surface!.undo();
    });
    expect(editor().surface!.session.paragraphIds().length).toBe(before);
  });

  test('useTableMenu hands a fully custom menu the session', () => {
    function Custom() {
      const { session, close } = useTableMenu({ kinds: ['column'] });
      if (!session) return null;
      return (
        <div role="menu" data-testid="custom-menu" data-kind={session.kind}>
          <button type="button" onClick={() => close()}>
            Done
          </button>
        </div>
      );
    }
    const { view, editor } = mountDocument(TABLE_2X2, <Custom />);
    caretInFirstCell(editor);
    const grip = pressGrip(view, '.docx-table-column-handle');
    const custom = view.getByTestId('custom-menu');
    expect(custom.dataset.kind).toBe('column');
    act(() => {
      fireEvent.click(custom.querySelector('button')!);
    });
    expect(view.queryByTestId('custom-menu')).toBeNull();
    expect(grip.getAttribute('aria-expanded')).toBe('false');
    // Rows have no host renderer here: the engine paints its own menu.
    pressGrip(view, '.docx-table-row-handle');
    expect(view.container.querySelector('.docx-table-handle-menu')).not.toBeNull();
  });
});
