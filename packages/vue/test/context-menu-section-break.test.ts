// Section break rows in the context menu, the twin of the React adapter's test: present at a
// paragraph that ends a section, absent elsewhere, and acting through the engine.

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

const TWO_SECTIONS = docx(
  '<w:p><w:r><w:t>Intro</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>End</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Next</w:t></w:r></w:p>' +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>'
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
          document: TWO_SECTIONS,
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

/** Put the caret in paragraph `index`, then open the menu from the keyboard, which keeps it. */
async function openAt(container: HTMLElement, editor: DocxEditorInstance, index: number) {
  const blockId = editor.surface!.session.paragraphIds()[index]!;
  const at = { blockId, offset: 1 };
  expect(editor.exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok).toBe(true);
  await flush();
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

test('the rows appear only on a paragraph that ends a section, and act through the engine', async () => {
  const { container, editor } = await mount();
  await openAt(container, editor(), 0);
  expect(slots(container)).not.toContain('section.removeBreak');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();

  await openAt(container, editor(), 1);
  expect(slots(container)).toContain('section.removeBreak');
  expect(row(container, 'section.breakType').textContent).toContain(
    'contextMenu.sectionBreakToContinuous'
  );
  row(container, 'section.breakType').click();
  await flush();
  expect(editor().snapshot().sectionBreak).toBe('continuous');

  await openAt(container, editor(), 1);
  expect(row(container, 'section.breakType').textContent).toContain(
    'contextMenu.sectionBreakToNextPage'
  );
  row(container, 'section.removeBreak').click();
  await flush();
  expect(editor().snapshot().sectionBreak).toBeNull();
  expect(editor().surface!.session.bodyText().split('\n')).toEqual(['Intro', 'EndNext']);
});
