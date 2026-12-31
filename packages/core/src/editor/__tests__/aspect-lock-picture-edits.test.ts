// `a:graphicFrameLocks` (CT_GraphicalObjectFrameLocking, ECMA-376 Part 1, 20.1.2.2.19) holds two
// separate locks. `noChangeAspect` disallows a change of the frame's aspect ratio, so a size
// handle keeps the ratio. `noResize` disallows a change of its size. A crop, a turn or a flip
// keeps the scale of the picture, so only `noResize` refuses it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCommand } from '../../contracts/editor.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
import { EMU, saved } from './shape-selection-fixture.ts';
import {
  INLINE_PICTURE,
  PIC,
  PICTURE,
  body,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

const locks = (attributes: string) =>
  '<wp:cNvGraphicFramePr><a:graphicFrameLocks ' +
  `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ${attributes}/>` +
  '</wp:cNvGraphicFramePr>';
/** `drawing` with `attributes` on its frame locks. */
function withLocks(drawing: string, attributes: string): string {
  const next = drawing.replace(/<wp:cNvGraphicFramePr\/>|(?=<a:graphic[ >])/, locks(attributes));
  expect(next).toContain(attributes);
  return next;
}
const ALTERNATE = INLINE_PICTURE.replace(
  PIC,
  '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
    `<mc:Choice Requires="wps">${PIC}</mc:Choice><mc:Fallback>${PIC}</mc:Fallback>` +
    '</mc:AlternateContent>'
);
const DRAWINGS = {
  'an inline picture': INLINE_PICTURE,
  'a floating picture': PICTURE,
  'a picture in alternate content': ALTERNATE,
};
const ASPECT = 'noChangeAspect="1"';

const crop = (left: number): EditorCommand => ({
  type: 'setImageProperties',
  crop: { left, top: 0, right: 0, bottom: 0 },
});
const EDITS: Record<string, EditorCommand> = {
  crop: crop(25),
  'turn right': { type: 'transformImage', action: 'rotateCW' },
  'turn left': { type: 'transformImage', action: 'rotateCCW' },
  'flip across': { type: 'transformImage', action: 'flipH' },
  'flip down': { type: 'transformImage', action: 'flipV' },
};

async function select(drawing: string): Promise<DocxEditorInstance> {
  const { editor } = await open(body(drawing));
  selectFirstDrawing(editor);
  return editor;
}
const image = (editor: DocxEditorInstance) => editor.snapshot().image!;

for (const [name, drawing] of Object.entries(DRAWINGS)) {
  describe(`${name} with an aspect ratio lock`, () => {
    for (const [edit, command] of Object.entries(EDITS)) {
      test(`takes a ${edit} as without the lock, and keeps the lock`, async () => {
        const free = await select(drawing);
        const locked = await select(withLocks(drawing, ASPECT));
        expect(image(locked).locks).toMatchObject({ changeAspect: true, resize: false });
        const before = await saved(locked);
        for (const editor of [free, locked]) {
          expect(editor.can(command)).toEqual({ ok: true });
          expect(editor.exec(command)).toEqual({ ok: true, changed: true });
          selectFirstDrawing(editor);
        }
        const plain = (xml: string) =>
          xml.replace(/<wp:cNvGraphicFramePr(?:\/>|>.*?<\/wp:cNvGraphicFramePr>)/, '');
        const after = await saved(locked);
        expect(after).not.toBe(before);
        expect(after).toContain(ASPECT);
        expect(plain(after)).toBe(plain(await saved(free)));
        expect(image(locked)).toEqual({
          ...image(free),
          locks: { ...image(free).locks, changeAspect: true },
        });

        const { editor: again } = await open(body(''));
        await again.load(new Uint8Array(await locked.save()));
        selectFirstDrawing(again);
        expect(image(again).crop).toEqual(image(locked).crop);
        expect(image(again).rotationDegrees).toBe(image(locked).rotationDegrees);

        expect(locked.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
        expect(await saved(locked)).toBe(before);
        expect(locked.can({ type: 'undo' }).ok).toBe(false);
      });
    }

    test('offers a crop, and its handles keep the ratio before and after the crop', async () => {
      const editor = await select(withLocks(drawing, ASPECT));
      expect(image(editor)).toMatchObject({ canCrop: true, canResize: true });
      const target = () => selectedDrawingOverlayTargetOf(editor.surface!)!;
      expect(target()).toMatchObject({ canResize: true, aspectLocked: true });
      expect(editor.exec(crop(25)).ok).toBe(true);
      selectFirstDrawing(editor);
      expect(image(editor).widthEmu).toBe(75 * EMU);
      expect(target()).toMatchObject({ canResize: true, aspectLocked: true });
    });
  });

  test(`${name} with a resize lock refuses every crop, turn, and flip`, async () => {
    for (const attributes of ['noResize="1"', `${ASPECT} noResize="1"`]) {
      const editor = await select(withLocks(drawing, attributes));
      expect(image(editor)).toMatchObject({ canCrop: false, canResize: false });
      const before = await saved(editor);
      for (const command of Object.values(EDITS)) {
        expect(editor.can(command)).toMatchObject({ ok: false, code: 'locked' });
        expect(editor.exec(command)).toMatchObject({ ok: false, code: 'locked' });
      }
      expect(await saved(editor)).toBe(before);
    }
  });
}
