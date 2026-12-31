// Replace, crop, turn and flip act on the picture that the page shows, also inside
// `mc:AlternateContent` (ECMA-376 Part 3, 7.5), and refuse with a reason when the shown picture
// stands in for an object the editor does not draw. `can()` and the command give one answer.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { unzipSync } from 'fflate';
import { createT, en, localizeDisabledReason } from '@docx-editor.dev/i18n';
import type { EditorCommand } from '../../contracts/editor.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { PICTURE_CONTENT_REASON, PICTURE_TRANSFORM_REASON } from '../image-state-rules.ts';
import { saved } from './shape-selection-fixture.ts';
import {
  INLINE_PICTURE,
  PIC,
  PNG,
  TEXT_BOX,
  body,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

const MC =
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:am3d="http://schemas.microsoft.com/office/drawing/2017/model3d"';
const alternate = (requires: string, choice: string, fallback: string) =>
  `<mc:AlternateContent ${MC}><mc:Choice Requires="${requires}">${choice}</mc:Choice>` +
  `<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
const inData = (content: string) => INLINE_PICTURE.replace(PIC, content);
const inRun = (content: string) => `<w:r>${content}</w:r>`;
const DRAWING = INLINE_PICTURE.slice('<w:r>'.length, -'</w:r>'.length);

const CHOICES = {
  'the graphic data': inData(alternate('wps', PIC, PIC)),
  'the run': inRun(alternate('wps', DRAWING, DRAWING)),
};
const FALLBACKS = {
  'the graphic data': inData(alternate('am3d', '<am3d:model3d/>', PIC)),
  'the run': inRun(
    alternate('am3d', DRAWING.replace(PIC, '<am3d:model3d/>').replace('/picture"', '/m"'), DRAWING)
  ),
};
const CROP: EditorCommand = {
  type: 'setImageProperties',
  crop: { left: 20, top: 0, right: 0, bottom: 0 },
};
const TURN: EditorCommand = { type: 'transformImage', action: 'rotateCW' };
const REPLACE = { type: 'replaceImage', data: PNG, mime: 'image/png' } as const;

const mediaOf = async (editor: DocxEditorInstance) =>
  Object.keys(unzipSync(new Uint8Array(await editor.save()))).filter((name) =>
    name.startsWith('word/media/')
  );

/** A second editor on the saved document, with the picture selected. */
async function reopen(editor: DocxEditorInstance): Promise<DocxEditorInstance> {
  const { editor: again } = await open(body(''));
  await again.load(new Uint8Array(await editor.save()));
  selectFirstDrawing(again);
  return again;
}

describe('a picture in mc:Choice', () => {
  for (const [place, markup] of Object.entries(CHOICES)) {
    test(`in ${place} turns, crops, and undoes each as one step`, async () => {
      const { editor } = await open(body(markup));
      selectFirstDrawing(editor);
      const before = await saved(editor);
      for (const command of [TURN, CROP]) {
        expect(editor.can(command)).toEqual({ ok: true });
        expect(editor.exec(command)).toEqual({ ok: true, changed: true });
      }
      selectFirstDrawing(editor);
      expect(editor.snapshot().image).toMatchObject({
        rotationDegrees: 90,
        crop: { left: 20 },
        canCrop: true,
      });
      const again = await reopen(editor);
      expect(again.snapshot().image).toMatchObject({ rotationDegrees: 90, crop: { left: 20 } });
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(await saved(editor)).toBe(before);
    });

    test(`in ${place} takes a new image in mc:Fallback too, and undoes it`, async () => {
      const { editor } = await open(body(markup));
      selectFirstDrawing(editor);
      const before = await saved(editor);
      expect(editor.canExecuteImageCommand!(REPLACE)).toEqual({ ok: true });
      expect(await editor.executeImageCommand!(REPLACE)).toEqual({ ok: true, changed: true });
      const images = [...(await saved(editor)).matchAll(/r:embed="([^"]*)"/g)].map(([, id]) => id);
      expect(images).toHaveLength(2);
      expect(images[0]).toBe(images[1]);
      expect(images[0]).not.toBe('rIdP');
      expect(await mediaOf(editor)).toHaveLength(1);
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(await saved(editor)).toBe(before);
      expect(await mediaOf(editor)).toHaveLength(1);
    });
  }
});

describe('a picture from mc:Fallback', () => {
  for (const [place, markup] of Object.entries(FALLBACKS)) {
    for (const mode of ['edit', 'suggest'] as const) {
      test(`in ${place} refuses content edits in ${mode} mode and changes nothing`, async () => {
        const { editor } = await open(body(markup), mode);
        selectFirstDrawing(editor);
        expect(editor.snapshot().image).toMatchObject({ canCrop: false, canResize: true });
        const before = await saved(editor);
        const refusal = { ok: false, code: 'unsupported', reason: PICTURE_CONTENT_REASON } as const;
        for (const command of [TURN, CROP]) {
          expect(editor.can(command)).toEqual(refusal);
          expect(editor.exec(command)).toEqual(refusal);
        }
        expect(editor.canExecuteImageCommand!(REPLACE)).toEqual(refusal);
        expect(await editor.executeImageCommand!(REPLACE)).toEqual(refusal);
        expect(await saved(editor)).toBe(before);
      });
    }

    test(`in ${place} takes a new size`, async () => {
      const { editor } = await open(body(markup));
      selectFirstDrawing(editor);
      const command = { type: 'setImageProperties', widthEmu: 914400 } as const;
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command)).toEqual({ ok: true, changed: true });
      expect(await saved(editor)).toContain('<wp:extent cx="914400"');
    });
  }

  test('the refusal has a translation', () => {
    const t = createT(en);
    expect(localizeDisabledReason(PICTURE_CONTENT_REASON, t)).toBe(
      t('disabledReason.pictureContent')
    );
  });
});

test('a picture with its transform in alternate content names the turn, and still crops', async () => {
  const held = INLINE_PICTURE.replace(/<a:xfrm>.*<\/a:xfrm>/, (xfrm) =>
    alternate('wps', xfrm, xfrm)
  );
  const { editor } = await open(body(held));
  selectFirstDrawing(editor);
  const refusal = { ok: false, code: 'unsupported', reason: PICTURE_TRANSFORM_REASON } as const;
  expect(editor.can(TURN)).toEqual(refusal);
  expect(editor.exec(TURN)).toEqual(refusal);
  expect(editor.exec(CROP)).toEqual({ ok: true, changed: true });
  expect(localizeDisabledReason(PICTURE_TRANSFORM_REASON, createT(en))).toBe(
    createT(en)('disabledReason.pictureTransform')
  );
});

for (const mode of ['edit', 'suggest'] as const)
  test(`a picture with a resize lock refuses a new image in ${mode} mode`, async () => {
    const lock = '<wp:cNvGraphicFramePr><a:graphicFrameLocks noResize="1"/></wp:cNvGraphicFramePr>';
    const locked = INLINE_PICTURE.replace(/(<wp:docPr[^>]*\/>)/, `$1${lock}`);
    expect(locked).toContain('noResize');
    const { editor } = await open(body(locked), mode);
    selectFirstDrawing(editor);
    const before = await saved(editor);
    const asked = editor.canExecuteImageCommand!(REPLACE);
    expect(asked).toEqual({ ok: false, code: 'locked', reason: 'the drawing is locked' });
    expect(await editor.executeImageCommand!(REPLACE)).toEqual(asked);
    expect(await saved(editor)).toBe(before);
  });

test('a text box keeps its own reasons', async () => {
  const { editor } = await open(body(TEXT_BOX));
  selectFirstDrawing(editor);
  expect(editor.can(CROP)).toEqual({
    ok: false,
    code: 'locked',
    reason: 'crop cannot be changed on this drawing',
  });
  expect(editor.can(TURN)).toMatchObject({
    reason: 'rotate and flip are not supported for text boxes',
  });
});

test('a turn of a picture without a:xfrm shows on the page and survives reopening', async () => {
  const bare = INLINE_PICTURE.replace(/<a:xfrm>.*<\/a:xfrm>/, '');
  expect(bare).not.toContain('a:xfrm');
  const { editor } = await open(body(bare));
  selectFirstDrawing(editor);
  const before = await saved(editor);
  expect(editor.exec(TURN)).toEqual({ ok: true, changed: true });
  selectFirstDrawing(editor);
  expect(editor.snapshot().image!.rotationDegrees).toBe(90);
  const xml = await saved(editor);
  expect(xml).toContain('<a:xfrm rot="5400000"><a:off x="0" y="0"/>');
  expect((await reopen(editor)).snapshot().image!.rotationDegrees).toBe(90);
  expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
  expect(await saved(editor)).toBe(before);
});
