// A picture from `mc:Fallback` (ECMA-376 Part 3, 7.7) stands in for an object the editor does not
// draw. The image properties dialog says so, holds the crop, and still sets the natural size.
//
// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, h, ref } from 'vue';
import { createT, en } from '@docx-editor.dev/i18n';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorImagePropertiesDialog } from '../src/editor/images';
import {
  headerDecodePort,
  pictureDocument,
  selectPicture,
} from '../../../scripts/test/stand-in-picture-fixtures.ts';
import { flush } from './helpers/fixtures.ts';

const t = createT(en);
const unmounts: Array<() => void> = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function openDialog(standsIn: boolean) {
  const opened: DocxEditorInstance[] = [];
  const open = ref(false);
  const container = document.body.appendChild(document.createElement('div'));
  const source = pictureDocument(standsIn);
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: source,
          imageDecodePort: headerDecodePort,
          onReady: (editor: Editor) => {
            opened.push(editor as DocxEditorInstance);
          },
        },
        {
          default: () => [
            h(DocxEditorImagePropertiesDialog, { open: open.value, onClose: () => {} }),
            h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
          ],
        }
      ),
  });
  app.mount(container);
  unmounts.push(() => {
    app.unmount();
    container.remove();
  });
  await selectPicture(() => opened.at(-1));
  open.value = true;
  await flush();
  await flush();
  const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
  const reset = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === t('imageProperties.resetNaturalSize')
  )!;
  return { field, reset, dialog: document.querySelector('[role="dialog"]')! };
}

test('a stand-in picture holds its crop, gives the reason, and takes its natural size', async () => {
  const { field, reset, dialog } = await openDialog(true);
  expect(field('image-crop-left').disabled).toBe(true);
  expect(dialog.textContent).toContain(t('disabledReason.pictureContent'));
  expect(dialog.textContent).not.toContain(t('imageProperties.nonPictureHint'));
  expect(reset.disabled).toBe(false);
  reset.click();
  await flush();
  expect(field('image-prop-width').value).toBe('0.75');
});

test('a picture of its own takes a crop and shows no reason', async () => {
  const { field, reset, dialog } = await openDialog(false);
  expect(field('image-crop-left').disabled).toBe(false);
  expect(reset.disabled).toBe(false);
  expect(dialog.textContent).not.toContain(t('disabledReason.pictureContent'));
});
