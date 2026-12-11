import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { STALE_CARET_REFUSAL, trackCommittedCaret } from '../surface-committed-caret.ts';
import type { TreeModelChange } from '../../store/index.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

// The caret a table command adopts after its commit, and typing at a caret whose paragraph is
// gone. The two-participant cases are in the collaboration tests
// (`document-table-insert-caret.test.ts`); these cover one editor.

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${cell('A1')}${cell('B1')}</w:tr></w:tbl>`;

function mount(body: string): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(`${body}<w:sectPr/>`),
  });
  editors.push(editor);
  return editor;
}

function caretIn(editor: DocxEditorInstance, paragraphId: string, offset = 0) {
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

test('insert row puts the caret in the new first cell, and typed text lands there', () => {
  const editor = mount(`${TABLE}${paragraph('End')}`);
  caretIn(editor, editor.surface!.session.paragraphIds()[0]!, 1);
  expect(editor.exec({ type: 'insertRow', where: 'below' })).toEqual({ ok: true, changed: true });
  expect(editor.exec({ type: 'insertText', text: 'New' })).toEqual({ ok: true, changed: true });
  expect(editor.surface!.session.bodyText()).toBe('A1\nB1\nNew\n\nEnd');
});

test('typing at a caret whose paragraph is gone is refused, and the document is unchanged', () => {
  const editor = mount(paragraph('Kept'));
  caretIn(editor, '/word/document.xml#new:41');
  expect(editor.exec({ type: 'insertText', text: 'Lost' })).toEqual({
    ok: false,
    code: 'notFound',
    reason: STALE_CARET_REFUSAL,
  });
  expect(editor.surface!.state().lastRejection).toBe(STALE_CARET_REFUSAL);
  // Keyboard typing takes the same lane and reports the same reason.
  editor.surface!.type('x');
  expect(editor.surface!.state().lastRejection).toBe(STALE_CARET_REFUSAL);
  expect(editor.surface!.session.bodyText()).toBe('Kept');
});

test('the tracker follows a renamed paragraph by its place under an ancestor that kept its id', () => {
  const editor = mount(TABLE);
  const session = editor.surface!.session;
  const b1 = session.paragraphIds()[1]!;
  // B1's paragraph under another id, as a collaboration install renames a node it created.
  const original = session.currentPackage();
  const json = JSON.stringify([...original.parts.entries()]).replaceAll(`"${b1}"`, '"lid:test:1"');
  const renamedPackage = { ...original, parts: new Map(JSON.parse(json)) } as typeof original;
  // A view whose only listener is the tracker, so the test publishes changes by hand.
  let listener: ((change: TreeModelChange) => void) | null = null;
  let current = original;
  const view = {
    subscribe: (next: (change: TreeModelChange) => void) => {
      listener = next;
      return () => (listener = null);
    },
    part: () => current.parts.get('/word/document.xml')!,
    currentPackage: () => current,
    storyParts: () => [current.parts.get('/word/document.xml')!],
  };
  const tracker = trackCommittedCaret(view as never);
  expect(tracker.take()).toBeNull();
  listener!({ caret: { paragraphId: b1, start: 1, end: 1 } } as TreeModelChange);
  expect(tracker.take()).toEqual({ paragraphId: b1, offset: 1 });
  current = renamedPackage;
  expect(tracker.take()).toEqual({ paragraphId: 'lid:test:1', offset: 1 });
  tracker.dispose();
  expect(listener).toBeNull();
});
