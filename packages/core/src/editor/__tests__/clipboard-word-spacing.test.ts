// Spacing when whole words move through the clipboard (`clipboard-word-spacing.ts`). The cut
// and the paste change ordinary spaces only in literal text runs (`w:t`, CT_Text, ECMA-376
// Part 1 §17.3.3.31). A partial-word cut, a plain-text paste, and a paragraph with a field
// keep the exact selected text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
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

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (text: string) => `<w:p>${run(text)}</w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;

const mounted: Array<{ editor: DocxEditorInstance; container: HTMLElement }> = [];
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function mount(body: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  if (!editor.surface) throw new Error('surface failed to mount');
  mounted.push({ editor, container });
  return editor;
}

function paragraphWith(editor: DocxEditorInstance, text: string): string {
  const { session } = editor.surface!;
  const id = session.paragraphIds().find((pid) => paragraphTextOf(session.part(), pid) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

function textOf(editor: DocxEditorInstance, paragraphId: string): string {
  return paragraphTextOf(editor.surface!.session.part(), paragraphId);
}

function select(editor: DocxEditorInstance, paragraphId: string, start: number, end = start) {
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

/** Dispatch one clipboard event on the pages over an in-memory transfer. */
function clipboardEvent(
  editor: DocxEditorInstance,
  type: 'cut' | 'paste',
  data = new Map<string, string>()
): Map<string, string> {
  const pages = mounted
    .find((entry) => entry.editor === editor)!
    .container.querySelector<HTMLElement>('.docx-pages')!;
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      setData: (kind: string, value: string) => data.set(kind, value),
      getData: (kind: string) => data.get(kind) ?? '',
      get types() {
        return [...data.keys()];
      },
      items: [] as unknown[],
    },
  });
  pages.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return data;
}

/** Cut `[start, end)` of `text`, then paste the cut at the end of the same paragraph. */
function moveToEnd(editor: DocxEditorInstance, text: string, start: number, end: number) {
  const id = paragraphWith(editor, text);
  select(editor, id, start, end);
  const cut = clipboardEvent(editor, 'cut');
  const afterCut = textOf(editor, id);
  select(editor, id, afterCut.length);
  clipboardEvent(editor, 'paste', cut);
  return { id, cut, afterCut, afterPaste: textOf(editor, id) };
}

test('a whole word cut and pasted at a sentence end keeps one space on each side', () => {
  const editor = mount(p('Body red green blue.'));
  const moved = moveToEnd(editor, 'Body red green blue.', 9, 14);
  expect(moved.cut.get('text/plain')).toBe('green');
  expect(moved.afterCut).toBe('Body red blue.');
  expect(moved.afterPaste).toBe('Body red blue. green');
  // The paste and its space are one undo step, and the cut is another.
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(textOf(editor, moved.id)).toBe('Body red blue.');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(textOf(editor, moved.id)).toBe('Body red green blue.');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(textOf(editor, moved.id)).toBe('Body red blue. green');
});

test('a whole word before a comma leaves the comma beside the previous word', () => {
  const editor = mount(p('Body red green, blue.'));
  const id = paragraphWith(editor, 'Body red green, blue.');
  select(editor, id, 9, 14);
  clipboardEvent(editor, 'cut');
  expect(textOf(editor, id)).toBe('Body red, blue.');
});

test('a partial word cut and paste keeps the exact text', () => {
  const editor = mount(p('Body red green blue.'));
  const moved = moveToEnd(editor, 'Body red green blue.', 9, 12);
  expect(moved.afterCut).toBe('Body red en blue.');
  expect(moved.afterPaste).toBe('Body red en blue.gre');
});

test('a plain-text paste of a word cut inserts the exact clipboard text', () => {
  const editor = mount(p('Body red green blue.'));
  const id = paragraphWith(editor, 'Body red green blue.');
  select(editor, id, 9, 14);
  const cut = clipboardEvent(editor, 'cut');
  expect(textOf(editor, id)).toBe('Body red blue.');
  select(editor, id, 'Body red blue.'.length);
  clipboardEvent(editor, 'paste', new Map([['text/plain', cut.get('text/plain')!]]));
  expect(textOf(editor, id)).toBe('Body red blue.green');
});

test('a whole word moves with spacing inside a table cell', () => {
  const editor = mount(
    `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell('Cell red green blue.')}</w:tr></w:tbl>${p('')}`
  );
  const moved = moveToEnd(editor, 'Cell red green blue.', 9, 14);
  expect(moved.afterCut).toBe('Cell red blue.');
  expect(moved.afterPaste).toBe('Cell red blue. green');
});

test('a paragraph with a field keeps exact offsets on cut', () => {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const editor = mount(`<w:p>${run('Body red green blue. ')}${field}</w:p>`);
  const id = editor.surface!.session.paragraphIds()[0]!;
  const before = textOf(editor, id);
  expect(before.startsWith('Body red green blue. ')).toBe(true);
  select(editor, id, 9, 14);
  clipboardEvent(editor, 'cut');
  expect(textOf(editor, id).startsWith('Body red  blue. ')).toBe(true);
});
