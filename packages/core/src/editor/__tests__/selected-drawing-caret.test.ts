// A drawing that the reader selected (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) shows
// its selection frame and no caret, inline (`wp:inline`, CT_Inline, §20.4.2.8) or floating
// (`wp:anchor`, CT_Anchor, §20.4.2.3). The caret returns with the text selection.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { selectedDrawingOverlayTargetOf } from '../index.ts';
import {
  INLINE_PICTURE,
  PICTURE,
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

type Opened = Awaited<ReturnType<typeof open>>;

const caret = ({ container }: Opened) => container.querySelector('[data-docx-caret]');
const nativeCaret = ({ container }: Opened) =>
  container.querySelector<HTMLElement>('.docx-pages')!.style.getPropertyValue('caret-color');

/** Put the caret at `offset` of the first paragraph, as a press on its text does. */
function caretAt({ surface }: Opened, offset: number): void {
  const at = { paragraphId: surface.session.paragraphIds()[0]!, offset };
  surface.setSelection({ anchor: at, head: at });
}

const frame = ({ surface }: Opened) => selectedDrawingOverlayTargetOf(surface);

describe.each([
  ['an inline picture', INLINE_PICTURE],
  ['a floating picture', PICTURE],
  ['a floating text box', TEXT_BOX],
])('%s', (_name, drawing) => {
  test('shows no caret while it is selected, and the caret returns to the text', async () => {
    const opened = await open(body(drawing));
    caretAt(opened, 2);
    opened.editor.focus();
    expect(caret(opened)).not.toBeNull();

    selectFirstDrawing(opened.editor);
    expect(frame(opened)).not.toBeNull();
    expect(caret(opened)).toBeNull();
    // The browser's own caret at the drawing's position is hidden too.
    expect(nativeCaret(opened)).toBe('transparent');

    caretAt(opened, 2);
    expect(frame(opened)).toBeNull();
    expect(caret(opened)).not.toBeNull();
  });

  test('hides a caret that already stands at its position', async () => {
    const opened = await open(body(drawing));
    const id = selectFirstDrawing(opened.editor);
    const { head } = opened.surface.state().selection;
    caretAt(opened, 2);
    opened.editor.focus();
    // A caret that a host puts at the drawing takes typed text, so it shows.
    opened.surface.setSelection({ anchor: head, head });
    expect(caret(opened)).not.toBeNull();

    expect(opened.surface.selectDrawing(id, head.paragraphId)).toBe(true);
    expect(opened.surface.state().selection.head).toEqual(head);
    expect(caret(opened)).toBeNull();
  });
});

test('an arrow key from a selected inline picture shows the caret beside it', async () => {
  for (const command of ['left', 'right', 'lineStart'] as const) {
    const opened = await open(body(INLINE_PICTURE));
    selectFirstDrawing(opened.editor);
    opened.editor.focus();
    expect(caret(opened)).toBeNull();
    expect(opened.surface.leaveSelectedDrawing(command)).toBe(true);
    expect(frame(opened)).toBeNull();
    expect(caret(opened)).not.toBeNull();
  }
});

test('the caret stays hidden after an edit of the selected picture and its undo', async () => {
  const opened = await open(body(INLINE_PICTURE));
  selectFirstDrawing(opened.editor);
  opened.editor.focus();
  expect(opened.editor.exec({ type: 'transformImage', action: 'rotateCW' }).ok).toBe(true);
  expect(frame(opened)).not.toBeNull();
  expect(caret(opened)).toBeNull();
  expect(opened.editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(frame(opened)).not.toBeNull();
  expect(caret(opened)).toBeNull();
});

test('a deleted picture gives the caret back', async () => {
  const opened = await open(body(INLINE_PICTURE));
  selectFirstDrawing(opened.editor);
  opened.editor.focus();
  expect(opened.editor.exec({ type: 'deleteImage' }).ok).toBe(true);
  expect(frame(opened)).toBeNull();
  expect(caret(opened)).not.toBeNull();
});

test.each([
  ['inline', INLINE_PICTURE],
  ['floating', PICTURE],
])('a locked %s picture without a selection frame keeps the caret', async (_name, drawing) => {
  // a:graphicFrameLocks/@noSelect (CT_GraphicalObjectFrameLocking, §20.1.2.2.19).
  const locks = '<wp:cNvGraphicFramePr><a:graphicFrameLocks noSelect="1"/></wp:cNvGraphicFramePr>';
  const opened = await open(
    body(drawing.replace(/(<wp:cNvGraphicFramePr\/>)?<a:graphic>/, `${locks}<a:graphic>`))
  );
  const { surface } = opened;
  const page = surface.layout().pages[0]!;
  const record =
    page.anchoredDrawings?.[0] ??
    page.fragments.flatMap((fragment) =>
      'lines' in fragment ? fragment.lines.flatMap((line) => line.drawings ?? []) : []
    )[0]!;
  opened.editor.focus();
  surface.selectDrawing(record.drawingNodeId, surface.session.paragraphIds()[0]!);
  expect(frame(opened)).toBeNull();
  expect(caret(opened)).not.toBeNull();
  expect(nativeCaret(opened)).toBe('transparent');
});
