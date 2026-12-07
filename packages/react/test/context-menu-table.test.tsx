// The table rows of the context menu: the Select, Rows, Columns, and Cells submenus, the
// row overrides that apply inside them, and the commands the rows run.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, type render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { ContextMenu } from '../src/editor/contextmenu/index.ts';
import {
  TABLE_2X2,
  MERGED_TABLE,
  t,
  mount,
  mountDocument,
  panel,
  rightClick,
  rows,
  openSubmenus,
  openSubmenu,
  rowNamed,
} from './context-menu-support.tsx';

afterEach(() => {
  cleanup();
});

describe('table context rows (Task 10)', () => {
  // The packaged table rows, in menu order, inside and outside the submenus.
  const TABLE_ROW_IDS = (
    'insertRowAbove insertRowBelow moveRowUp moveRowDown headerRow deleteRow insertColumnLeft ' +
    'insertColumnRight moveColumnLeft moveColumnRight deleteColumn mergeCells splitCell ' +
    'deleteTable'
  )
    .split(' ')
    .map((id) => `table.${id}`);

  /** The labels of the top-level submenu parents, in order. */
  const submenuLabels = (view: ReturnType<typeof render>) =>
    [...(panel(view)?.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]') ?? [])].map(
      (row) => row.querySelector('.docx-menubar__item-label')?.textContent
    );

  test('table rows are absent outside a table', () => {
    const { view } = mount();
    rightClick(view);
    expect(rows(view).map((row) => row.dataset.slot)).not.toEqual(
      expect.arrayContaining([...TABLE_ROW_IDS])
    );
  });

  test('table rows appear in fixed order when the caret is in a table', () => {
    const { view, editor } = mountDocument(TABLE_2X2);
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    rightClick(view);
    // One step from the top level: the table rows stand in four submenus, then Delete table.
    expect(submenuLabels(view)).toEqual([
      'table.select',
      'table.rows',
      'table.columns',
      'table.cells',
    ]);
    const topLevel = rows(view).map((row) => row.dataset.slot);
    for (const id of TABLE_ROW_IDS.slice(0, -1)) expect(topLevel).not.toContain(id);
    expect(topLevel).toContain('table.deleteTable');
    openSubmenus(view);
    const slots = rows(view)
      .map((row) => row.dataset.slot)
      .filter((slot) => slot !== undefined);
    const tableStart = slots.indexOf('table.insertRowAbove');
    expect(tableStart).toBeGreaterThan(0);
    expect(slots.slice(tableStart, tableStart + TABLE_ROW_IDS.length)).toEqual([...TABLE_ROW_IDS]);
  });

  test('Rows and Columns submenus put delete apart from insert and move', () => {
    const { view, editor } = mountDocument(TABLE_2X2);
    caretInFirstCell(editor);
    rightClick(view);
    for (const [key, last] of [
      ['table.rows', 'table.deleteRow'],
      ['table.columns', 'table.deleteColumn'],
    ] as const) {
      const submenu = openSubmenu(view, key);
      const children = [...submenu.children];
      const separator = children.findLastIndex(
        (child) => child.getAttribute('role') === 'separator'
      );
      expect(separator).toBe(children.length - 2);
      expect(
        children.at(-1)!.querySelector<HTMLElement>('[role="menuitem"]')?.dataset.slot ??
          (children.at(-1) as HTMLElement).dataset.slot
      ).toBe(last);
    }
  });

  test('a hidden Delete row override hides it inside the Rows submenu, with its separator', () => {
    const { view, editor } = mountDocument(
      TABLE_2X2,
      <ContextMenu t={t}>
        <ContextMenu.DeleteTableRow hidden />
      </ContextMenu>
    );
    caretInFirstCell(editor);
    rightClick(view);
    const submenu = openSubmenu(view, 'table.rows');
    expect(submenu.querySelector('[data-slot="table.deleteRow"]')).toBeNull();
    // Only the separator before Repeat as header row stays.
    expect(submenu.querySelectorAll('[role="separator"]')).toHaveLength(1);
    expect(
      [...submenu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((r) => r.dataset.slot)
    ).toEqual([
      'table.insertRowAbove',
      'table.insertRowBelow',
      'table.moveRowUp',
      'table.moveRowDown',
    ]);
  });

  function openSelectSubmenu(view: ReturnType<typeof render>): HTMLElement {
    return openSubmenu(view, 'table.select');
  }

  for (const [slot, count] of [
    ['table.selectCell', 1],
    ['table.selectColumn', 2],
    ['table.selectRow', 2],
    ['table.selectTable', 4],
  ] as const) {
    test(`Select submenu: ${slot} selects ${count} cell(s)`, () => {
      const { view, editor } = mountDocument(TABLE_2X2);
      act(() => {
        const paragraphId = editor().surface!.session.paragraphIds()[0]!;
        editor().surface!.setSelection({
          anchor: { paragraphId, offset: 1 },
          head: { paragraphId, offset: 1 },
        });
      });
      rightClick(view);
      const submenu = openSelectSubmenu(view);
      expect(
        [...submenu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((r) => r.dataset.slot)
      ).toEqual(['table.selectCell', 'table.selectColumn', 'table.selectRow', 'table.selectTable']);
      const row = submenu.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
      expect(row.getAttribute('aria-disabled')).not.toBe('true');
      act(() => row.click());
      expect(editor().surface!.state().cellSelection?.cellIds).toHaveLength(count);
    });
  }

  function caretInFirstCell(editor: () => DocxEditorInstance) {
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
  }

  test('a hidden Select table override hides that row inside the submenu', () => {
    const { view, editor } = mountDocument(
      TABLE_2X2,
      <ContextMenu t={t}>
        <ContextMenu.SelectTable hidden />
      </ContextMenu>
    );
    caretInFirstCell(editor);
    rightClick(view);
    expect(rows(view).filter((row) => row.dataset.slot === 'table.selectTable')).toHaveLength(0);
    const submenu = openSelectSubmenu(view);
    expect(
      [...submenu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((r) => r.dataset.slot)
    ).toEqual(['table.selectCell', 'table.selectColumn', 'table.selectRow']);
  });

  test('hiding all four Select rows hides the submenu', () => {
    const { view, editor } = mountDocument(
      TABLE_2X2,
      <ContextMenu t={t}>
        <ContextMenu.SelectCell hidden />
        <ContextMenu.SelectColumn hidden />
        <ContextMenu.SelectRow hidden />
        <ContextMenu.SelectTable hidden />
      </ContextMenu>
    );
    caretInFirstCell(editor);
    rightClick(view);
    expect(submenuLabels(view)).toEqual(['table.rows', 'table.columns', 'table.cells']);
  });

  test('destructive table rows carry the destructive treatment before cell alignment', () => {
    const { view, editor } = mountDocument(TABLE_2X2);
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    rightClick(view);
    openSubmenus(view);
    const destructive = rows(view).filter((row) =>
      row.className.includes('docx-table-chrome__destructive-row')
    );
    expect(destructive.map((row) => row.dataset.slot)).toEqual([
      'table.deleteRow',
      'table.deleteColumn',
      'table.deleteTable',
    ]);
    expect(
      view.container.querySelectorAll('.docx-contextmenu__table-align-button[role="menuitemradio"]')
        .length
    ).toBe(3);
  });

  test('cell vertical alignment appears as a compact three-button group and executes', () => {
    const { view, editor } = mountDocument(TABLE_2X2);
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    rightClick(view);
    // The alignment picker stands in the Cells submenu.
    expect(view.container.querySelector('.docx-contextmenu__table-align-button')).toBeNull();
    openSubmenu(view, 'table.cells');
    const buttons = view.container.querySelectorAll<HTMLButtonElement>(
      '.docx-contextmenu__table-align-button'
    );
    expect(buttons.length).toBe(3);
    expect([...buttons].map((button) => button.getAttribute('aria-label'))).toEqual([
      'tableAdvanced.top',
      'tableAdvanced.middle',
      'tableAdvanced.bottom',
    ]);
    act(() => {
      fireEvent.click(buttons[1]!);
    });
    expect(panel(view)).toBeNull();
  });

  test('insert row below executes through the engine and closes the panel', () => {
    const { view, editor } = mountDocument(TABLE_2X2);
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    const before = editor().surface!.session.paragraphIds().length;
    rightClick(view);
    const insertBelow = rowNamed(view, 'table.insertRowBelow');
    act(() => {
      fireEvent.click(insertBelow);
    });
    expect(editor().surface!.session.paragraphIds().length).toBeGreaterThan(before);
    expect(panel(view)).toBeNull();
  });

  test('a span past the column grid disables column insertion with the engine reason', () => {
    const { view, editor } = mountDocument(MERGED_TABLE);
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    rightClick(view);
    const row = rowNamed(view, 'table.insertColumnRight');
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.getAttribute('title')).toBe(
      "This table has a cell that doesn't fit its column grid"
    );
  });

  test('a Fragment-wrapped table row override still replaces its row in place', () => {
    const { view, editor } = mountDocument(
      TABLE_2X2,
      <ContextMenu t={t}>
        <>
          <ContextMenu.InsertRowAbove hidden />
        </>
      </ContextMenu>
    );
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    rightClick(view);
    expect(rows(view).map((row) => row.dataset.slot)).not.toContain('table.insertRowAbove');
  });

  test('mousedown on a table row is prevented so selection stays intact', () => {
    const { view, editor } = mountDocument(TABLE_2X2);
    act(() => {
      const paragraphId = editor().surface!.session.paragraphIds()[0]!;
      editor().surface!.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 2 },
      });
    });
    const before = editor().query({ type: 'selectedText' });
    rightClick(view);
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    const insertAbove = rowNamed(view, 'table.insertRowAbove');
    act(() => {
      insertAbove.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(editor().query({ type: 'selectedText' })).toBe(before);
  });
});
