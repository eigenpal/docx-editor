// The numbering rows in the context menu, the twin of the React adapter's test: present on a
// numbered list item, absent elsewhere, and acting through the engine.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';
import { docx, flush } from './helpers/fixtures.ts';

const PARAGRAPHS = docx(
  ['One', 'Two', 'Three', 'Plain']
    .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
    .join('')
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
          document: PARAGRAPHS,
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
  return { container, editor: () => ready.at(-1)! };
}

async function select(editor: DocxEditorInstance, from: number, to = from) {
  const ids = editor.surface!.session.paragraphIds();
  const range = {
    anchor: { blockId: ids[from]!, offset: 1 },
    head: { blockId: ids[to]!, offset: 1 },
  };
  expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
  await flush();
}

/** Put the caret in paragraph `index`, then open the menu from the keyboard, which keeps it. */
async function openAt(container: HTMLElement, editor: DocxEditorInstance, index: number) {
  await select(editor, index);
  container
    .querySelector('.docx-paginated-surface')!
    .dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: -1, clientX: 0 })
    );
  await flush();
}

const slots = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.docx-contextmenu [data-slot]')].map(
    (row) => row.dataset.slot
  );
const row = (container: HTMLElement, slot: string) =>
  container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;
const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

test('the rows appear only on a numbered list item, and act through the engine', async () => {
  const { container, editor } = await mount();
  await select(editor(), 0, 2);
  expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  await flush();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);

  await openAt(container, editor(), 3);
  expect(slots(container)).not.toContain('list.restartNumbering');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();

  await openAt(container, editor(), 1);
  expect(slots(container)).toContain('list.restartNumbering');
  expect(slots(container)).toContain('list.continueNumbering');
  // Item two is not the first of its list, so it has nothing to continue.
  expect(row(container, 'list.continueNumbering').getAttribute('aria-disabled')).toBe('true');
  row(container, 'list.restartNumbering').click();
  await flush();
  expect(markers(editor())).toEqual(['1.', '1.', '2.', null]);

  await openAt(container, editor(), 1);
  expect(row(container, 'list.restartNumbering').getAttribute('aria-disabled')).toBe('true');
  row(container, 'list.continueNumbering').click();
  await flush();
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
});
