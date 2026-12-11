// The table menus, the twin of the React adapter's test: a grip press selects the row
// (`w:tr`, ECMA-376 Part 1, 17.4.78), the column (`w:gridCol`, 17.4.16), or the table (`w:tbl`,
// 17.4.37), and `DocxEditor.TableMenu` renders the packaged rows for it, with the same
// default-set and in-place override contract as the context menu.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h, ref, type VNode } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { TableMenu, useTableMenu } from '../src/editor/contextmenu/index.ts';
import { docx, flush } from './helpers/fixtures.ts';

const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const TABLE_2X2 = docx(
  '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    `<w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl>`
);

const t = (key: string): string => key;

afterEach(() => {
  document.body.innerHTML = '';
});

async function mount(menu: () => VNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: TABLE_2X2,
          onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
        },
        {
          default: () =>
            h(DocxEditorViewport, null, { default: () => [h(DocxEditorContent), menu()] }),
        }
      ),
  }).mount(container);
  await flush();
  const editor = () => ready.at(-1)!;
  const paragraphId = editor().surface!.session.paragraphIds()[0]!;
  editor().surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 0 },
  });
  await flush();
  return { container, editor };
}

async function pressGrip(container: HTMLElement, selector: string): Promise<HTMLButtonElement> {
  const grip = container.querySelector<HTMLButtonElement>(selector)!;
  grip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  await flush();
  return grip;
}

const menu = () => document.querySelector<HTMLElement>('.docx-table-menu');
const slots = () =>
  [...(menu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].map(
    (row) => row.dataset.slot ?? row.textContent
  );

test('a row grip opens the packaged row menu, not the engine menu', async () => {
  const { container, editor } = await mount(() => h(TableMenu, { t }));
  const grip = await pressGrip(container, '.docx-table-row-handle');
  expect(container.querySelector('.docx-table-handle-menu')).toBeNull();
  expect(menu()?.dataset.kind).toBe('row');
  expect(slots()).toEqual([
    'table.insertRowAbove',
    'table.insertRowBelow',
    'table.moveRowUp',
    'table.moveRowDown',
    'table.selectRow',
    'table.deleteRow',
  ]);
  expect(grip.getAttribute('aria-expanded')).toBe('true');
  expect(editor().surface!.state().cellSelection?.rows).toEqual({ from: 0, to: 0 });
});

test('a second full press on the grip closes the menu; a press elsewhere closes it too', async () => {
  const { container } = await mount(() => h(TableMenu, { t }));
  const grip = await pressGrip(container, '.docx-table-row-handle');
  expect(menu()).not.toBeNull();
  // The press lands on the grip: the menu leaves it to the grip's click, which closes it.
  const at = grip.getBoundingClientRect();
  const point = { clientX: at.left, clientY: at.top, bubbles: true, cancelable: true };
  grip.dispatchEvent(new PointerEvent('pointerdown', { ...point, button: 0 }));
  grip.dispatchEvent(new PointerEvent('pointerup', { ...point, button: 0 }));
  grip.dispatchEvent(new MouseEvent('click', { ...point, detail: 1 }));
  await flush();
  expect(menu()).toBeNull();
  expect(grip.getAttribute('aria-expanded')).toBe('false');
  await pressGrip(container, '.docx-table-row-handle');
  expect(menu()).not.toBeNull();
  document.body.dispatchEvent(
    new PointerEvent('pointerdown', {
      clientX: at.right + 500,
      clientY: at.bottom + 500,
      bubbles: true,
    })
  );
  await flush();
  expect(menu()).toBeNull();
});

test('a change of kinds registers the menu again', async () => {
  const kinds = ref<('row' | 'column' | 'table')[]>(['column']);
  const { container } = await mount(() => h(TableMenu, { t, kinds: kinds.value }));
  await pressGrip(container, '.docx-table-row-handle');
  expect(menu()).toBeNull();
  expect(container.querySelector('.docx-table-handle-menu')).not.toBeNull();
  // A second press closes the engine's own menu.
  await pressGrip(container, '.docx-table-row-handle');
  expect(container.querySelector('.docx-table-handle-menu')).toBeNull();
  kinds.value = ['row'];
  await flush();
  await pressGrip(container, '.docx-table-row-handle');
  expect(menu()?.dataset.kind).toBe('row');
});

test('a column grip opens the column rows; a table grip opens the table rows', async () => {
  const { container } = await mount(() => h(TableMenu, { t }));
  await pressGrip(container, '.docx-table-column-handle');
  expect(slots()).toEqual([
    'table.insertColumnLeft',
    'table.insertColumnRight',
    'table.moveColumnLeft',
    'table.moveColumnRight',
    'table.selectColumn',
    'table.deleteColumn',
  ]);
  menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();
  expect(menu()).toBeNull();
  await pressGrip(container, '.docx-table-select-handle');
  expect(slots()).toEqual(['table.selectTable', 'table.deleteTable']);
});

test('a host hides a row, adds its own, and changes an icon in place', async () => {
  const chosen: string[] = [];
  const { container } = await mount(() =>
    h(TableMenu, { t }, () => [
      h(TableMenu.DeleteTableRow, { hidden: true }),
      h(TableMenu.InsertRowAbove, { icon: h('span', { 'data-testid': 'custom-icon' }) }),
      h(TableMenu.Item, { label: 'Comment on row', onSelect: () => chosen.push('comment') }),
    ])
  );
  await pressGrip(container, '.docx-table-row-handle');
  expect(slots()).toEqual([
    'table.insertRowAbove',
    'table.insertRowBelow',
    'table.moveRowUp',
    'table.moveRowDown',
    'table.selectRow',
    'Comment on row',
  ]);
  expect(menu()!.querySelector('[data-testid="custom-icon"]')).not.toBeNull();
  [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(-1)!.click();
  await flush();
  expect(chosen).toEqual(['comment']);
  expect(menu()).toBeNull();
  await pressGrip(container, '.docx-table-column-handle');
  expect(slots()).not.toContain('table.insertRowAbove');
});

test('preset false renders the rows in written order', async () => {
  const { container } = await mount(() =>
    h(TableMenu, { t, kinds: ['row'], preset: false }, () => [
      h(TableMenu.DeleteTableRow),
      h(TableMenu.Separator),
      h(TableMenu.InsertRowBelow),
    ])
  );
  await pressGrip(container, '.docx-table-row-handle');
  expect(slots()).toEqual(['table.deleteRow', 'table.insertRowBelow']);
});

test('a packaged row runs its command on the selected row, as one undo step', async () => {
  const { container, editor } = await mount(() => h(TableMenu, { t }));
  await pressGrip(container, '.docx-table-row-handle');
  const before = editor().surface!.session.paragraphIds().length;
  menu()!.querySelector<HTMLElement>('[data-slot="table.insertRowBelow"]')!.click();
  await flush();
  expect(editor().surface!.session.paragraphIds().length).toBe(before + 2);
  expect(menu()).toBeNull();
  editor().surface!.undo();
  expect(editor().surface!.session.paragraphIds().length).toBe(before);
});

test('useTableMenu hands a fully custom menu the session', async () => {
  const Custom = defineComponent({
    setup() {
      const { session, close } = useTableMenu({ kinds: ['column'] });
      return () =>
        session.value
          ? h(
              'div',
              { role: 'menu', 'data-testid': 'custom-menu', 'data-kind': session.value.kind },
              [h('button', { type: 'button', onClick: () => close() }, 'Done')]
            )
          : null;
    },
  });
  const { container } = await mount(() => h(Custom));
  const grip = await pressGrip(container, '.docx-table-column-handle');
  const custom = container.querySelector<HTMLElement>('[data-testid="custom-menu"]')!;
  expect(custom.dataset.kind).toBe('column');
  custom.querySelector('button')!.click();
  await flush();
  expect(container.querySelector('[data-testid="custom-menu"]')).toBeNull();
  expect(grip.getAttribute('aria-expanded')).toBe('false');
  await pressGrip(container, '.docx-table-row-handle');
  expect(container.querySelector('.docx-table-handle-menu')).not.toBeNull();
});
