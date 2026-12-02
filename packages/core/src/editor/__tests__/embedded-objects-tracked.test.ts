// Embedded object and picture replacement: content controls, timing, adjacent drawings, and
// refusal codes (issue 2249). A tracked swap is a `w:del` and a `w:ins` of runs (ECMA-376
// Part 1, 17.13.5.14 and 17.13.5.18).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8 } from 'fflate';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { diagnosticCodeOfRefusal } from '../diagnostic-codes.ts';
import { PICTURE_CONTROL_REASON, TRACKED_FORM_REASON } from '../embedded-objects.ts';
import {
  FIELD_RESULT_REASON,
  REPLACE_POSITION_REASON,
  REPLACE_REFUSED_REASON,
  REPLACE_STALE_REASON,
  insertRefusal,
  replaceFailure,
  storeRefusal,
} from '../image-byte-command-gates.ts';
import { TRACKED_PICTURE_REPLACE_REASON } from '../opening-editing-mode.ts';
import {
  DocxOptions,
  PNG_A,
  PNG_B,
  docx,
  drawingsOf,
  firstId,
  open,
  picture,
  replacement,
  saved,
  vmlObject,
} from './embedded-object-fixtures.ts';

describe('content controls and timing', () => {
  const inControl = (properties: string, inner: string) =>
    `</w:r><w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent><w:r>${inner}</w:r></w:sdtContent></w:sdt><w:r>`;

  test('refuses an object inside a control that locks its content', async () => {
    for (const lock of ['contentLocked', 'sdtContentLocked']) {
      const editor = open(docx([inControl(`<w:lock w:val="${lock}"/>`, vmlObject())]));
      try {
        const command = replacement({ drawingNodeId: firstId(editor) });
        const refusal = { ok: false, code: 'locked', reason: 'this content is locked' };
        expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
        expect(await editor.executeImageCommand(command)).toEqual(refusal);
        expect(editor.query({ type: 'embeddedObjects' })[0]?.preview?.size).toBe(PNG_A.byteLength);
      } finally {
        editor.destroy();
      }
    }
  });

  test('refuses a picture inside a control that locks its content, in the dry run too', async () => {
    const editor = open(docx([inControl('<w:lock w:val="contentLocked"/>', picture)]));
    try {
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      const refusal = { ok: false, code: 'locked', reason: 'this content is locked' };
      expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
      expect(await editor.executeImageCommand(command)).toEqual(refusal);
    } finally {
      editor.destroy();
    }
  });

  test('suggesting mode refuses a picture in a picture content control', async () => {
    const editor = open(docx([inControl('<w:picture/>', picture)]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 7 },
        head: { paragraphId, offset: 7 },
      });
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      expect(editor.canExecuteImageCommand(command)).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
      expect(await editor.executeImageCommand(command)).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
    } finally {
      editor.destroy();
    }
  });

  test('a group closed during the decode takes no write, and exec names the async command', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      const command = replacement({ drawingNodeId: firstId(editor) });
      expect(editor.exec(command as never)).toMatchObject({
        ok: false,
        reason: 'replaceEmbeddedObject is asynchronous; use executeImageCommand',
      });
      const group = editor.beginHistoryGroup();
      const pending = editor.executeImageCommand(command, { historyGroup: group });
      group.end();
      expect(await pending).toMatchObject({ ok: false, code: 'unsupported' });
      expect(editor.query({ type: 'embeddedObjects' })[0]?.preview?.size).toBe(PNG_A.byteLength);
    } finally {
      editor.destroy();
    }
  });
});

describe('tracked replacement beside other objects and pictures', () => {
  const objectAt = (n: number) =>
    vmlObject()
      .replaceAll('_x0000_i1025', `_x0000_i${1025 + n}`)
      .replace('_1000000001', `_100000000${n + 1}`);
  const pictureAt = (n: number) => picture.replace('wp:docPr id="9"', `wp:docPr id="${9 + n}"`);
  type Layout = { name: string; count: number; target: number; options: DocxOptions };
  const layouts: Layout[] = [
    { name: 'two, first, mid-paragraph', count: 2, target: 0, options: {} },
    { name: 'three, middle, paragraph start', count: 3, target: 1, options: { bare: true } },
    { name: 'three, first, paragraph start', count: 3, target: 0, options: { bare: true } },
    { name: 'two, last, paragraph end', count: 2, target: 1, options: { bare: true } },
    { name: 'two, first, table cell', count: 2, target: 0, options: { bare: true, table: true } },
  ];
  const decisions = ['acceptAllRevisions', 'rejectAllRevisions'] as const;

  for (const layout of layouts)
    for (const decision of decisions) {
      test(`objects: ${layout.name}, ${decision}`, async () => {
        const runs = Array.from({ length: layout.count }, (_, n) => objectAt(n));
        const editor = open(docx(runs, layout.options));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          const ids = editor.query({ type: 'embeddedObjects' }).map((o) => o.drawingNodeId);
          const command = replacement({ drawingNodeId: ids[layout.target] });
          expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
          expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
          expect(editor.exec({ type: decision }).ok).toBe(true);
          const sizes = editor.query({ type: 'embeddedObjects' }).map((o) => o.preview?.size);
          const expected = runs.map((_, n) =>
            n === layout.target && decision === 'acceptAllRevisions'
              ? PNG_B.byteLength
              : PNG_A.byteLength
          );
          expect(sizes).toEqual(expected);
        } finally {
          editor.destroy();
        }
      });

      test(`pictures: ${layout.name}, ${decision}`, async () => {
        const runs = Array.from({ length: layout.count }, (_, n) => pictureAt(n));
        const editor = open(docx(runs, layout.options));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          const root = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
          const drawings: { id: string; paragraphId: string }[] = [];
          const walk = (node: OoxmlNode, paragraphId: string) => {
            if (node.kind === 'textValue') return;
            if (node.kind === 'drawing') drawings.push({ id: node.id, paragraphId });
            for (const child of node.children)
              walk(child, node.kind === 'paragraph' ? node.id : paragraphId);
          };
          walk(root.root, '');
          const target = drawings[layout.target]!;
          expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
          const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
          expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
          expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
          expect(editor.exec({ type: decision }).ok).toBe(true);
          const main = strFromU8((await saved(editor))['word/document.xml']!);
          expect(main).not.toMatch(/<w:(ins|del) /);
          const kept = decision === 'acceptAllRevisions' ? layout.count - 1 : layout.count;
          expect(main.match(/r:embed="rPrev"/g)).toHaveLength(kept);
          expect(main.match(/<w:drawing/g)).toHaveLength(layout.count);
        } finally {
          editor.destroy();
        }
      });
    }

  for (const decision of decisions)
    test(`objects: two in a header, ${decision}`, async () => {
      const editor = open(docx([], { header: [objectAt(0), objectAt(1)] }));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
        const id = firstId(editor);
        const command = replacement({ drawingNodeId: id });
        expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
        expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
        expect(editor.exec({ type: decision }).ok).toBe(true);
        const sizes = editor.query({ type: 'embeddedObjects' }).map((o) => o.preview?.size);
        expect(sizes).toEqual([
          decision === 'acceptAllRevisions' ? PNG_B.byteLength : PNG_A.byteLength,
          PNG_A.byteLength,
        ]);
      } finally {
        editor.destroy();
      }
    });
});

describe('refusal codes', () => {
  test('store details map to stable codes and reasons, never the raw token', () => {
    expect(storeRefusal('ime-composition-active')).toEqual({
      ok: false,
      code: 'locked',
      reason: 'text is being composed; try again after it ends',
    });
    expect(storeRefusal('unknown-part')).toEqual({
      ok: false,
      code: 'notFound',
      reason: REPLACE_STALE_REASON,
    });
    for (const raw of ['invalid-range', 'cross-cell-drawing', 'not-a-drawing', undefined]) {
      expect(storeRefusal(raw)).toEqual({
        ok: false,
        code: 'unsupported',
        reason: REPLACE_POSITION_REASON,
      });
      expect(storeRefusal(raw, {}, false)).toEqual({
        ok: false,
        code: 'unsupported',
        reason: REPLACE_REFUSED_REASON,
      });
    }
  });

  test('an in-place picture replacement keeps its invalidArgs result with the store detail', () => {
    const failed = (detail: string) => ({ ok: false, reason: 'invalidArgs', detail }) as const;
    // A changed document reports `notFound`, as an insert and an object replacement do.
    expect(replaceFailure(failed('stale-package-epoch'), false)).toEqual({
      ok: false,
      code: 'notFound',
      reason: 'stale package revision',
    });
    expect(insertRefusal('stale-package-epoch')).toEqual({
      ok: false,
      code: 'notFound',
      reason: 'stale package revision',
    });
    expect(replaceFailure(failed('not-a-drawing'), false)).toEqual({
      ok: false,
      code: 'invalidArgs',
      reason: 'not-a-drawing',
    });
    expect(replaceFailure(failed('not-a-drawing'), true)).toMatchObject({
      reason: REPLACE_POSITION_REASON,
    });
    // A picture that does not decode reads the same in both modes, with a translated reason.
    for (const tracked of [false, true])
      expect(replaceFailure(failed('invalid-image'), tracked)).toEqual({
        ok: false,
        code: 'invalidArgs',
        reason: 'the picture is not a valid image of a supported type',
      });
  });

  test('every tracked replacement refusal has the tracked replacement diagnostic code', () => {
    for (const reason of [
      REPLACE_POSITION_REASON,
      FIELD_RESULT_REASON,
      TRACKED_FORM_REASON,
      PICTURE_CONTROL_REASON,
      TRACKED_PICTURE_REPLACE_REASON,
    ])
      expect(diagnosticCodeOfRefusal(reason)).toBe('edit.tracked-image-replace-unsupported');
  });
});

describe('undo and redo keep the selection on the proposed copy', () => {
  test('an object replaced by the selection', async () => {
    const editor = open(docx([vmlObject()]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const paragraphId = editor.surface!.state().selection.anchor.paragraphId;
      const atObject = { paragraphId, offset: 7 };
      editor.surface!.setSelection({ anchor: atObject, head: atObject });
      expect(await editor.executeImageCommand(replacement())).toMatchObject({ ok: true });
      const copy = editor.snapshot().embeddedObject;
      expect(copy?.revision).toBe('insert');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.snapshot().embeddedObject?.revision).toBeNull();
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(editor.snapshot().embeddedObject?.drawingNodeId).toBe(copy!.drawingNodeId);
      // The selection names the copy, so a second replacement proposes again.
      expect(await editor.executeImageCommand(replacement())).toMatchObject({ ok: true });
    } finally {
      editor.destroy();
    }
  });

  test('a picture replaced by the drawing selection', async () => {
    const editor = open(docx([picture]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const target = drawingsOf(editor)[0]!;
      expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
      const command = { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
      expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
      const copy = drawingsOf(editor).find((d) => d.id !== target.id)!;
      const selected = () => editor.surface!.drawingSelectionIntent();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(selected()).toEqual({ kind: 'pointer', drawingNodeId: copy.id });
      expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
      expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
    } finally {
      editor.destroy();
    }
  });
});
