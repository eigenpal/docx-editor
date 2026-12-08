import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { STALE_INSERT_TARGET_REASON } from '../editor-point-target.ts';
import { partOfNodeId } from '../surface-scope.ts';
import { INSERT_PROMPT_REASON } from '../image-byte-command-gates.ts';
import { cellAddressAt, cellSelectionBetween } from '../../layout/semantic-cell-selection.ts';
import { deferredDecodePort } from './image-decode-harness.ts';
import { PNG_B, decodePort, docx, drawingsOf, picture, text } from './embedded-object-fixtures.ts';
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

const cell = (value: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`;
const grid =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl><w:p/>`;

function paragraphWithText(editor: DocxEditorInstance, value: string): string {
  const id = editor
    .surface!.session.paragraphIds()
    .find((candidate) => paragraphTextOf(editor.surface!.session.part(), candidate) === value);
  if (!id) throw new Error(`no paragraph ${value}`);
  return id;
}

describe('insertImage over table cells and locked content', () => {
  test('a cell rectangle replaces its first cell, as typing does, and ends the rectangle', async () => {
    const editor = mountEditor(docx([], { paragraphs: grid }));
    const surface = editor.surface!;
    const layout = surface.layout();
    const from = cellAddressAt(layout, paragraphWithText(editor, 'A1'))!;
    const to = cellAddressAt(layout, paragraphWithText(editor, 'B2'))!;
    surface.setCellSelection(cellSelectionBetween(layout, from, to));
    expect(surface.state().cellSelection).not.toBeNull();
    const first = paragraphWithText(editor, 'A1');

    expect(editor.canExecuteImageCommand(insertCommand)).toEqual({ ok: true });
    expect(await editor.executeImageCommand(insertCommand)).toEqual({ ok: true, changed: true });
    const part = surface.session.part();
    expect(paragraphTextOf(part, first)).toBe('\uFFFC');
    for (const value of ['B1', 'A2', 'B2']) expect(paragraphWithText(editor, value)).toBeTruthy();
    expect(surface.state().cellSelection).toBeNull();
    expect(surface.state().selection).toEqual({
      anchor: { paragraphId: first, offset: 1 },
      head: { paragraphId: first, offset: 1 },
    });
  });

  test('a range inside cell text is allowed when the picture lands at the end of the text', async () => {
    const editor = mountEditor(docx([], { paragraphs: grid }));
    const paragraphId = paragraphWithText(editor, 'A1');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 2 },
    });
    expect(editor.canExecuteImageCommand(insertCommand)).toEqual({ ok: true });
    expect(await editor.executeImageCommand(insertCommand)).toEqual({ ok: true, changed: true });
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('A\uFFFC');
  });

  test('the dry run and the insert agree on a range across a locked control', async () => {
    const locked =
      '<w:p><w:r><w:t>xx</w:t></w:r><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>LOCK</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t>yy</w:t></w:r></w:p>';
    const editor = mountEditor(docx([], { paragraphs: locked }));
    const paragraphId = paragraphWithText(editor, 'xxLOCKyy');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 4 },
    });
    const judged = editor.canExecuteImageCommand(insertCommand);
    const result = await editor.executeImageCommand(insertCommand);
    expect(judged.ok).toBe(false);
    expect(result.ok).toBe(false);
    if (!judged.ok && !result.ok) expect(result.reason).toBe(judged.reason);
    expect(paragraphTextOf(editor.surface!.session.part(), paragraphId)).toBe('xxLOCKyy');
  });
});

describe('insertImage over a range in other stories and prompts', () => {
  test('a range that ends in a placeholder prompt keeps the picture before the control', async () => {
    const prompt =
      '<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt></w:p>';
    const editor = mountEditor(docx([], { paragraphs: prompt }));
    const paragraphId = paragraphWithText(editor, 'A Click here');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 5 },
    });
    expect(editor.canExecuteImageCommand(insertCommand)).toEqual({ ok: true });
    expect(await editor.executeImageCommand(insertCommand)).toEqual({ ok: true, changed: true });
    const xml = serializeOoxmlPart(editor.surface!.session.part());
    const sdt = xml.slice(xml.indexOf('<w:sdt>'));
    expect(xml.indexOf('<w:drawing')).toBeLessThan(xml.indexOf('<w:sdt>'));
    expect(sdt).not.toContain('<w:drawing');
    expect(sdt).toContain('<w:showingPlcHdr/>');
  });

  test('a range that reaches into or over placeholder text is refused, and nothing changes', async () => {
    const prompt =
      '<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt>' +
      '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>';
    for (const [start, end] of [
      [4, 7],
      [5, 14],
      [2, 12],
    ] as const) {
      const editor = mountEditor(docx([], { paragraphs: prompt }));
      const paragraphId = paragraphWithText(editor, 'A Click here tail');
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: end },
      });
      const before = serializeOoxmlPart(editor.surface!.session.part());
      const judged = editor.canExecuteImageCommand(insertCommand);
      expect(judged).toEqual({ ok: false, code: 'unsupported', reason: INSERT_PROMPT_REASON });
      expect(await editor.executeImageCommand(insertCommand)).toEqual(judged);
      expect(serializeOoxmlPart(editor.surface!.session.part())).toBe(before);
    }
  });

  test('a refused range covers lock-only prompts and a prompt the range starts in', async () => {
    const sdt = (lock: string, value: string) =>
      `<w:sdt><w:sdtPr>${lock}<w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>${value}</w:t></w:r></w:sdtContent></w:sdt>`;
    const cases = [
      {
        body:
          `<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r>${sdt('<w:lock w:val="sdtLocked"/>', 'Click here')}` +
          '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>',
        from: ['A Click here tail', 4],
        to: ['A Click here tail', 14],
      },
      {
        body:
          `<w:p><w:r><w:t xml:space="preserve">one </w:t></w:r>${sdt('', 'Click')}</w:p>` +
          `<w:p><w:r><w:t xml:space="preserve">ab </w:t></w:r>${sdt('', 'Here')}</w:p>`,
        from: ['one Click', 6],
        to: ['ab Here', 5],
      },
    ] as const;
    for (const { body, from, to } of cases) {
      const editor = mountEditor(docx([], { paragraphs: body }));
      editor.surface!.setSelection({
        anchor: { paragraphId: paragraphWithText(editor, from[0]), offset: from[1] },
        head: { paragraphId: paragraphWithText(editor, to[0]), offset: to[1] },
      });
      const before = serializeOoxmlPart(editor.surface!.session.part());
      const judged = editor.canExecuteImageCommand(insertCommand);
      expect(judged).toEqual({ ok: false, code: 'unsupported', reason: INSERT_PROMPT_REASON });
      expect(await editor.executeImageCommand(insertCommand)).toEqual(judged);
      expect(serializeOoxmlPart(editor.surface!.session.part())).toBe(before);
    }
  });

  test('a range that ends where a prompt starts keeps the picture before the control', async () => {
    const prompt =
      '<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr>' +
      '<w:sdtContent><w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt></w:p>';
    const editor = mountEditor(docx([], { paragraphs: prompt }));
    const paragraphId = paragraphWithText(editor, 'A Click here');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 2 },
    });
    expect(await editor.executeImageCommand(insertCommand)).toEqual({ ok: true, changed: true });
    const xml = serializeOoxmlPart(editor.surface!.session.part());
    expect(xml.indexOf('<w:drawing')).toBeLessThan(xml.indexOf('<w:sdt>'));
    expect(xml.slice(xml.indexOf('<w:sdt>'))).not.toContain('<w:drawing');
  });

  test('a range into a prompt with locked content keeps the lock refusal', async () => {
    const prompt =
      '<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/>' +
      '<w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt>' +
      '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>';
    const editor = mountEditor(docx([], { paragraphs: prompt }));
    const paragraphId = paragraphWithText(editor, 'A Click here tail');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 4 },
      head: { paragraphId, offset: 14 },
    });
    const judged = editor.canExecuteImageCommand(insertCommand);
    expect(judged.ok).toBe(false);
    if (!judged.ok) expect(judged.reason).not.toBe(INSERT_PROMPT_REASON);
    expect(await editor.executeImageCommand(insertCommand)).toEqual(judged);
  });

  test('a range inside a block prompt that spans paragraphs is refused', async () => {
    const block =
      '<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>' +
      '<w:p><w:r><w:t>Click here</w:t></w:r></w:p><w:p><w:r><w:t>to enter</w:t></w:r></w:p>' +
      '</w:sdtContent></w:sdt>';
    const editor = mountEditor(docx([], { paragraphs: block }));
    editor.surface!.setSelection({
      anchor: { paragraphId: paragraphWithText(editor, 'Click here'), offset: 3 },
      head: { paragraphId: paragraphWithText(editor, 'to enter'), offset: 2 },
    });
    const before = serializeOoxmlPart(editor.surface!.session.part());
    const judged = editor.canExecuteImageCommand(insertCommand);
    expect(judged).toEqual({ ok: false, code: 'unsupported', reason: INSERT_PROMPT_REASON });
    expect(await editor.executeImageCommand(insertCommand)).toEqual(judged);
    expect(serializeOoxmlPart(editor.surface!.session.part())).toBe(before);
  });

  test('a range in a header is replaced, and one undo restores it', async () => {
    const editor = mountEditor(docx([], { header: [text('Header words')] }));
    const surface = editor.surface!;
    expect(surface.enterHeaderFooter({ rId: 'rHdr' })).toBe(true);
    const paragraphId = surface.state().selection.head.paragraphId;
    const headerText = () =>
      paragraphTextOf(partOfNodeId(surface.session, paragraphId)!, paragraphId);
    expect(headerText()).toBe('Header words');
    surface.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 7 },
    });
    expect(editor.canExecuteImageCommand(insertCommand)).toEqual({ ok: true });
    expect(await editor.executeImageCommand(insertCommand)).toEqual({ ok: true, changed: true });
    expect(headerText()).toBe('\uFFFCwords');
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    expect(headerText()).toBe('Header words');
  });
});
