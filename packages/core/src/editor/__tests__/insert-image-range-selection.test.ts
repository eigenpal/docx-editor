import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { STALE_INSERT_TARGET_REASON } from '../editor-point-target.ts';
import { deferredDecodePort } from './image-decode-harness.ts';
import { PNG_B, decodePort, docx, drawingsOf, picture } from './embedded-object-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const insertCommand = {
  type: 'insertImage',
  data: PNG_B,
  mime: 'image/png',
  widthPoints: 10,
  heightPoints: 5,
} as const;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function mountEditor(bytes: Uint8Array, port = decodePort): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: bytes,
    imageDecodePort: port,
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

/** The body XML from the paragraph's start, which is the only paragraph of these documents. */
function paragraphXml(editor: DocxEditorInstance, paragraphId: string): string {
  expect(editor.surface!.session.paragraphIds()).toContain(paragraphId);
  return serializeOoxmlPart(editor.surface!.session.part());
}

describe('insertImage with a non-collapsed text range selection', () => {
  test('replaces a forward single-paragraph range, and one undo restores it', async () => {
    const editor = mountEditor(docx([], { paragraphs: '' }));
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 6 },
    });

    expect(editor.canExecuteImageCommand(insertCommand)).toEqual({ ok: true });
    const result = await editor.executeImageCommand(insertCommand);
    expect(result).toEqual({ ok: true, changed: true });
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('Be\uFFFC  after');
    expect(editor.surface!.state().selection).toEqual({
      anchor: { paragraphId, offset: 3 },
      head: { paragraphId, offset: 3 },
    });

    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('Before  after');
    expect(editor.surface!.state().selection).toEqual({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 6 },
    });
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('Be\uFFFC  after');
  });

  test('suggesting: strikes the range and proposes the picture after it', async () => {
    const editor = mountEditor(docx([], { paragraphs: '' }));
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 6 },
    });

    const result = await editor.executeImageCommand(insertCommand);
    expect(result).toEqual({ ok: true, changed: true });
    const xml = paragraphXml(editor, paragraphId);
    // `w:del` (17.13.5.14) keeps the struck words; `w:ins` (17.13.5.18) holds the picture.
    expect(xml).toMatch(
      /<w:del\b[^>]*w:author="Reviewer"[^>]*>.*<w:delText>fore<\/w:delText>.*<\/w:del><w:ins\b[^>]*w:author="Reviewer"[^>]*>.*<w:drawing\b/s
    );

    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(paragraphXml(editor, paragraphId)).not.toContain('<w:del');
    expect(paragraphXml(editor, paragraphId)).not.toContain('<w:drawing');
  });

  test('rejects as stale when anchor moves during async decode', async () => {
    const deferred = deferredDecodePort();
    const editor = mountEditor(docx([], { paragraphs: '' }), deferred.port);
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 6 },
    });

    const pending = editor.executeImageCommand(insertCommand);
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 6 },
    });
    deferred.release();

    const result = await pending;
    expect(result).toEqual({ ok: false, code: 'notFound', reason: STALE_INSERT_TARGET_REASON });
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('Before  after');
  });

  test('rejects as stale when only selection head changes during async decode', async () => {
    for (const nextHeadOffset of [2, 9]) {
      const deferred = deferredDecodePort();
      const editor = mountEditor(docx([], { paragraphs: '' }), deferred.port);
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 2 },
        head: { paragraphId, offset: 6 },
      });

      const pending = editor.executeImageCommand(insertCommand);
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 2 },
        head: { paragraphId, offset: nextHeadOffset },
      });
      deferred.release();

      const result = await pending;
      expect(result).toEqual({ ok: false, code: 'notFound', reason: STALE_INSERT_TARGET_REASON });
      expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('Before  after');
    }
  });

  test('rejects as stale when a collapsed caret extends into a range during async decode', async () => {
    const deferred = deferredDecodePort();
    const editor = mountEditor(docx([], { paragraphs: '' }), deferred.port);
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 2 },
    });

    const pending = editor.executeImageCommand(insertCommand);
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 2 },
      head: { paragraphId, offset: 6 },
    });
    deferred.release();

    const result = await pending;
    expect(result).toEqual({ ok: false, code: 'notFound', reason: STALE_INSERT_TARGET_REASON });
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('Before  after');
  });
});

describe('drawing-targeting commands keep collapsed drawing-selection guards', () => {
  test('replaceImage rejects when selection expands into a range during async decode', async () => {
    const deferred = deferredDecodePort();
    const editor = mountEditor(docx([picture]), deferred.port);
    const target = drawingsOf(editor)[0]!;
    expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
    const { anchor } = editor.surface!.state().selection;

    const pending = editor.executeImageCommand({
      type: 'replaceImage',
      data: PNG_B,
      mime: 'image/png',
    });
    editor.surface!.setSelection({
      anchor,
      head: { paragraphId: anchor.paragraphId, offset: anchor.offset + 2 },
    });
    deferred.release();

    const result = await pending;
    expect(result).toEqual({ ok: false, code: 'notFound', reason: 'stale drawing selection' });
  });

  test('replaceImage and setImageWrapType reject when a range is selected over a drawing', async () => {
    const editor = mountEditor(docx([picture]));
    const target = drawingsOf(editor)[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId: target.paragraphId, offset: 0 },
      head: { paragraphId: target.paragraphId, offset: 10 },
    });

    const replaceResult = await editor.executeImageCommand({
      type: 'replaceImage',
      data: PNG_B,
      mime: 'image/png',
      drawingNodeId: target.id,
    } as never);
    expect(replaceResult).toEqual({
      ok: false,
      code: 'notFound',
      reason: 'stale drawing selection',
    });

    const wrapResult = editor.exec({
      type: 'setImageWrapType',
      target: 'square',
      drawingNodeId: target.id,
    } as never);
    expect(wrapResult).toEqual({
      ok: false,
      code: 'notFound',
      reason: 'stale drawing selection',
    });
  });
});
