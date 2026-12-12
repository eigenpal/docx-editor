// Undo and redo in a header or a footnote keep the view on the change.
//
// - A header (`w:hdr`, CT_HdrFtr, ECMA-376 Part 1, 17.10.4) edit undone from the body leaves the
//   view where the reader has it. The body caret does not move to the start of the document.
// - An undo in an open footnote (`w:footnote`, CT_FtnEdn, 17.11.10) brings the restored
//   caret back into view, as an undo in the body does.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { bodyBlockBands } from '../surface-history-reveal.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NOTE_AT = 150;

const p = (text: string, extra = '') => `<w:p><w:r><w:t>${text}</w:t></w:r>${extra}</w:p>`;

function storyDoc(): Uint8Array {
  const reference = `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>`;
  const body = Array.from({ length: 240 }, (_, index) =>
    p(`paragraph ${index}`, index === NOTE_AT ? reference : '')
  ).join('');
  const footnotes =
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t xml:space="preserve"> Undo view note.</w:t></w:r></w:p></w:footnote>`;
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${type}.header+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${type}.footnotes+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        `<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr></w:body></w:document>`
    ),
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}" xmlns:r="${R}">${p('Header cell B')}</w:hdr>`
    ),
    'word/footnotes.xml': strToU8(`<w:footnotes xmlns:w="${W}">${footnotes}</w:footnotes>`),
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** An editor in a scroll container with stated geometry, as happy-dom reports none. */
function mount(): { editor: DocxEditorInstance; scroller: HTMLElement } {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 1_000_000, configurable: true });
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
  const editor = createDocxEditor({ container, document: storyDoc(), author: 'Writer' });
  if (!editor.surface) throw new Error('surface failed to mount');
  cleanups.push(() => {
    editor.destroy();
    scroller.remove();
  });
  return { editor, scroller };
}

const scaleOf = (editor: DocxEditorInstance) => editor.getZoom() * (96 / 72);

/** The body paragraph at `index`: the body holds only the numbered paragraphs. */
function bodyParagraph(editor: DocxEditorInstance, index: number): string {
  const id = editor.surface!.session.paragraphIds()[index];
  if (!id) throw new Error(`no paragraph ${index}`);
  return id;
}

/** The top of the body paragraph at `index`, in scroller pixels. */
function topOf(editor: DocxEditorInstance, index: number): number {
  const band = bodyBlockBands(editor.surface!.layout(), bodyParagraph(editor, index)).at(0)!;
  return Math.round(band.top * scaleOf(editor));
}

/** The page and the top of the footnote, in scroller pixels. */
function footnoteTop(editor: DocxEditorInstance): { pageIndex: number; top: number } {
  for (const page of editor.surface!.layout().pages) {
    const note = page.footnotes?.notes.find((entry) => entry.scopeId === 'footnote:1');
    if (note) return { pageIndex: page.index, top: Math.round(note.box.y * scaleOf(editor)) };
  }
  throw new Error('footnote 1 is not painted');
}

test('undo of a header edit from the body keeps the view and the body caret', () => {
  const { editor, scroller } = mount();
  const surface = editor.surface!;
  const pageIndex = footnoteTop(editor).pageIndex;
  const caret = { paragraphId: bodyParagraph(editor, NOTE_AT), offset: 3 };
  surface.setSelection({ anchor: caret, head: caret });
  editor.focus();
  expect(surface.enterHeaderFooter({ rId: 'rIdH', pageIndex })).toBe(true);
  surface.type('h');
  surface.exitHeaderFooter();
  // Two pages down, far from the start of the document.
  const viewTop = topOf(editor, NOTE_AT + 70);
  scroller.scrollTop = viewTop;
  const before = surface.state().selection;

  surface.undo();

  expect(surface.session.storyText({ kind: 'headerFooter', rId: 'rIdH' })).toBe('Header cell B');
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection).toEqual(before);
  expect(scroller.scrollTop).toBe(viewTop);
});

test('undo in an open footnote brings the footnote back into view', () => {
  const { editor, scroller } = mount();
  const surface = editor.surface!;
  expect(surface.enterNote('footnote:1')).toBe(true);
  editor.focus();
  surface.navigate('lineEnd');
  surface.type('n');
  const note = footnoteTop(editor);
  // One page up: the footnote is below the view.
  scroller.scrollTop = Math.max(0, note.top - 1600);
  expect(note.top).toBeGreaterThan(scroller.scrollTop + 600);

  surface.undo();

  expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).not.toContain(
    'note.n'
  );
  expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
  const view = { top: scroller.scrollTop, bottom: scroller.scrollTop + 600 };
  const after = footnoteTop(editor);
  expect(after.top).toBeGreaterThanOrEqual(view.top);
  expect(after.top).toBeLessThan(view.bottom);
});

test('undo in an open footnote keeps the view when the footnote is on screen', () => {
  const { editor, scroller } = mount();
  const surface = editor.surface!;
  expect(surface.enterNote('footnote:1')).toBe(true);
  editor.focus();
  surface.navigate('lineEnd');
  surface.type('n');
  const viewTop = Math.max(0, footnoteTop(editor).top - 200);
  scroller.scrollTop = viewTop;

  surface.undo();

  expect(scroller.scrollTop).toBe(viewTop);
});
