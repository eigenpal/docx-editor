// `can` answers a formatting command over a content lock before the write, and agrees with it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { ContentLockPolicy } from '../../store/package/ooxml-edit.ts';
import { countContentControlPropertyReadsForTest } from '../../store/package/content-control-nodes.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** A free paragraph, then a paragraph inside a `contentLocked` block control. */
const BODY =
  '<w:p><w:r><w:t>free text</w:t></w:r></w:p>' +
  '<w:sdt><w:sdtPr><w:tag w:val="block"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
  '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>locked text</w:t></w:r></w:p>' +
  '</w:sdtContent></w:sdt>';

/** "ab" [2,5) "PIL" "cd": an inline `contentLocked` pill. */
const PILL =
  '<w:p><w:r><w:t>ab</w:t></w:r><w:sdt><w:sdtPr><w:tag w:val="pill"/>' +
  '<w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent><w:r><w:t>PIL</w:t></w:r>' +
  '</w:sdtContent></w:sdt><w:r><w:t>cd</w:t></w:r></w:p>';

function mount(
  contentLockPolicy?: ContentLockPolicy,
  body = BODY,
  extra: { readonly mode?: 'suggesting'; readonly author?: string } = {}
): DocxEditorInstance {
  const bytes = zipSync({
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
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: bytes,
    ...(contentLockPolicy ? { contentLockPolicy } : {}),
    ...extra,
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

const at = (editor: DocxEditorInstance, index: number, offset: number) => ({
  paragraphId: editor.surface!.session.paragraphIds()[index]!,
  offset,
});

test('a range that ends at the start of a locked paragraph formats the free text', () => {
  const editor = mount();
  editor.surface!.setSelection({ anchor: at(editor, 0, 0), head: at(editor, 1, 0) });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' })).toEqual({ ok: true, changed: true });
  editor.destroy();
});

test('a range into the locked paragraph is refused before the write', () => {
  const editor = mount();
  editor.surface!.setSelection({ anchor: at(editor, 0, 0), head: at(editor, 1, 3) });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({
    ok: false,
    code: 'locked',
  });
  editor.destroy();
});

test('the eraser at a caret in a locked paragraph is refused before the write', () => {
  const editor = mount();
  const caret = at(editor, 1, 2);
  editor.surface!.setSelection({ anchor: caret, head: caret });
  expect(editor.can({ type: 'clearFormatting' })).toMatchObject({ ok: false, code: 'locked' });
  // Typing is refused here too, so arming a run format for it is refused as well.
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({ ok: false });
  editor.destroy();
});

test('the formatting policy lets run formats through, but not the paragraph eraser', () => {
  const editor = mount({ allowFormattingInLockedContent: true });
  editor.surface!.setSelection({ anchor: at(editor, 1, 0), head: at(editor, 1, 6) });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  expect(editor.can({ type: 'clearFormatting' })).toMatchObject({ ok: false, code: 'locked' });
  editor.destroy();
});

test('a caret inside a locked pill refuses run formats; a caret at its edge does not', () => {
  const editor = mount(undefined, PILL);
  const inside = at(editor, 0, 3);
  editor.surface!.setSelection({ anchor: inside, head: inside });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({ ok: false });
  const edge = at(editor, 0, 5);
  editor.surface!.setSelection({ anchor: edge, head: edge });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  editor.destroy();
});

test('the formatting policy does not arm a format at a caret inside a locked pill', () => {
  const editor = mount({ allowFormattingInLockedContent: true }, PILL);
  const inside = at(editor, 0, 3);
  editor.surface!.setSelection({ anchor: inside, head: inside });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({ ok: false });
  editor.surface!.setSelection({ anchor: at(editor, 0, 0), head: at(editor, 0, 7) });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  editor.destroy();
});

test('in suggesting mode the formatting policy does not pass a tracked restyle', () => {
  const editor = mount({ allowFormattingInLockedContent: true }, PILL, { author: 'Reviewer' });
  editor.surface!.setEditingMode('suggest');
  expect(editor.surface!.editingMode()).toBe('suggest');
  editor.surface!.setSelection({ anchor: at(editor, 0, 0), head: at(editor, 0, 7) });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({
    ok: false,
    code: 'locked',
  });
  editor.destroy();
});

test('the story lock answer follows the revision: removing the only lock frees, undo locks', () => {
  // The story-wide answers are cached per tree revision; a stale one would keep refusing.
  const editor = mount(undefined, PILL);
  const range = { anchor: at(editor, 0, 0), head: at(editor, 0, 7) };
  editor.surface!.setSelection(range);
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({ ok: false });
  // `contentLocked` lets the control go whole (ST_Lock, §17.18.49).
  editor.surface!.setSelection({ anchor: at(editor, 0, 2), head: at(editor, 0, 5) });
  expect(editor.exec({ type: 'deleteText' })).toMatchObject({ ok: true });
  editor.surface!.setSelection({ anchor: at(editor, 0, 0), head: at(editor, 0, 4) });
  expect(editor.can({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
  editor.surface!.setSelection(range);
  expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({ ok: false });
  editor.destroy();
});

test('a whole-document selection reads each control once, not once per paragraph', () => {
  // Many plain paragraphs, then many locked inline controls: the old per-paragraph story scan
  // read every control's properties for every selected paragraph.
  const plain = '<w:p><w:r><w:t>plain text</w:t></w:r></w:p>'.repeat(200);
  const editor = mount(undefined, plain + PILL.repeat(50));
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[ids.length - 1]!, offset: 7 },
  });
  const reads = countContentControlPropertyReadsForTest(() => {
    expect(editor.can({ type: 'toggleMark', mark: 'bold' })).toMatchObject({ ok: false });
  });
  // The locked paragraphs each read their own control; the story facts read each control once.
  expect(reads).toBeLessThan(250 * 2);
  editor.destroy();
});

test('typing outside controls reuses their lock and binding properties', () => {
  const editor = mount(undefined, '<w:p><w:r><w:t>edit</w:t></w:r></w:p>' + PILL.repeat(80));
  try {
    const [paragraphId] = editor.surface!.session.paragraphIds();
    const position = { paragraphId: paragraphId!, offset: 1 };
    editor.surface!.setSelection({ anchor: position, head: position });
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    const reads = countContentControlPropertyReadsForTest(() => {
      expect(editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
      expect(editor.can({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    });
    expect(reads).toBeLessThan(10);
  } finally {
    editor.destroy();
  }
});
