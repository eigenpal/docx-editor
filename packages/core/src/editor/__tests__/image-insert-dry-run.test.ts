// The `insertImage` dry run (issue 2249): it is cached per package revision, selection, mode,
// and field-result mode, so a render that asks for `image.insert` state costs nothing; it runs
// in the field-result mode of the write; and each store refusal maps to its own code. A complex
// field (`w:fldChar`, ECMA-376 Part 1, 17.16.18) owns its result.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8 } from 'fflate';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { diagnosticCodeOfRefusal } from '../diagnostic-codes.ts';
import { createT, en, localizeDisabledReason } from '@docx-editor.dev/i18n';
import { TOC_BLOCK_REFUSAL, TOC_READ_ONLY_REFUSAL } from '../surface-toc-ranges.ts';
import {
  CROWDED_PARAGRAPH_REASON,
  FIELD_RESULT_REASON,
  INSERT_BOUND_REASON,
  INSERT_FIELD_RESULT_REASON,
  INSERT_FOREIGN_REASON,
  INSERT_POSITION_REASON,
  INSERT_REFUSED_REASON,
  INSERT_TABLE_REASON,
  REPLACE_POSITION_REASON,
  STORE_REFUSALS,
  insertRefusal,
  storeRefusal,
} from '../image-byte-command-gates.ts';
import { findNode, nodeIndexTestRecorder } from '../../store/package/ooxml-edit.ts';
import { listBookmarks, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { insertImageDryRunCount } from '../../store/store/tree-package-images.ts';
import {
  COMPOSING_REASON,
  INVALID_PICTURE_REASON,
  INVALID_PREVIEW_REASON,
  STALE_INSERT_TARGET_REASON,
} from '../editor-point-target.ts';
import {
  LINKED_REASON,
  MOVE_DESTINATION_REASON,
  MOVE_SOURCE_REASON,
  OBJECT_REFUSALS,
  TRACKED_DELETION_REASON,
} from '../embedded-objects.ts';
import { PNG_B, docx, inField, open, saved } from './embedded-object-fixtures.ts';

const MODES = ['editing', 'suggesting'] as const;
const insert = {
  type: 'insertImage',
  data: PNG_B,
  mime: 'image/png',
  widthPoints: 10,
  heightPoints: 5,
  title: 'NEW',
} as const;

const caretAt = (editor: DocxEditorInstance, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
};

describe('the dry run is cached', () => {
  for (const end of ['after the table', 'in the table']) {
    test(`a long picture replacement ending ${end} agrees with the edit in either direction`, async () => {
      const paragraph = (label: string) => `<w:p><w:r><w:t>${label}</w:t></w:r></w:p>`;
      const row = `<w:tr><w:tc>${paragraph('Cell')}</w:tc></w:tr>`;
      const table =
        '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' + row.repeat(60) + '</w:tbl>';
      const paragraphs =
        paragraph('Start') + paragraph('Middle').repeat(40) + table + paragraph('End') + '<w:p/>';
      const editor = open(docx([], { paragraphs }));
      try {
        const surface = editor.surface!;
        const before = serializeOoxmlPart(surface.session.part());
        const ids = surface.session.paragraphIds();
        const anchor = { paragraphId: ids[1]!, offset: 2 };
        const head = { paragraphId: ids.at(end === 'in the table' ? -7 : -2)!, offset: 1 };
        for (const range of [
          { anchor, head },
          { anchor: head, head: anchor },
        ]) {
          surface.setSelection(range);
          const recorder = nodeIndexTestRecorder();
          const visits = recorder.completeVisits;
          expect(editor.canExecuteImageCommand(insert).ok).toBe(true);
          expect(recorder.completeVisits - visits).toBeLessThan(100);
          expect(serializeOoxmlPart(surface.session.part())).toBe(before);
          expect(await editor.executeImageCommand(insert)).toMatchObject({ ok: true });
          const xml = serializeOoxmlPart(surface.session.part());
          expect(xml).toContain('title="NEW"');
          expect(xml).not.toContain('Middle');
          expect(xml).toContain('>St<');
          expect(xml).toContain(end === 'in the table' ? '>ell<' : '>nd<');
          surface.undo();
          expect(serializeOoxmlPart(surface.session.part())).toBe(before);
        }
      } finally {
        editor.destroy();
      }
    });
  }

  test('the whole-body picture check agrees with the edit and preserves the original for undo', async () => {
    const paragraphs =
      '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Replace</w:t></w:r></w:p>' +
      '<w:bookmarkEnd w:id="1"/><w:p><w:r><w:t>this</w:t></w:r></w:p><w:p/>';
    const editor = open(docx([], { paragraphs }));
    try {
      const surface = editor.surface!;
      const before = serializeOoxmlPart(surface.session.part());
      surface.selectAll();
      expect(editor.canExecuteImageCommand(insert).ok).toBe(true);
      expect(serializeOoxmlPart(surface.session.part())).toBe(before);
      expect(await editor.executeImageCommand(insert)).toMatchObject({ ok: true });
      const xml = serializeOoxmlPart(surface.session.part());
      expect(xml).toContain('title="NEW"');
      expect(xml).not.toContain('bookmark');
      expect(xml).not.toContain('Replace');
      expect(xml).not.toContain('this');
      surface.undo();
      expect(serializeOoxmlPart(surface.session.part())).toBe(before);
    } finally {
      editor.destroy();
    }
  });
  test('Select All, the picture command check, and Backspace preserve one undo step', () => {
    // w:bookmarkStart / w:bookmarkEnd (CT_Bookmark / CT_MarkupRange,
    // ECMA-376 Part 1 §§17.13.6.2, 17.13.6.1) surround text after a large
    // w:tbl (CT_Tbl, §17.4.37). Each marker removal creates a new root.
    const row = '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr>';
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' + row.repeat(120) + '</w:tbl>';
    const bookmarks = Array.from(
      { length: 32 },
      (_, id) =>
        `<w:p><w:bookmarkStart w:id="${id}" w:name="Item${id}"/><w:r><w:t>Item</w:t></w:r><w:bookmarkEnd w:id="${id}"/></w:p>`
    ).join('');
    const editor = open(docx([], { paragraphs: table + bookmarks }));
    try {
      const surface = editor.surface!;
      const part = surface.session.part();
      const before = serializeOoxmlPart(part);
      const cellId = surface.session.paragraphIds()[1]!;
      const cell = findNode(part, cellId);
      expect(listBookmarks(part)).toHaveLength(32);
      const recorder = nodeIndexTestRecorder();
      const visits = recorder.completeVisits;
      surface.selectAll();
      expect(editor.canExecuteImageCommand(insert).ok).toBe(true);
      expect(findNode(part, cellId)).toBe(cell);
      expect(recorder.completeVisits - visits).toBeLessThan(120);
      surface.deleteBackward();
      expect(surface.session.bodyText()).toBe('');
      expect(surface.session.paragraphIds()).toHaveLength(1);
      expect(findNode(surface.session.part(), cellId)).toBeNull();
      expect(listBookmarks(surface.session.part())).toHaveLength(0);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(serializeOoxmlPart(surface.session.part())).toBe(before);
      expect(findNode(surface.session.part(), cellId)).toBe(cell);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(surface.session.bodyText()).toBe('');
    } finally {
      editor.destroy();
    }
  });

  test('a picture between two partial bookmarks keeps both after history and reopen', async () => {
    // w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
    // (CT_MarkupRange, §17.13.6.1) enclose each word.
    const paragraphs = Array.from(
      { length: 40 },
      (_, i) =>
        '<w:p><w:bookmarkStart w:id="' +
        i +
        '" w:name="Item' +
        i +
        '"/><w:r><w:t>Wind</w:t></w:r><w:bookmarkEnd w:id="' +
        i +
        '"/></w:p>'
    ).join('');
    const editor = open(docx([], { paragraphs }));
    const surface = editor.surface!;
    const names = (instance: DocxEditorInstance) =>
      listBookmarks(instance.surface!.session.part()).map((record) => record.name);
    try {
      const session = surface.session,
        ids = session.paragraphIds();
      const before = serializeOoxmlPart(session.part());
      const head = { paragraphId: ids[1]!, offset: 1 },
        anchor = { paragraphId: ids[40]!, offset: 3 };
      surface.setSelection({ head, anchor });
      expect(editor.canExecuteImageCommand(insert)).toEqual({ ok: true });
      expect(serializeOoxmlPart(session.part())).toBe(before);
      expect(await editor.executeImageCommand(insert)).toEqual({ ok: true, changed: true });
      const retained = ['Item0', 'Item39'];
      expect(names(editor)).toEqual(retained);
      expect(session.bodyText()).toBe('Before  after\nW\ufffcd');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(serializeOoxmlPart(session.part())).toBe(before);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(names(editor)).toEqual(retained);
      const reopened = open(new Uint8Array(await editor.save()));
      try {
        expect(names(reopened)).toEqual(retained);
        expect(reopened.surface!.session.bodyText()).toBe(session.bodyText());
      } finally {
        reopened.destroy();
      }
    } finally {
      editor.destroy();
    }
  });

  test('repeated state reads on an unchanged document run one dry run', () => {
    const editor = open(docx([]));
    try {
      caretAt(editor, 3);
      const before = insertImageDryRunCount();
      for (let i = 0; i < 50; i += 1) expect(editor.canExecuteImageCommand(insert).ok).toBe(true);
      expect(insertImageDryRunCount() - before).toBe(1);
      // A new selection, an edit, and a new mode each ask again.
      caretAt(editor, 4);
      editor.canExecuteImageCommand(insert);
      expect(insertImageDryRunCount() - before).toBe(2);
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      editor.canExecuteImageCommand(insert);
      expect(insertImageDryRunCount() - before).toBe(3);
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      editor.canExecuteImageCommand(insert);
      expect(insertImageDryRunCount() - before).toBe(4);
    } finally {
      editor.destroy();
    }
  });

  for (const mode of MODES) {
    test(`moving the selection in ${mode} keeps the story index after picture previews`, () => {
      const paragraphs = '<w:p><w:r><w:t>Paragraph text</w:t></w:r></w:p>'.repeat(120);
      const editor = open(docx([], { paragraphs }));
      try {
        expect(editor.setEditingMode(mode).ok).toBe(true);
        const surface = editor.surface!;
        const part = surface.session.part();
        const paragraphId = surface.session.paragraphIds()[0]!;
        const paragraph = findNode(part, paragraphId);
        const recorder = nodeIndexTestRecorder();
        const visits = recorder.completeVisits;
        const probes = insertImageDryRunCount();
        for (const offset of [2, 3, 4]) {
          surface.setSelection({
            anchor: { paragraphId, offset: 1 },
            head: { paragraphId, offset },
          });
          expect(editor.canExecuteImageCommand(insert).ok).toBe(true);
          expect(findNode(part, paragraphId)).toBe(paragraph);
        }
        expect(insertImageDryRunCount()).toBeGreaterThan(probes);
        // A scoped probe may index a paragraph. Rebuilding this story visits
        // over 480 nodes each time the head moves.
        expect(recorder.completeVisits - visits).toBeLessThan(120);
      } finally {
        editor.destroy();
      }
    });
  }

  test('state reads stay cheap on a long document', () => {
    const paragraphs = Array.from(
      { length: 3000 },
      (_, i) => `<w:p><w:r><w:t>Paragraph ${i}</w:t></w:r></w:p>`
    ).join('');
    const bytes = docx([], { paragraphs });
    const editor = open(bytes);
    try {
      caretAt(editor, 3);
      editor.canExecuteImageCommand(insert);
      const started = performance.now();
      for (let i = 0; i < 1000; i += 1) editor.canExecuteImageCommand(insert);
      // An uncached dry run validated the whole document, several milliseconds per call.
      expect(performance.now() - started).toBeLessThan(250);
    } finally {
      editor.destroy();
    }
  });
});

describe('the dry run and the write use the same field-result mode', () => {
  const editable = () =>
    open(docx([inField('DATE', '<w:t>2026</w:t>')]), { fieldResults: 'editable' });
  for (const mode of MODES) {
    // The result "2026" spans offsets 7 to 11. Its end is the field's end: the picture goes
    // after the end marker, and the text after the field stays whole. In the atomic mode the
    // same offset was three characters into " after".
    test(`${mode}: a caret at the end of an editable DATE result`, async () => {
      const editor = editable();
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        caretAt(editor, 11);
        expect(editor.canExecuteImageCommand(insert).ok).toBe(true);
        expect(await editor.executeImageCommand(insert)).toMatchObject({ ok: true });
        const xml = strFromU8((await saved(editor))['word/document.xml']!);
        const at = xml.indexOf('title="NEW"');
        expect(at).toBeGreaterThan(xml.indexOf('w:fldCharType="end"'));
        expect(at).toBeLessThan(xml.indexOf('<w:t xml:space="preserve"> after</w:t>'));
      } finally {
        editor.destroy();
      }
    });

    test(`${mode}: a caret inside an editable DATE result`, async () => {
      const editor = editable();
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        caretAt(editor, 10);
        const can = editor.canExecuteImageCommand(insert);
        expect(can).toMatchObject({ ok: false, reason: INSERT_FIELD_RESULT_REASON });
        if (can.ok) throw new Error('expected a field refusal');
        expect(await editor.executeImageCommand(insert)).toEqual(can);
      } finally {
        editor.destroy();
      }
    });
  }
});

describe('each store refusal of an insert keeps its own code', () => {
  const cases = [
    ['locked', 'locked', 'edit.protected-content'],
    ['drawing-locked', 'locked', 'edit.protected-content'],
    ['cross-cell-drawing', 'invalidArgs', 'edit.table-structure-unsupported'],
    // An unknown detail, even a prototype key, reads as a position the insert cannot take.
    ['constructor', 'invalidArgs', 'edit.indivisible-content'],
    ['unknown-paragraph', 'notFound', 'edit.stale-target'],
    ['offset-out-of-range', 'notFound', 'edit.stale-target'],
    ['not-a-picture-drawing', 'notFound', 'edit.stale-target'],
    ['bound', 'bound', 'edit.protected-content'],
    ['splits-surrogate-pair', 'invalidArgs', 'edit.indivisible-content'],
    ['invalid-range', 'invalidArgs', 'edit.indivisible-content'],
    ['field-result-unsupported', 'invalidArgs', 'edit.indivisible-content'],
  ] as const;
  for (const [detail, code, diagnostic] of cases)
    test(detail, () => {
      const refusal = insertRefusal(detail);
      expect(refusal.code).toBe(code);
      expect(diagnosticCodeOfRefusal(refusal.reason, refusal.code)).toBe(diagnostic);
    });
});

describe('the replacement reasons a host shows are translatable', () => {
  const t = createT(en);
  // `invalidArgs` and `notFound` name a caller error or a stale read, which the host's code
  // handles; every other refusal can reach a disabled control, so it has a translation.
  const shown = [...Object.values(OBJECT_REFUSALS), ...Object.values(STORE_REFUSALS)]
    .filter((refusal) => refusal.code !== 'invalidArgs' && refusal.code !== 'notFound')
    .map((refusal) => refusal.reason);
  for (const reason of new Set([
    ...shown,
    FIELD_RESULT_REASON,
    REPLACE_POSITION_REASON,
    CROWDED_PARAGRAPH_REASON,
    LINKED_REASON,
    TRACKED_DELETION_REASON,
    MOVE_SOURCE_REASON,
    MOVE_DESTINATION_REASON,
    // An image file that fails to decode reaches the insert dialog and the paste message.
    INVALID_PICTURE_REASON,
    INVALID_PREVIEW_REASON,
    COMPOSING_REASON,
  ]))
    test(reason, () => {
      const localized = localizeDisabledReason(reason, t);
      expect(localized).not.toBe(reason);
      expect(localized?.length ?? 0).toBeGreaterThan(0);
    });
});

describe('every reason the picture insert shows in the toolbar is translatable', () => {
  const t = createT(en);
  for (const reason of [
    TOC_READ_ONLY_REFUSAL,
    TOC_BLOCK_REFUSAL,
    INSERT_FOREIGN_REASON,
    INSERT_REFUSED_REASON,
    INSERT_POSITION_REASON,
    INSERT_FIELD_RESULT_REASON,
    INSERT_TABLE_REASON,
    INSERT_BOUND_REASON,
    STALE_INSERT_TARGET_REASON,
    ...['locked', 'drawing-locked', 'unknown-node'].map((detail) => insertRefusal(detail).reason),
  ])
    test(reason, () => {
      const localized = localizeDisabledReason(reason, t);
      expect(localized).not.toBe(reason);
      expect(localized?.length ?? 0).toBeGreaterThan(0);
    });
});

test('a store detail named like a prototype key maps to the default refusal', () => {
  for (const detail of ['constructor', 'toString', '__proto__'])
    expect(storeRefusal(detail)).toEqual({
      ok: false,
      code: 'unsupported',
      reason: REPLACE_POSITION_REASON,
    });
});

describe('an insert refusal never shows a store token', () => {
  test("inside a link in another author's suggestion", () => {
    const date = 'w:date="2024-01-01T00:00:00Z"';
    const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const paragraphs =
      `<w:p>${run('A ')}<w:ins w:id="7" w:author="Other" ${date}>` +
      `<w:hyperlink w:anchor="x">${run('linktext')}</w:hyperlink></w:ins>${run(' B')}</w:p>`;
    const editor = open(docx([], { paragraphs, bare: true }));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const paragraphId = editor.surface!.session.paragraphIds().at(-1)!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 5 },
        head: { paragraphId, offset: 5 },
      });
      expect(editor.canExecuteImageCommand(insert)).toEqual({
        ok: false,
        code: 'unsupported',
        reason: INSERT_FOREIGN_REASON,
      });
    } finally {
      editor.destroy();
    }
  });

  test('composition reports itself, not the caret', () => {
    expect(insertRefusal('ime-composition-active')).toEqual({
      ok: false,
      code: 'locked',
      reason: COMPOSING_REASON,
    });
  });

  test('an unknown store detail reports a sentence', () => {
    expect(insertRefusal('some-new-store-detail')).toEqual({
      ok: false,
      code: 'invalidArgs',
      reason: INSERT_REFUSED_REASON,
    });
  });
});

test('the new insert reasons have diagnostic codes that name their cause', () => {
  expect(diagnosticCodeOfRefusal(INSERT_FOREIGN_REASON)).toBe(
    'edit.tracked-foreign-revision-unsupported'
  );
  expect(diagnosticCodeOfRefusal(INSERT_REFUSED_REASON)).toBe('edit.indivisible-content');
});
