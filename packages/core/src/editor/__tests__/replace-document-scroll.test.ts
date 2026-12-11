// Whether an edit-mode document update moves the viewport, measured on the scroller.
//
// `replaceDocument` (and `applyUpdate` with `mode: 'edit'`, which runs it) keeps the reader's
// scroll position. It maps the caret through the change and installs it again, and that
// install followed the caret: with the pages focused, a reader who had scrolled away from the
// caret jumped back to it on every update.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { createDocumentRefresh } from '../document-refresh.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** A long document; `changed` rewrites one line far below the first screen. */
function docx(changed = false): Uint8Array {
  const body = Array.from(
    { length: 200 },
    (_, index) =>
      `<w:p><w:r><w:t>line ${index}${changed && index === 150 ? ' updated' : ''}</w:t></w:r></w:p>`
  ).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

/** An editor in a scroll container whose geometry is stated, as happy-dom reports none. */
function mount(): { editor: DocxEditorInstance; scroller: HTMLElement; dispose(): void } {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 100_000, configurable: true });
  let scrollTop = 0;
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = next;
    },
    configurable: true,
  });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    scrollTop = options.top ?? 0;
  }) as HTMLElement['scrollTo'];
  const editor = createDocxEditor({ container, document: docx() });
  if (!editor.surface) throw new Error('surface failed to mount');
  // The pages hold focus with the caret at the start, so any caret follow is free to scroll.
  editor.focus();
  return {
    editor,
    scroller,
    dispose() {
      editor.destroy();
      scroller.remove();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The reader scrolls far away from the caret, as a wheel or a scroll bar would. */
async function scrollAway(scroller: HTMLElement): Promise<number> {
  scroller.scrollTop = 5000;
  scroller.dispatchEvent(new Event('scroll'));
  await settle();
  return scroller.scrollTop;
}

describe('an edit-mode document update and the viewport', () => {
  test('replaceDocument keeps the scroll position of a focused editor', async () => {
    const { editor, scroller, dispose } = mount();
    try {
      const before = await scrollAway(scroller);
      expect(before).toBe(5000);
      const result = editor.exec({ type: 'replaceDocument', docx: docx(true) });
      expect(result).toMatchObject({ ok: true, changed: true });
      expect(scroller.scrollTop).toBe(before);
      // Deferred paints and the next repaint follow nothing either.
      await settle();
      scroller.dispatchEvent(new Event('scroll'));
      await settle();
      expect(scroller.scrollTop).toBe(before);
      // The caret is still where the reader left it, and typing goes there.
      const first = editor.surface!.session.paragraphIds()[0]!;
      expect(editor.surface!.state().selection.head).toEqual({ paragraphId: first, offset: 0 });
    } finally {
      dispose();
    }
  });

  test('applyUpdate with mode: edit keeps the scroll position of a focused editor', async () => {
    const { editor, scroller, dispose } = mount();
    try {
      const refresh = createDocumentRefresh(editor);
      const submission = await refresh.capture();
      const before = await scrollAway(scroller);
      const result = await refresh.applyUpdate({
        submission,
        sequence: 1,
        bytes: docx(true),
        mode: 'edit',
      });
      expect(result).toMatchObject({ ok: true, mode: 'edit' });
      await settle();
      expect(scroller.scrollTop).toBe(before);
    } finally {
      dispose();
    }
  });

  test('a later keystroke still brings the caret into view', async () => {
    const { editor, scroller, dispose } = mount();
    try {
      await scrollAway(scroller);
      expect(editor.exec({ type: 'replaceDocument', docx: docx(true) }).ok).toBe(true);
      editor.surface!.type('x');
      await settle();
      expect(scroller.scrollTop).toBeLessThan(5000);
    } finally {
      dispose();
    }
  });
});
