// Typed text on a selected drawing. An inline drawing (`wp:inline`, ECMA-376 Part 1 §20.4.2.8)
// holds one position of its paragraph, so typed text replaces it as it replaces selected text.
// A shape that holds text (`w:txbxContent`, §20.4.2.38) takes the text instead. A floating
// picture (`wp:anchor`, §20.4.2.3) and a read-only document keep the key.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import {
  leaveDrawingByOverlayKey,
  overlayTakesPageKeys,
  type DrawingOverlayKeys,
} from '../drawing-overlay-keys.ts';
import { drawingTypingKey } from '../drawing-typing-key.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { GROUP, SHAPE_URI, p, saved, text } from './shape-selection-fixture.ts';
import {
  BOX_TEXT,
  INLINE_PICTURE,
  OBJ,
  PICTURE,
  TEXT_BOX,
  body,
  bodyText,
  boxShape,
  boxText,
  editors,
  open,
  selectFirstDrawing,
} from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

/** An inline text box: a shape with a text story, in line with the text. */
const INLINE_TEXT_BOX =
  '<w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="762000"/>' +
  `<wp:docPr id="9" name="Box"/><a:graphic><a:graphicData uri="${SHAPE_URI}">` +
  `${boxShape(BOX_TEXT)}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const keys = (key: string, init: Partial<DrawingOverlayKeys> = {}): DrawingOverlayKeys => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...init,
});

type Opened = Awaited<ReturnType<typeof open>>;

function pages(opened: Opened): HTMLElement {
  return opened.container.querySelector<HTMLElement>('.docx-pages')!;
}

describe('a typed character on the overlay of a selected inline picture', () => {
  test('replaces the picture, and one undo restores it', async () => {
    const { editor } = await open(body(INLINE_PICTURE));
    selectFirstDrawing(editor);
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
    expect(bodyText(editor)[0]).toBe('Alpha headxAlpha tail.');
    expect(editor.snapshot().image).toBeNull();
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe('Alpha headxAlpha tail.');
  });

  test('in suggesting mode proposes the picture deletion and the character', async () => {
    const { editor } = await open(body(INLINE_PICTURE), 'suggest');
    selectFirstDrawing(editor);
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
    const xml = await saved(editor);
    expect(xml).toMatch(/<w:del [^>]*>(?:(?!<\/w:del>).)*<w:drawing/s);
    expect(xml).toMatch(/<w:ins [^>]*>(?:(?!<\/w:ins>).)*<w:t[^>]*>x</s);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(await saved(editor)).not.toContain('<w:del ');
  });

  test('is ignored in a read-only document', async () => {
    const { editor } = await open(body(INLINE_PICTURE));
    editor.surface!.setEditingMode('view');
    selectFirstDrawing(editor);
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('unhandled');
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
  });

  test('refused by a locked content control keeps the picture selected', async () => {
    const locked =
      '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
      text('Alpha head') +
      INLINE_PICTURE +
      '</w:sdtContent></w:sdt>';
    const { editor } = await open(p(locked + text('Alpha tail.')));
    const picture = selectFirstDrawing(editor);
    const before = await saved(editor);
    leaveDrawingByOverlayKey(editor, keys('x'));
    expect(await saved(editor)).toBe(before);
    expect(editor.snapshot().image?.id).toBe(picture);
  });

  test('a composition key gives the picture to the text, which composes over it', async () => {
    for (const init of [
      keys('Process'),
      keys('a', { keyCode: 229 }),
      keys('Dead'),
      keys('a', { isComposing: true }),
    ]) {
      const opened = await open(body(INLINE_PICTURE));
      const { editor, surface } = opened;
      selectFirstDrawing(editor);
      expect(leaveDrawingByOverlayKey(editor, init)).toBe('composing');
      // Nothing changes yet. The text has the keyboard, with the picture selected as text.
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
      expect(document.activeElement).toBe(pages(opened));
      const { anchor, head } = surface.state().selection;
      expect([anchor.offset, head.offset]).toEqual([10, 11]);
      // The committed composition replaces the picture in one undo step. The browser leaves
      // the picture's element where it composes, so the commit goes through typing.
      const layer = pages(opened);
      layer.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      const end = new CompositionEvent('compositionend', { bubbles: true });
      // The test DOM drops `data` from the event's init.
      Object.defineProperty(end, 'data', { value: 'ä' });
      layer.dispatchEvent(end);
      expect(bodyText(editor)[0]).toBe('Alpha headäAlpha tail.');
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
      editor.destroy();
    }
  });
});

describe('a typed character on the overlay of other drawings', () => {
  test('a floating picture keeps the key, and the document does not change', async () => {
    const { editor } = await open(body(PICTURE));
    const picture = selectFirstDrawing(editor);
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('unhandled');
    expect(leaveDrawingByOverlayKey(editor, keys('Process'))).toBe('unhandled');
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    expect(editor.snapshot().image?.id).toBe(picture);
  });

  for (const [name, drawing] of [
    ['floating', TEXT_BOX],
    ['inline', INLINE_TEXT_BOX],
  ] as const) {
    test(`${name === 'inline' ? 'an' : 'a'} ${name} text box takes the character as its text, and undo restores it`, async () => {
      const { editor } = await open(body(drawing));
      selectFirstDrawing(editor);
      expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
      expect(boxText(editor)).toEqual(['x']);
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(boxText(editor)).toEqual(['Box one.', 'Box two.']);
      expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
      // The caret stays in the box, so the next character goes on there.
      editor.surface!.type('y');
      expect(boxText(editor)).toEqual(['xy']);
    });
  }
});

describe('a typed character on the pages with an inline picture selected', () => {
  const keydown = (init: KeyboardEventInit) =>
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });

  test('selects the picture as text, so the character replaces it', async () => {
    const opened = await open(body(INLINE_PICTURE));
    const { editor, surface } = opened;
    selectFirstDrawing(editor);
    const event = keydown({ key: 'x' });
    pages(opened).dispatchEvent(event);
    const { anchor, head } = surface.state().selection;
    expect([anchor.offset, head.offset]).toEqual([10, 11]);
    expect(surface.drawingSelectionIntent().kind).toBe('none');
  });

  test('Enter replaces the picture with a paragraph break', async () => {
    const opened = await open(body(INLINE_PICTURE));
    const { editor, surface } = opened;
    selectFirstDrawing(editor);
    pages(opened).dispatchEvent(keydown({ key: 'Enter' }));
    expect(bodyText(editor).slice(0, 2)).toEqual(['Alpha head', 'Alpha tail.']);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    expect(surface.state().selection.head.paragraphId).toBe(surface.session.paragraphIds()[0]);
  });

  test('Enter on a shape selected inside an inline group keeps the group', async () => {
    const graphic = GROUP.slice(GROUP.indexOf('<a:graphic>'), GROUP.indexOf('</a:graphic>') + 12);
    const inlineGroup =
      '<w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="508000"/>' +
      `<wp:docPr id="3" name="Group"/>${graphic}</wp:inline></w:drawing></w:r>`;
    const opened = await open(body(inlineGroup));
    const { editor, surface } = opened;
    const group = selectFirstDrawing(editor);
    const shape = (findNode(surface.session.part(), group) as { children: OoxmlNode[] }).children;
    const shapes: string[] = [];
    const visit = (node: OoxmlNode) => {
      if (node.kind === 'textValue') return;
      if ((node as { localName?: string }).localName === 'wsp') shapes.push(node.id);
      node.children.forEach(visit);
    };
    shape.forEach(visit);
    expect(surface.selectDrawingMember(shapes[0]!)).toBe(true);
    pages(opened).dispatchEvent(keydown({ key: 'Enter' }));
    expect(findNode(surface.session.part(), group)).not.toBeNull();
  });

  test('a floating picture swallows the character', async () => {
    const opened = await open(body(PICTURE));
    selectFirstDrawing(opened.editor);
    const event = keydown({ key: 'x' });
    pages(opened).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(bodyText(opened.editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
  });
});

describe('drawingTypingKey', () => {
  test('reads characters, compositions, and keys that type nothing', () => {
    expect(drawingTypingKey(keys('x'), false)).toBe('character');
    expect(drawingTypingKey(keys('Process'), false)).toBe('composition');
    expect(drawingTypingKey(keys('Dead'), true)).toBe('composition');
    expect(drawingTypingKey(keys('Enter'), false)).toBeNull();
    expect(drawingTypingKey(keys('z', { ctrlKey: true }), false)).toBeNull();
    expect(drawingTypingKey(keys('z', { metaKey: true }), true)).toBeNull();
    // AltGr reports Ctrl and Alt together, and types what it composes.
    const altGraph = { ctrlKey: true, altKey: true, getModifierState: () => true };
    expect(drawingTypingKey(keys('ł', { ...altGraph, code: 'KeyL' }), false)).toBe('character');
    // Ctrl+Alt with no AltGr, or on a key AltGr composes nothing with, is an accelerator.
    expect(drawingTypingKey(keys('f', { ...altGraph, code: 'KeyF' }), false)).toBeNull();
    expect(drawingTypingKey(keys('f', { ctrlKey: true, altKey: true }), false)).toBeNull();
    // Alt alone is an accelerator outside Apple platforms; Option composes on them.
    expect(drawingTypingKey(keys('f', { altKey: true }), false)).toBeNull();
    expect(drawingTypingKey(keys('ƒ', { altKey: true }), true)).toBe('character');
  });
});

describe('overlayTakesPageKeys', () => {
  test('is true for a selected drawing and false for a caret in text or a text box', async () => {
    const { editor, surface } = await open(body(TEXT_BOX));
    const paragraphId = surface.session.paragraphIds()[1]!;
    surface.setSelection({ anchor: { paragraphId, offset: 1 }, head: { paragraphId, offset: 1 } });
    expect(overlayTakesPageKeys(editor)).toBe(false);
    selectFirstDrawing(editor);
    expect(overlayTakesPageKeys(editor)).toBe(true);
    // Typing opens the box with its text selected: its keys belong to the text now.
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
    expect(surface.activeScope().kind).toBe('frame');
    expect(overlayTakesPageKeys(editor)).toBe(false);
  });
});
