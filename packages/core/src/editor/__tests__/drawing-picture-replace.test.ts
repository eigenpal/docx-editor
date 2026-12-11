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
import { paragraphLinesFor } from '../../layout/paragraph-lines.ts';
import { selectedDrawingOverlayTargetOf } from '../drawing-overlay-target.ts';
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

  test('a pasted file replaces the drawing a press selected; a host write or a drop does not', async () => {
    for (const lane of ['paste', 'host', 'drop'] as const) {
      const { editor, surface } = await open(body(INLINE_PICTURE));
      const paragraphId = surface.session.paragraphIds()[0]!;
      const at = { paragraphId, offset: 'Alpha head'.length };
      if (lane === 'paste') selectFirstDrawing(editor);
      // A host write selects the drawing, as a drop moves the caret to its point. The frame
      // shows, but no reader selected the drawing, so the new picture goes in before it.
      else surface.setSelection({ anchor: at, head: at });
      expect(editor.snapshot().image).not.toBeNull();
      expect(selectedDrawingOverlayTargetOf(surface)).not.toBeNull();
      const point =
        lane === 'drop'
          ? capturePointPosition(surface, at)
          : imageFilePastePlan(editor, pasteEvent({ file: true }).clipboardData)!.at!;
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
      expect(names.includes('Photo')).toBe(lane !== 'paste');
      expect(bodyText(editor)[0]).toBe(
        lane === 'paste' ? `Alpha head${OBJ}Alpha tail.` : `Alpha head${OBJ}${OBJ}Alpha tail.`
      );
      editor.destroy();
    }
  });
});

/** The inline drawings of a paragraph, in order. */
function drawingIdsOf(surface: DocxEditorInstance['surface'] & object, paragraphId: string) {
  return paragraphLinesFor(surface.layout(), paragraphId).flatMap(({ line }) =>
    (line.drawings ?? []).map((drawing) => drawing.drawingNodeId)
  );
}

describe('a text caret after an inline picture, with no picture selected', () => {
  /** Put a text caret just after the picture with the arrow keys, as a reader does. */
  async function caretAfterPicture() {
    const opened = await open(body(INLINE_PICTURE));
    const { container, editor, surface } = opened;
    const paragraphId = surface.session.paragraphIds()[0]!;
    // Inside `head`, where no drawing is; then two caret steps go past the picture.
    const inText = { paragraphId, offset: 'Alpha hea'.length };
    surface.setSelection({ anchor: inText, head: inText });
    const pages = container.querySelector<HTMLElement>('.docx-pages')!;
    for (let step = 0; step < 2; step += 1) {
      pages.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
      );
    }
    expect(surface.state().selection.head).toEqual({
      paragraphId,
      offset: 'Alpha head'.length + 1,
    });
    // No picture is selected: no frame shows, and the snapshot reports no image.
    expect(surface.drawingSelectionIntent().kind).toBe('none');
    expect(selectedDrawingOverlayTargetOf(surface)).toBeNull();
    expect(editor.snapshot().image).toBeNull();
    return opened;
  }

  test('pasted text and typed text go after the picture, and the picture stays', async () => {
    const { editor, surface } = await caretAfterPicture();
    expect(editor.exec({ type: 'paste', text: 'ZULU' })).toMatchObject({ ok: true });
    surface.type('q');
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}ZULUqAlpha tail.`);
    expect(drawingNames(await saved(editor))).toEqual(['Photo']);
  });

  test('an inserted or pasted picture goes after the picture, and the picture stays', async () => {
    for (const lane of ['insert', 'paste'] as const) {
      const { editor } = await caretAfterPicture();
      const at =
        lane === 'paste'
          ? imageFilePastePlan(editor, pasteEvent({ file: true }).clipboardData)?.at
          : undefined;
      const result = await editor.executeImageCommand({
        type: 'insertImage',
        ...(at ? { at } : {}),
        data: PNG,
        mime: 'image/png',
        widthPoints: 10,
        heightPoints: 10,
      });
      expect(result).toMatchObject({ ok: true, changed: true });
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}${OBJ}Alpha tail.`);
      expect(drawingNames(await saved(editor))).toContain('Photo');
      editor.destroy();
    }
  });

  test('a picture that cannot be selected shows no frame, and paste leaves it', async () => {
    const locked = INLINE_PICTURE.replace(
      '<wp:docPr id="9" name="Photo"/>',
      '<wp:docPr id="9" name="Photo"/>' +
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks noSelect="1"/></wp:cNvGraphicFramePr>'
    );
    const { editor, surface } = await open(body(locked));
    const paragraphId = surface.session.paragraphIds()[0]!;
    const id = drawingIdsOf(surface, paragraphId)[0]!;
    // Even a named selection: the drawing refuses selection, so no frame shows.
    surface.selectDrawing(id, paragraphId);
    expect(selectedDrawingOverlayTargetOf(surface)).toBeNull();
    expect(editor.exec({ type: 'paste', text: 'ZULU' })).toMatchObject({ ok: true });
    expect(drawingNames(await saved(editor))).toEqual(['Photo']);
  });

  test('an undo that puts the caret back after a picture selects nothing to replace', async () => {
    const { editor, surface } = await caretAfterPicture();
    surface.type('X');
    // A host write elsewhere, then an undo from chrome, with no key or press in the pages.
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 1 }, head: { paragraphId, offset: 1 } });
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(editor.exec({ type: 'paste', text: 'ZULU' })).toMatchObject({ ok: true });
    expect(drawingNames(await saved(editor))).toEqual(['Photo']);
    expect(bodyText(editor)[0]).toContain('ZULU');
  });
});
