// The Vue twin of `packages/react/test/context-menu-paragraph.test.tsx`: the Paragraph row of
// the context menu opens the Paragraph dialog (#2614).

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

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: docx('<w:p><w:r><w:t>hello</w:t></w:r></w:p>'),
          onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
        },
        {
          default: () =>
            h(DocxEditorViewport, null, {
              default: () => [h(DocxEditorContent), h(DocxEditorContextMenu)],
            }),
        }
      ),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  return { container, editor: () => ready.at(-1)! };
}

async function openRow(container: HTMLElement): Promise<HTMLElement> {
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
  const row = container.querySelector<HTMLElement>(
    '.docx-contextmenu [data-slot="paragraph.dialog"]'
  );
  expect(row).not.toBeNull();
  return row!;
}

test('the Paragraph row opens the Paragraph dialog', async () => {
  const { container } = mount();
  await flush();
  const row = await openRow(container);
  expect(row.textContent).toContain('Paragraph…');
  expect(row.getAttribute('aria-disabled')).not.toBe('true');
  row.click();
  await flush();
  expect(container.querySelector('.docx-contextmenu')).toBeNull();
  expect(document.querySelector('[data-docx-dialog="paragraph"]')).not.toBeNull();
});

test('the Paragraph row is disabled in a read-only document', async () => {
  const { container, editor } = mount();
  await flush();
  editor().exec({ type: 'setEditingMode', mode: 'viewing' });
  await flush();
  const row = await openRow(container);
  expect(row.getAttribute('aria-disabled')).toBe('true');
});
