// A picture from `mc:Fallback` (ECMA-376 Part 3, 7.7) stands in for an object the editor does not
// draw. The image properties dialog says so, holds the crop, and still sets the natural size.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createT, en } from '@docx-editor.dev/i18n';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorImagePropertiesDialog } from '../src/editor/images/ImageProperties.tsx';
import {
  headerDecodePort,
  pictureDocument,
  selectPicture,
} from '../../../scripts/test/stand-in-picture-fixtures.ts';

const t = createT(en);
afterEach(cleanup);

async function openDialog(standsIn: boolean) {
  const opened: DocxEditorInstance[] = [];
  const ui = (open: boolean) => (
    <DocxEditorRoot
      document={source}
      imageDecodePort={headerDecodePort}
      onReady={(editor) => {
        opened.push(editor as DocxEditorInstance);
      }}
    >
      <DocxEditorImagePropertiesDialog open={open} onClose={() => {}} />
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const source = pictureDocument(standsIn);
  const view = render(ui(false));
  await act(() => selectPicture(() => opened.at(-1)));
  view.rerender(ui(true));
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
  fireEvent.click(reset);
  expect(field('image-prop-width').value).toBe('0.75');
});

test('a picture of its own takes a crop and shows no reason', async () => {
  const { field, reset, dialog } = await openDialog(false);
  expect(field('image-crop-left').disabled).toBe(false);
  expect(reset.disabled).toBe(false);
  expect(dialog.textContent).not.toContain(t('disabledReason.pictureContent'));
});
