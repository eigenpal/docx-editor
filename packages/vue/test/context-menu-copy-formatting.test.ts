// The "Copy formatting" context menu row, the twin of the React adapter's test: it arms the
// format painter for one application and shows no shortcut, and "Paste formatting" still
// applies the capture after Escape disarms the painter.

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

const SOURCE = docx(
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>plain</w:t></w:r></w:p>'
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
          document: SOURCE,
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

/** Select `[0, to)` in paragraph `index`, then open the menu from the keyboard. */
async function openAt(
  container: HTMLElement,
  editor: DocxEditorInstance,
  index: number,
  to: number
) {
  const blockId = editor.surface!.session.paragraphIds()[index]!;
  const range = { anchor: { blockId, offset: 0 }, head: { blockId, offset: to } };
  expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
  await flush();
  container
    .querySelector('.docx-paginated-surface')!
    .dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: -1, clientX: 0 })
    );
  await flush();
}

const row = (container: HTMLElement, slot: string) =>
  container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;

test('the copy row arms the painter once, and the paste row still applies the capture', async () => {
  const { container, editor } = await mount();
  await openAt(container, editor(), 0, 3);
  expect(row(container, 'format.copyFormatting').textContent).not.toContain('Shortcut');
  expect(row(container, 'format.pasteFormatting').textContent).toContain(
    'contextMenu.pasteFormattingShortcut'
  );
  row(container, 'format.copyFormatting').click();
  await flush();
  expect(editor().snapshot().formatPainter).toEqual({ mode: 'once', level: 'run' });

  container
    .querySelector('.docx-pages')!
    .dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
  await flush();
  expect(editor().snapshot().formatPainter?.mode).toBe('off');

  const bolds = () =>
    JSON.stringify(editor().surface!.session.part().root).match(/"localName":"b"/g)?.length ?? 0;
  const before = bolds();
  await openAt(container, editor(), 1, 5);
  row(container, 'format.pasteFormatting').click();
  await flush();
  expect(bolds()).toBeGreaterThan(before);
});
