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

async function openDialog(
  standsIn: boolean,
  sizeEmu?: number,
  floating?: boolean,
  aspectLocked?: boolean
) {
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
  const source = pictureDocument(standsIn, sizeEmu, floating, aspectLocked);
  const view = render(ui(false));
  await act(() => selectPicture(() => opened.at(-1)));
  view.rerender(ui(true));
  const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
  const button = (label: string) =>
    [...document.querySelectorAll('button')].find((element) => element.textContent === label)!;
  return {
    field,
    reset: button(t('imageProperties.resetNaturalSize')),
    dialog: document.querySelector('[role="dialog"]')!,
    type: (id: string, value: string) => fireEvent.change(field(id), { target: { value } }),
    lock: () => fireEvent.click(document.querySelector('.docx-dialog__checkbox-row input')!),
    apply: () => fireEvent.click(button(t('common.apply'))),
    image: () => opened.at(-1)!.getSelectedImage()!,
  };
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

// 1000005 EMU is 78.7406 points, and the fields show 78.74.
const UNEVEN = 1_000_005;

test('a crop alone sizes the picture to the visible part, without rounding', async () => {
  const { type, apply, image } = await openDialog(false, UNEVEN);
  type('image-crop-left', '50');
  apply();
  expect(image()).toMatchObject({ widthEmu: 500_003, heightEmu: UNEVEN });
  expect(image().crop).toMatchObject({ left: 50, right: 0 });
});

test('a crop and a typed size give that size', async () => {
  const { type, apply, image } = await openDialog(false, UNEVEN);
  type('image-crop-left', '50');
  type('image-prop-width', '30');
  apply();
  expect(image()).toMatchObject({ widthEmu: 381_000, heightEmu: UNEVEN });
});

for (const order of ['before', 'after'] as const)
  test(`the natural size ${order} a crop is the size of the visible part`, async () => {
    const { type, apply, image, field, reset } = await openDialog(false, UNEVEN);
    const natural = () => fireEvent.click(reset);
    if (order === 'before') natural();
    type('image-crop-left', '20');
    if (order === 'after') natural();
    // One pixel at 96 dpi is 0.75 points, or 9525 EMU.
    expect(field('image-prop-width').value).toBe('0.6');
    apply();
    expect(image()).toMatchObject({ widthEmu: 7620, heightEmu: 9525 });
  });

test('the size fields follow the crop, so they show the size to apply', async () => {
  const { type, field } = await openDialog(false, UNEVEN);
  const shown = () => [field('image-prop-width').value, field('image-prop-height').value];
  await type('image-crop-left', '50');
  expect(shown()).toEqual(['39.37', '78.74']);
  await type('image-crop-bottom', 'x');
  expect(shown()).toEqual(['39.37', '78.74']);
  await type('image-crop-bottom', '75');
  expect(shown()).toEqual(['39.37', '19.69']);
  await type('image-crop-left', '0');
  await type('image-crop-bottom', '0');
  expect(shown()).toEqual(['78.74', '78.74']);
});

test('a size typed before a crop is the size without that crop', async () => {
  const { type, apply, image, field } = await openDialog(false, UNEVEN);
  await type('image-prop-width', '40');
  await type('image-crop-left', '50');
  expect(field('image-prop-width').value).toBe('20');
  await apply();
  expect(image()).toMatchObject({ widthEmu: 254_000, heightEmu: UNEVEN });
});

for (const [side, value, other] of [
  ['width', '30', '60'],
  ['height', '60', '30'],
] as const)
  test(`the aspect lock keeps the proportions of a cropped picture for a typed ${side}`, async () => {
    const { type, lock, apply, image, field } = await openDialog(false, UNEVEN);
    await lock();
    await type('image-crop-left', '50');
    await type(`image-prop-${side}`, value);
    expect(field(`image-prop-${side === 'width' ? 'height' : 'width'}`).value).toBe(other);
    await apply();
    expect(image()).toMatchObject({ widthEmu: 381_000, heightEmu: 762_000 });
  });

test('a picture with an aspect ratio lock takes a crop, and a typed size keeps its proportions', async () => {
  const { type, apply, image, field, reset } = await openDialog(false, UNEVEN, false, true);
  expect(image().locks.changeAspect).toBe(true);
  expect(field('image-crop-left').disabled).toBe(false);
  expect(reset.disabled).toBe(false);
  await type('image-crop-left', '50');
  expect(field('image-prop-width').value).toBe('39.37');
  expect(field('image-prop-height').value).toBe('78.74');
  await type('image-prop-width', '30');
  expect(field('image-prop-height').value).toBe('60');
  await apply();
  expect(image()).toMatchObject({ widthEmu: 381_000, heightEmu: 762_000 });
  expect(image().crop).toMatchObject({ left: 50, right: 0 });
});

test('a crop that leaves nothing visible gives the reason and changes nothing', async () => {
  const { type, apply, image, dialog } = await openDialog(false, UNEVEN);
  await type('image-crop-left', '60');
  await type('image-crop-right', '40');
  await apply();
  expect(dialog.querySelector('.docx-dialog__footer [role="alert"]')?.textContent).toBe(
    t('imageProperties.errors.emptyCrop')
  );
  expect(image()).toMatchObject({ widthEmu: UNEVEN, crop: { left: 0, right: 0 } });
});

test('a crop moves a floating picture along the axis that has no typed offset', async () => {
  const { type, apply, image } = await openDialog(false, 1_270_000, true);
  await type('image-crop-left', '50');
  await type('image-crop-top', '50');
  await type('image-pos-v', '20');
  await apply();
  expect(image()).toMatchObject({ widthEmu: 635_000, heightEmu: 635_000 });
  // The left half goes, so the right half starts 50 points further to the right.
  expect(image().position).toMatchObject({ horizontalEmu: 1_905_000, verticalEmu: 254_000 });
});
