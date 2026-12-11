// The caret after a picture insert (issue 2303). An inline picture (`wp:inline`, ECMA-376
// Part 1, 20.4.2.8) is one character of its run, so typed text after an insert goes after it.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { PNG_B, docx, open } from './embedded-object-fixtures.ts';

const insert = {
  type: 'insertImage',
  data: PNG_B,
  mime: 'image/png',
  widthPoints: 10,
  heightPoints: 5,
} as const;

const firstParagraph = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds()[0]!;
const textOf = (editor: DocxEditorInstance) =>
  paragraphTextOf(editor.surface!.session.part(), firstParagraph(editor));
const caretAt = (editor: DocxEditorInstance, offset: number) => {
  const paragraphId = firstParagraph(editor);
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};

describe('the caret after an inserted picture', () => {
  for (const mode of ['editing', 'suggesting'] as const) {
    test(`${mode}: the caret is after the picture, and typed text follows it`, async () => {
      const editor = open(docx([], { bare: true, paragraphs: '' }));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        caretAt(editor, 0);
        expect((await editor.executeImageCommand(insert)).ok).toBe(true);
        const { anchor, head } = editor.surface!.state().selection;
        expect(anchor).toEqual({ paragraphId: firstParagraph(editor), offset: 1 });
        expect(head).toEqual(anchor);
        expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
        expect(textOf(editor)).toBe('￼x');
      } finally {
        editor.destroy();
      }
    });
  }

  test('a picture in the middle of text puts the caret before the next character', async () => {
    const editor = open(docx([], { paragraphs: '' }));
    try {
      caretAt(editor, 7);
      expect((await editor.executeImageCommand(insert)).ok).toBe(true);
      expect(editor.surface!.state().selection.head.offset).toBe(8);
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      expect(textOf(editor)).toBe('Before ￼x after');
    } finally {
      editor.destroy();
    }
  });

  test('a selection set during the insert stays, and the insert reports success', async () => {
    const editor = open(docx([], { paragraphs: '' }));
    try {
      caretAt(editor, 0);
      let moved = false;
      const stop = editor.surface!.session.subscribe(() => {
        if (moved) return;
        moved = true;
        caretAt(editor, 3);
      });
      const result = await editor.executeImageCommand(insert);
      stop();
      expect(result.ok).toBe(true);
      expect(editor.surface!.state().selection.head.offset).toBe(3);
      expect(textOf(editor)).toBe('￼Before  after');
    } finally {
      editor.destroy();
    }
  });

  test('a picture in front of another one leaves a text caret, not the next picture selected', async () => {
    const editor = open(docx([], { paragraphs: '' }));
    try {
      caretAt(editor, 7);
      expect((await editor.executeImageCommand(insert)).ok).toBe(true);
      caretAt(editor, 7);
      expect((await editor.executeImageCommand(insert)).ok).toBe(true);
      // Offset 8 is the anchor of the first picture: a host caret write there selects it.
      expect(editor.surface!.state().selection.head.offset).toBe(8);
      expect(editor.surface!.drawingSelectionIntent().kind).toBe('none');
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      expect(textOf(editor)).toBe('Before ￼x￼ after');
    } finally {
      editor.destroy();
    }
  });

  test('in a right-to-left paragraph, typed text follows the picture in reading order', async () => {
    const rtl = '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>שלום עולם</w:t></w:r></w:p>';
    const editor = open(docx([], { paragraphs: rtl }));
    try {
      const paragraphId = editor.surface!.session.paragraphIds()[1]!;
      const at = { paragraphId, offset: 4 };
      editor.surface!.setSelection({ anchor: at, head: at });
      expect((await editor.executeImageCommand(insert)).ok).toBe(true);
      expect(editor.surface!.state().selection.head).toEqual({ paragraphId, offset: 5 });
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('שלום￼x עולם');
    } finally {
      editor.destroy();
    }
  });

  test('undo puts the caret back where the insert started, and redo after the picture', async () => {
    const editor = open(docx([], { paragraphs: '' }));
    try {
      caretAt(editor, 7);
      expect((await editor.executeImageCommand(insert)).ok).toBe(true);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.surface!.state().selection.head.offset).toBe(7);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(editor.surface!.state().selection.head.offset).toBe(8);
      expect(editor.surface!.drawingSelectionIntent().kind).toBe('none');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.exec({ type: 'insertText', text: 'q' }).ok).toBe(true);
      expect(textOf(editor)).toBe('Before q after');
    } finally {
      editor.destroy();
    }
  });
});
