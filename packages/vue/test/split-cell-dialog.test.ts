// The Vue twin of `packages/react/test/split-cell-dialog.test.tsx`: the table context menu
// carries Merge cells and Split cells, the Split cells dialog checks each count with the
// engine, Split applies it, and Escape dismisses the dialog.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, h, type VNode } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { ContextMenuSelectTable, DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';
import { docx, flush } from './helpers/fixtures.ts';
import { en } from '@docx-editor.dev/i18n';
import { reviewModule } from '../../pro/src/index';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

const TABLE = docx(
  '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    `<w:tr><w:tc>${p('A1')}</w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl><w:p/>`
);

// A1 is merged over three rows, so it splits only into one or three rows.
const THREE_ROW_MERGE = docx(
  '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    `<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${p('A1')}</w:tc><w:tc>${p('B1')}</w:tc></w:tr>` +
    `<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc>${p('B2')}</w:tc></w:tr>` +
    `<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc>${p('B3')}</w:tc></w:tr></w:tbl><w:p/>`
);

function mount(source: Uint8Array, review = false, menuChildren?: () => VNode[]) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: source,
          ...(review ? { modules: [reviewModule()], author: 'Reviewer' } : {}),
          onReady: (editor: Editor) => {
            ready.push(editor as DocxEditorInstance);
          },
        },
        {
          default: () =>
            h(DocxEditorViewport, null, {
              default: () => [
                h(DocxEditorContent),
                h(
                  DocxEditorContextMenu,
                  { t: (key: string) => key },
                  menuChildren ? { default: menuChildren } : undefined
                ),
              ],
            }),
        }
      ),
  });
  app.mount(container);
  return {
    container,
    editor: () => ready.at(-1)!,
    unmount: () => {
      app.unmount();
      container.remove();
    },
  };
}

async function caretInFirstCell(editor: DocxEditorInstance): Promise<void> {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 1 },
    head: { paragraphId, offset: 1 },
  });
  await flush();
}

async function openMenu(container: HTMLElement): Promise<void> {
  container.querySelector('.docx-editor__scroll-container')!.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 140,
      button: 2,
    })
  );
  await flush();
}

const dialog = () => document.querySelector<HTMLElement>('[data-docx-dialog="splitCell"]');
const field = (name: 'columns' | 'rows') =>
  dialog()!.querySelector<HTMLInputElement>(`[data-docx-field="${name}"] input`)!;
const apply = () => dialog()!.querySelector<HTMLButtonElement>('[data-docx-part="apply"]')!;
const message = () => dialog()!.querySelector('[data-docx-part="error"]')!.textContent;

async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await flush();
}

/** Open every closed submenu of the context menu, so the rows inside them are in the DOM. */
async function openSubmenus(container: HTMLElement): Promise<void> {
  for (const parent of container.querySelectorAll<HTMLElement>(
    '.docx-contextmenu [aria-haspopup="menu"][aria-expanded="false"]'
  )) {
    parent.click();
    await flush();
  }
}

/** The submenu whose parent row reads `labelKey` (the test translator returns keys), opened. */
async function openSubmenu(container: HTMLElement, labelKey: string): Promise<HTMLElement> {
  const parent = [
    ...container.querySelectorAll<HTMLElement>('.docx-contextmenu [aria-haspopup="menu"]'),
  ].find((row) => row.textContent?.includes(labelKey))!;
  parent.click();
  await flush();
  return document.getElementById(parent.getAttribute('aria-controls')!)!;
}

async function openDialog(container: HTMLElement): Promise<void> {
  await openMenu(container);
  await openSubmenus(container);
  const row = container.querySelector<HTMLElement>(
    '.docx-contextmenu [data-slot="table.splitCell"]'
  );
  expect(row).not.toBeNull();
  expect(row!.getAttribute('aria-disabled')).not.toBe('true');
  row!.click();
  await flush();
  expect(dialog()).not.toBeNull();
}

/** How many cells the table's first row holds. */
function firstRowCells(editor: DocxEditorInstance): number {
  const find = (node: OoxmlNode, kind: string): OoxmlNode | null => {
    if (node.kind === 'textValue') return null;
    if (node.kind === kind) return node;
    for (const child of node.children) {
      const found = find(child, kind);
      if (found) return found;
    }
    return null;
  };
  const row = find(editor.surface!.session.part().root, 'tableRow');
  if (!row || row.kind === 'textValue') return 0;
  return row.children.filter((child) => child.kind === 'tableCell').length;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('table cell structure (Vue)', () => {
  test('the table context rows carry Merge cells and Split cells after the column inserts and moves', async () => {
    const mounted = mount(TABLE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openMenu(mounted.container);
      // The table rows stand one step from the top level, in four submenus.
      const parents = [
        ...mounted.container.querySelectorAll<HTMLElement>(
          '.docx-contextmenu [aria-haspopup="menu"]'
        ),
      ].map((row) => row.querySelector('.docx-menubar__item-label')?.textContent);
      expect(parents).toEqual(['table.select', 'table.rows', 'table.columns', 'table.cells']);
      const slotsOf = (panel: HTMLElement) =>
        [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
          (row) => row.dataset.slot
        );
      expect(slotsOf(await openSubmenu(mounted.container, 'table.rows'))).toEqual([
        'table.insertRowAbove',
        'table.insertRowBelow',
        'table.moveRowUp',
        'table.moveRowDown',
        'table.deleteRow',
      ]);
      expect(slotsOf(await openSubmenu(mounted.container, 'table.columns'))).toEqual([
        'table.insertColumnLeft',
        'table.insertColumnRight',
        'table.moveColumnLeft',
        'table.moveColumnRight',
        'table.deleteColumn',
      ]);
      const cells = await openSubmenu(mounted.container, 'table.cells');
      expect(slotsOf(cells)).toEqual(['table.mergeCells', 'table.splitCell']);
      expect(cells.querySelectorAll('.docx-contextmenu__table-align-button')).toHaveLength(3);
      // A caret is not a cell selection, so Merge cells says what it needs.
      const merge = mounted.container.querySelector<HTMLElement>('[data-slot="table.mergeCells"]')!;
      expect(merge.getAttribute('aria-disabled')).toBe('true');
      expect(merge.getAttribute('title')).toBe('Select two or more cells to merge them');
    } finally {
      mounted.unmount();
    }
  });

  test('the Select submenu leads the table rows; Select table selects every cell', async () => {
    const mounted = mount(TABLE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openMenu(mounted.container);
      const panel = await openSubmenu(mounted.container, 'table.select');
      const items = [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
        (row) => row.dataset.slot
      );
      expect(items).toEqual([
        'table.selectCell',
        'table.selectColumn',
        'table.selectRow',
        'table.selectTable',
      ]);
      mounted.container.querySelector<HTMLElement>('[data-slot="table.selectTable"]')!.click();
      await flush();
      const cells = mounted.editor().getTableCellSelection();
      expect(cells?.columns).toEqual({ from: 0, to: 1 });
    } finally {
      mounted.unmount();
    }
  });

  test('the focus moving to the next submenu closes the one it leaves', async () => {
    const mounted = mount(TABLE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openMenu(mounted.container);
      const parent = (key: string) =>
        [
          ...mounted.container.querySelectorAll<HTMLElement>(
            '.docx-contextmenu [aria-haspopup="menu"]'
          ),
        ].find((row) => row.textContent?.includes(key))!;
      parent('table.rows').focus();
      await flush();
      expect(parent('table.rows').getAttribute('aria-expanded')).toBe('true');
      parent('table.columns').focus();
      await flush();
      expect(parent('table.rows').getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelectorAll('.docx-menubar__submenu-panel')).toHaveLength(1);
    } finally {
      mounted.unmount();
    }
  });

  test('a hidden Select table override hides that row inside the submenu', async () => {
    const mounted = mount(TABLE, false, () => [h(ContextMenuSelectTable, { hidden: true })]);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openMenu(mounted.container);
      const rows = [
        ...mounted.container.querySelectorAll<HTMLElement>('.docx-contextmenu [role="menuitem"]'),
      ];
      expect(rows.filter((row) => row.dataset.slot === 'table.selectTable')).toHaveLength(0);
      const panel = await openSubmenu(mounted.container, 'table.select');
      expect(
        [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((row) => row.dataset.slot)
      ).toEqual(['table.selectCell', 'table.selectColumn', 'table.selectRow']);
    } finally {
      mounted.unmount();
    }
  });

  test('suggesting enables Delete table, and explains a row it refuses in the reader language', async () => {
    const mounted = mount(TABLE, true);
    try {
      await flush();
      mounted.editor().setEditingMode('suggesting');
      await caretInFirstCell(mounted.editor());
      await openMenu(mounted.container);
      const row = (slot: string) =>
        mounted.container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;
      await openSubmenu(mounted.container, 'table.cells');
      expect(row('table.splitCell').getAttribute('aria-disabled')).toBe('true');
      expect(row('table.splitCell').getAttribute('title')).toBe(
        en.disabledReason.cellStructureSuggesting
      );
      expect(row('table.deleteTable').getAttribute('aria-disabled')).toBeNull();
      row('table.deleteTable').click();
      await flush();
      const items = mounted.editor().getReviewItems();
      expect(items.map(({ item }) => item.kind)).toEqual(['revision']);
      expect(mounted.editor().surface!.session.paragraphIds()).toHaveLength(3);
    } finally {
      mounted.unmount();
    }
  });

  test('Split cells opens from the context menu and splits into the typed columns', async () => {
    const mounted = mount(TABLE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openDialog(mounted.container);
      expect(field('columns').value).toBe('2');
      expect(field('rows').value).toBe('1');
      await type(field('columns'), '3');
      expect(apply().disabled).toBe(false);
      apply().click();
      await flush();
      expect(dialog()).toBeNull();
      expect(firstRowCells(mounted.editor())).toBe(4);
    } finally {
      mounted.unmount();
    }
  });

  test('the dialog shows the engine reason and disables Split for a refused count', async () => {
    const mounted = mount(THREE_ROW_MERGE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openDialog(mounted.container);
      await type(field('columns'), '1');
      await type(field('rows'), '2');
      expect(apply().disabled).toBe(true);
      expect(message()).toBe(
        'A merged cell splits only into a number of rows that divides evenly into its rows'
      );
      await type(field('rows'), '3');
      expect(apply().disabled).toBe(false);
      expect(message()).toBe('');
      await type(field('columns'), '0');
      expect(apply().disabled).toBe(true);
      expect(message()).toBe('Enter a whole number from 1 to 8');
      expect(field('columns').getAttribute('aria-invalid')).toBe('true');
      expect(field('rows').getAttribute('aria-invalid')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test('Escape closes the dialog without splitting', async () => {
    const mounted = mount(TABLE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      await openDialog(mounted.container);
      dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flush();
      expect(dialog()).toBeNull();
      expect(firstRowCells(mounted.editor())).toBe(2);
    } finally {
      mounted.unmount();
    }
  });
});

describe('table delete labels (Vue)', () => {
  const GRID_2X2 = docx(
    '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
      `<w:tr><w:tc>${p('A1')}</w:tc><w:tc>${p('B1')}</w:tc></w:tr>` +
      `<w:tr><w:tc>${p('A2')}</w:tc><w:tc>${p('B2')}</w:tc></w:tr></w:tbl><w:p/>`
  );

  async function labels(container: HTMLElement): Promise<{ row: string; column: string }> {
    await openMenu(container);
    await openSubmenus(container);
    const text = (slot: string) =>
      container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!.textContent!;
    return { row: text('table.deleteRow'), column: text('table.deleteColumn') };
  }

  test('a caret reads singular, and a selection of several rows and columns reads plural', async () => {
    const mounted = mount(GRID_2X2);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      expect(await labels(mounted.container)).toEqual({
        row: 'table.deleteRow',
        column: 'table.deleteColumn',
      });
      mounted.editor().exec({ type: 'selectTableRegion', region: 'table' });
      await flush();
      expect(await labels(mounted.container)).toEqual({
        row: 'table.deleteRows',
        column: 'table.deleteColumns',
      });
    } finally {
      mounted.unmount();
    }
  });

  test('each label counts its own axis', async () => {
    const mounted = mount(TABLE);
    try {
      await flush();
      await caretInFirstCell(mounted.editor());
      mounted.editor().exec({ type: 'selectTableRegion', region: 'table' });
      await flush();
      expect(await labels(mounted.container)).toEqual({
        row: 'table.deleteRow',
        column: 'table.deleteColumns',
      });
    } finally {
      mounted.unmount();
    }
  });
});
