// Typed text on a selected drawing. A selected picture is an object: an inline one
// (`wp:inline`, ECMA-376 Part 1 §20.4.2.8) or a floating one (`wp:anchor`, §20.4.2.3) ignores
// a typed character, Enter, and a composition, and stays selected. A shape that holds text
// (`w:txbxContent`, §20.4.2.38) takes the text after its own text. A read-only document keeps
// the key.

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
import { GROUP, SHAPE_URI, saved } from './shape-selection-fixture.ts';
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

/** Run one composition on the pages that commits `data`, where the input method writes it. */
async function compose(opened: Opened, data: string): Promise<void> {
  const layer = pages(opened);
  layer.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
  // The input method writes its text into the painted page at the caret, after `head`.
  const run = [...layer.querySelectorAll<HTMLElement>('[data-start="6"]')][0]!;
  const node = run.firstChild as Text;
  node.data += data;
  document.getSelection()!.setBaseAndExtent(node, node.data.length, node, node.data.length);
  layer.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data })
  );
  const end = new CompositionEvent('compositionend', { bubbles: true });
  // The test DOM drops `data` from the event's init.
  Object.defineProperty(end, 'data', { value: data });
  layer.dispatchEvent(end);
  // A composed insertion commits on the first task after the next frame.
  await new Promise((done) => requestAnimationFrame(() => done(undefined)));
  for (let index = 0; index < 3; index += 1) await new Promise((done) => setTimeout(done, 0));
}

/** The paragraph id and length of the last paragraph of the open text box. */
function boxEnd(opened: Opened): { paragraphId: string; offset: number } {
  const { anchor, head } = opened.surface.state().selection;
  expect(anchor).toEqual(head);
  return head;
}

describe('a typed character on the overlay of a selected inline picture', () => {
  test('does nothing, and the picture stays selected', async () => {
    for (const mode of ['edit', 'suggest'] as const) {
      const { editor } = await open(body(INLINE_PICTURE), mode);
      const picture = selectFirstDrawing(editor);
      const before = await saved(editor);
      expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
      expect(await saved(editor)).toBe(before);
      expect(editor.snapshot().image?.id).toBe(picture);
      editor.destroy();
    }
  });

  test('is unhandled in a read-only document', async () => {
    const { editor } = await open(body(INLINE_PICTURE));
    editor.surface!.setEditingMode('view');
    selectFirstDrawing(editor);
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('unhandled');
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
  });

  test('a composition leaves the document as it is, and the picture stays selected', async () => {
    for (const init of [
      keys('Process'),
      keys('a', { keyCode: 229 }),
      keys('Dead'),
      keys('a', { isComposing: true }),
    ]) {
      const opened = await open(body(INLINE_PICTURE));
      const { editor } = opened;
      const picture = selectFirstDrawing(editor);
      expect(leaveDrawingByOverlayKey(editor, init)).toBe('composing');
      expect(document.activeElement).toBe(pages(opened));
      await compose(opened, 'ä');
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
      expect(editor.snapshot().image?.id).toBe(picture);
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: false });
      editor.destroy();
    }
  });
});

describe('a typed character on the overlay of other drawings', () => {
  test('a floating picture ignores the key, and the document does not change', async () => {
    const { editor } = await open(body(PICTURE));
    const picture = selectFirstDrawing(editor);
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
    expect(leaveDrawingByOverlayKey(editor, keys('Process'))).toBe('composing');
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    expect(editor.snapshot().image?.id).toBe(picture);
  });

  for (const [name, drawing] of [
    ['floating', TEXT_BOX],
    ['inline', INLINE_TEXT_BOX],
  ] as const) {
    test(`${name === 'inline' ? 'an' : 'a'} ${name} text box takes the character after its text, and undo removes it`, async () => {
      const { editor } = await open(body(drawing));
      selectFirstDrawing(editor);
      expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
      expect(boxText(editor)).toEqual(['Box one.', 'Box two.x']);
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
      expect(boxText(editor)).toEqual(['Box one.', 'Box two.']);
      expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
      // The caret stays in the box, so the next character goes on there.
      editor.surface!.type('y');
      expect(boxText(editor)).toEqual(['Box one.', 'Box two.xy']);
    });
  }

  test('a composition key opens a text box with the caret after its text', async () => {
    const opened = await open(body(INLINE_TEXT_BOX));
    selectFirstDrawing(opened.editor);
    expect(leaveDrawingByOverlayKey(opened.editor, keys('Process'))).toBe('composing');
    expect(opened.surface.activeScope().kind).toBe('frame');
    expect(boxEnd(opened).offset).toBe('Box two.'.length);
    expect(document.activeElement).toBe(pages(opened));
  });
});

describe('a typed character on the pages with a drawing selected', () => {
  const keydown = (init: KeyboardEventInit) =>
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });

  for (const [name, drawing] of [
    ['an inline', INLINE_PICTURE],
    ['a floating', PICTURE],
  ] as const) {
    test(`${name} picture keeps cancelled composition outside the page`, async () => {
      const opened = await open(body(drawing));
      const layer = pages(opened);
      const picture = selectFirstDrawing(opened.editor);
      layer.focus();
      const page = layer.querySelector('.docx-page')!;
      const before = page.textContent;
      layer.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      const selection = document.getSelection()!;
      const node = selection.focusNode as Text;
      expect(layer.contains(node)).toBe(true);
      node.insertData(selection.focusOffset, '가');
      layer.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText' })
      );
      opened.surface.setSelection(opened.surface.state().selection);
      expect(selection.focusNode === node).toBe(true);
      opened.surface.setShowParagraphMarks(true);
      expect(layer.contains(node)).toBe(true);
      expect(selection.focusNode === node).toBe(true);
      expect(page.textContent).toBe(before);
      layer.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      expect(layer.contains(node)).toBe(false);
      expect(opened.editor.snapshot().image?.id).toBe(picture);
    });

    test(`${name} picture ignores a character and Enter, and stays selected`, async () => {
      const opened = await open(body(drawing));
      const { editor, surface } = opened;
      const picture = selectFirstDrawing(editor);
      const before = surface.state().selection;
      for (const init of [
        { key: 'x' },
        { key: 'Enter' },
        { key: 'Enter', shiftKey: true },
        { key: 'Enter', ctrlKey: true },
      ]) {
        const event = keydown(init);
        pages(opened).dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      }
      // Shift+Tab moves the keyboard back, as the browser does, and the text keymap does not
      // outdent the paragraph.
      const back = keydown({ key: 'Tab', shiftKey: true });
      pages(opened).dispatchEvent(back);
      expect(back.defaultPrevented).toBe(false);
      expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
      expect(surface.state().selection).toEqual(before);
      expect(surface.drawingSelectionIntent().kind).toBe('pointer');
      expect(editor.snapshot().image?.id).toBe(picture);
    });
  }

  test('a composition on a selected inline picture commits nothing', async () => {
    const opened = await open(body(INLINE_PICTURE));
    const { editor } = opened;
    const picture = selectFirstDrawing(editor);
    pages(opened).dispatchEvent(keydown({ key: 'Process', keyCode: 229 }));
    await compose(opened, 'ä');
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
    // The text the input method painted goes too.
    expect(pages(opened).textContent).not.toContain('ä');
    expect(editor.snapshot().image?.id).toBe(picture);
    // The picture still takes its keys: Delete deletes it.
    pages(opened).dispatchEvent(keydown({ key: 'Delete' }));
    expect(bodyText(editor)[0]).toBe('Alpha headAlpha tail.');
  });

  test('a composition over a text range that holds a picture replaces the range', async () => {
    const opened = await open(body(INLINE_PICTURE));
    const { editor, surface } = opened;
    // A text selection, as Shift with an arrow key makes it, not a selected picture.
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 10 },
      head: { paragraphId, offset: 11 },
    });
    expect(surface.drawingSelectionIntent().kind).not.toBe('pointer');
    await compose(opened, 'ä');
    expect(bodyText(editor)[0]).toBe('Alpha headäAlpha tail.');
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(bodyText(editor)[0]).toBe(`Alpha head${OBJ}Alpha tail.`);
  });

  test('Enter and a character open a selected text box with the caret after its text', async () => {
    for (const key of ['Enter', 'x']) {
      const opened = await open(body(INLINE_TEXT_BOX));
      selectFirstDrawing(opened.editor);
      pages(opened).dispatchEvent(keydown({ key }));
      expect(opened.surface.activeScope().kind).toBe('frame');
      expect(boxEnd(opened).offset).toBe('Box two.'.length);
      // Enter adds no paragraph: it only enters the text.
      expect(boxText(opened.editor)).toEqual(['Box one.', 'Box two.']);
      opened.editor.destroy();
    }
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
    // Typing opens the box with the caret after its text: its keys belong to the text now.
    expect(leaveDrawingByOverlayKey(editor, keys('x'))).toBe('handled');
    expect(surface.activeScope().kind).toBe('frame');
    expect(overlayTakesPageKeys(editor)).toBe(false);
  });
});
