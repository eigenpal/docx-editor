// The context menu's "Repeat as header row" row (issue #2626), the twin of the React adapter's
// test: a checkbox row for `w:tblHeader` (ECMA-376 Part 1, 17.4.49), disabled with a localized
// reason while suggesting.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import en from '../../i18n/en.json' with { type: 'json' };
import { reviewModule } from '../../pro/src/index';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';
import { docx, flush } from './helpers/fixtures.ts';

const cell = (text: string) => `<w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
const TABLE = docx(
  `<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${cell('Head')}${cell('Body')}</w:tbl><w:p/>`
);

const t = (key: string): string => key;

afterEach(() => {
  document.body.innerHTML = '';
});

async function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: TABLE,
          modules: [reviewModule()],
          author: 'Reviewer',
          onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
        },
        {
          default: () =>
            h(DocxEditorViewport, null, {
              default: () => [h(DocxEditorContent), h(DocxEditorContextMenu, { t })],
            }),
        }
      ),
  }).mount(container);
  await flush();
  const editor = () => ready.at(-1)!;
  /** Put the caret in paragraph `index`, then open the menu from the keyboard. */
  const open = async (index: number) => {
    const blockId = editor().surface!.session.paragraphIds()[index]!;
    const at = { blockId, offset: 1 };
    expect(editor().exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok).toBe(true);
    await flush();
    container
      .querySelector('.docx-paginated-surface')!
      .dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: -1, clientX: 0 })
      );
    await flush();
    // The row stands in the Rows submenu of the table rows.
    const rowsParent = [
      ...container.querySelectorAll<HTMLElement>('.docx-contextmenu [aria-haspopup="menu"]'),
    ].find((parent) => parent.textContent?.includes('table.rows'))!;
    rowsParent.click();
    await flush();
    const submenu = document.getElementById(rowsParent.getAttribute('aria-controls')!)!;
    return submenu.querySelector<HTMLElement>('[data-slot="table.headerRow"]')!;
  };
  return { editor, open };
}

test('the row is a checkbox that turns the first row into a header row', async () => {
  const { editor, open } = await mount();
  let row = await open(0);
  expect(row.getAttribute('role')).toBe('menuitemcheckbox');
  expect(row.getAttribute('aria-checked')).toBe('false');
  expect(row.textContent).toContain('table.repeatHeaderRow');
  row.click();
  await flush();
  expect(editor().isActive({ type: 'toggleHeaderRow' })).toBe(true);
  row = await open(0);
  expect(row.getAttribute('aria-checked')).toBe('true');
  expect(row.hasAttribute('data-active')).toBe(true);
});

test('the row is disabled with the localized reason while suggesting', async () => {
  const { editor, open } = await mount();
  editor().setEditingMode('suggesting');
  await flush();
  const row = await open(0);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.getAttribute('title')).toBe(en.disabledReason.headerRowSuggesting);
});

test('the row is disabled with the localized reason below a body row', async () => {
  const { open } = await mount();
  const row = await open(1);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.getAttribute('title')).toBe(en.disabledReason.headerRowsAtTop);
});
