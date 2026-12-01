// A picture inserted or pasted as a file while an inline picture is selected. An inline drawing
// (`wp:inline`, ECMA-376 Part 1 §20.4.2.8) holds one position of its paragraph, so the new
// picture replaces it, as pasted text does, in one undo step. In suggesting mode the deletion
// is proposed (`w:del`, §17.13.5.14) and the new picture is a proposed insertion.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { unzipSync } from 'fflate';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { capturePointPosition } from '../editor-point-target.ts';
import { imageFilePastePlan } from '../image-file-paste.ts';
import { pasteEvent } from './drawing-image-paste-fixture.ts';
import { saved } from './shape-selection-fixture.ts';
import {
  INLINE_PICTURE,
  OBJ,
  PNG,
  body,
  bodyText,
  drawingNames,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

describe('a picture file while an inline picture is selected', () => {
  const insertPicture = (editor: DocxEditorInstance) =>
    editor.executeImageCommand({
      type: 'insertImage',
      data: PNG,
      mime: 'image/png',
      widthPoints: 10,
      heightPoints: 10,
    });

  test('replaces the inline picture, and one undo restores it', async () => {
    const { editor, surface } = await open(body(INLINE_PICTURE));
    const picture = selectFirstDrawing(editor);
    expect(await insertPicture(editor)).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    expect(drawingNames(await saved(editor))).not.toContain('Photo');
    expect(findNode(surface.session.part(), picture)).toBeNull();
    // The replaced picture's media goes with it; the new picture has its own.
    const media = Object.keys(unzipSync(new Uint8Array(await editor.save()))).filter((name) =>
      name.startsWith('word/media/')
    );
    expect(media).toHaveLength(1);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    expect(drawingNames(await saved(editor))).toEqual(['Photo']);
  });

  test('in suggesting mode replaces a picture the same author proposed, in its place', async () => {
    const { editor } = await open(body(INLINE_PICTURE), 'suggest');
    selectFirstDrawing(editor);
    expect(await insertPicture(editor)).toMatchObject({ ok: true, changed: true });
    // The proposed picture is selected; a second picture takes it back and takes its place.
    expect(editor.snapshot().image).not.toBeNull();
    expect(await insertPicture(editor)).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}${OBJ}Alpha tail.`);
    const xml = await saved(editor);
    expect(xml.match(/<w:ins /g)).toHaveLength(1);
  });

  test('in suggesting mode proposes the deletion and the new picture', async () => {
    const { editor } = await open(body(INLINE_PICTURE), 'suggest');
    selectFirstDrawing(editor);
    expect(await insertPicture(editor)).toMatchObject({ ok: true, changed: true });
    const xml = await saved(editor);
    expect(xml).toMatch(/<w:del [^>]*>(?:(?!<\/w:del>).)*name="Photo"/s);
    expect(xml).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:drawing/s);
    expect(xml.indexOf('name="Photo"')).toBeLessThan(xml.indexOf('<w:ins '));
  });

  test('a pasted file replaces a drawing a host selected; a drop point does not', async () => {
    for (const lane of ['paste', 'drop'] as const) {
      const { editor, surface } = await open(body(INLINE_PICTURE));
      const paragraphId = surface.session.paragraphIds()[0]!;
      const at = { paragraphId, offset: 'Alpha head'.length };
      // A host write selects the drawing, as a drop moves the caret to its point.
      surface.setSelection({ anchor: at, head: at });
      expect(editor.snapshot().image).not.toBeNull();
      const point =
        lane === 'paste'
          ? imageFilePastePlan(editor, pasteEvent({ file: true }).clipboardData)!.at!
          : capturePointPosition(surface, at);
      const result = await editor.executeImageCommand({
        type: 'insertImage',
        at: point,
        data: PNG,
        mime: 'image/png',
        widthPoints: 10,
        heightPoints: 10,
      });
      expect(result).toMatchObject({ ok: true, changed: true });
      const names = drawingNames(await saved(editor));
      expect(names.includes('Photo')).toBe(lane === 'drop');
      expect(bodyText(editor)[0]).toBe(
        lane === 'drop' ? `Alpha head${OBJ}${OBJ}Alpha tail.` : `Alpha head${OBJ}Alpha tail.`
      );
    }
  });
});
