// Tracked replacement of objects and pictures in a hyperlink, a content control, and beside
// shapes, and its refusal in a field result (issue 2249). The proposed run goes right after the
// deleted one, in the same container: `w:del` then `w:ins` (ECMA-376 Part 1, 17.13.5.14 and
// 17.13.5.18), a hyperlink (`w:hyperlink`, 17.16.22), and inline content control content
// (`w:sdtContent`, 17.5.2.36). A complex field (`w:fldChar`, 17.16.18) owns its result.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8 } from 'fflate';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { FIELD_RESULT_REASON } from '../image-byte-command-gates.ts';
import {
  PNG_A,
  PNG_B,
  docx,
  drawingsOf,
  firstId,
  inField,
  open,
  picture,
  replacement,
  saved,
  shape,
  vmlObject,
  vmlShape,
  wrapped,
} from './embedded-object-fixtures.ts';

type Kind = 'object' | 'picture';
interface Case {
  readonly name: string;
  readonly runs: (target: string) => string[];
  /** Markers that must come before and after the target in the saved main part. */
  readonly before: string;
  readonly after: string;
}

const cases: Case[] = [
  {
    name: 'hyperlink',
    runs: (t) => [wrapped('<w:hyperlink w:anchor="target">', '</w:hyperlink>', t)],
    before: '<w:hyperlink',
    after: '</w:hyperlink>',
  },
  {
    name: 'content control',
    runs: (t) => [wrapped('<w:sdt><w:sdtPr/><w:sdtContent>', '</w:sdtContent></w:sdt>', t)],
    before: '<w:sdtContent>',
    after: '</w:sdtContent>',
  },
  {
    name: 'before a DrawingML shape',
    runs: (t) => [t, shape],
    before: 'Before',
    after: '<mc:AlternateContent',
  },
  {
    name: 'after a DrawingML shape',
    runs: (t) => [shape, t],
    before: '</mc:AlternateContent>',
    after: ' after',
  },
  { name: 'before a VML shape', runs: (t) => [t, vmlShape], before: 'Before', after: '<v:rect' },
  { name: 'after a VML shape', runs: (t) => [vmlShape, t], before: '<v:rect', after: ' after' },
];

const commandFor = (editor: DocxEditorInstance, kind: Kind) => {
  if (kind === 'object') return replacement({ drawingNodeId: firstId(editor) });
  const target = drawingsOf(editor).find((d) => d.picture)!;
  expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
  return { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
};

describe('tracked replacement keeps its container and its neighbors', () => {
  for (const c of cases)
    for (const kind of ['object', 'picture'] as const)
      for (const decision of ['acceptAllRevisions', 'rejectAllRevisions'] as const)
        test(`${kind}: ${c.name}, ${decision}`, async () => {
          const editor = open(docx(c.runs(kind === 'object' ? vmlObject() : picture)));
          try {
            expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
            if (kind === 'object')
              expect(editor.query({ type: 'embeddedObjects' })[0]?.replaceable).toBe(true);
            const command = commandFor(editor, kind);
            expect(editor.canExecuteImageCommand(command)).toEqual({ ok: true });
            expect(await editor.executeImageCommand(command)).toEqual({ ok: true, changed: true });
            // The saved order: the old run's `w:del`, then the new run's `w:ins`.
            const pending = strFromU8((await saved(editor))['word/document.xml']!);
            expect(pending).toMatch(/<\/w:del><w:ins /);
            expect(editor.exec({ type: decision }).ok).toBe(true);
            const files = await saved(editor);
            const main = strFromU8(files['word/document.xml']!);
            expect(main).not.toMatch(/<w:(ins|del) /);
            const tag = kind === 'object' ? '<w:object' : '<pic:pic';
            expect(main.split(tag)).toHaveLength(2);
            const at = main.indexOf(tag);
            expect(main.indexOf(c.before)).toBeLessThan(at);
            expect(main.indexOf(c.after, at)).toBeGreaterThan(at);
            const accepted = decision === 'acceptAllRevisions';
            const media = Object.entries(files).filter(([name]) => name.startsWith('word/media/'));
            const shown = kind === 'object' ? 'r:id="rPrev"' : 'r:embed="rPrev"';
            expect(main.includes(shown)).toBe(!accepted);
            expect(
              media.some(([, b]) => b.byteLength === (accepted ? PNG_B : PNG_A).byteLength)
            ).toBe(true);
          } finally {
            editor.destroy();
          }
        });
});

describe('field results', () => {
  const fields = [
    {
      name: 'a field held as one unit',
      instruction: 'INCLUDEPICTURE "a.png" \\d',
      editable: false,
    },
    {
      name: 'an editable field result',
      instruction: 'HYPERLINK "https://example.com"',
      editable: true,
    },
  ];
  for (const field of fields)
    for (const kind of ['object', 'picture'] as const)
      test(`${kind} in ${field.name}: suggesting mode refuses, the listing agrees, editing replaces`, async () => {
        const target = kind === 'object' ? vmlObject() : picture;
        const inner = field.editable ? `<w:t>Link </w:t></w:r><w:r>${target}` : target;
        const bytes = docx([inField(field.instruction, inner)]);
        const editor = open(bytes, field.editable ? { fieldResults: 'editable' } : {});
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          if (kind === 'object')
            expect(editor.query({ type: 'embeddedObjects' })[0]).toMatchObject({
              replaceable: false,
              reason: 'unsupported',
            });
          const command = commandFor(editor, kind);
          const refusal = { ok: false, code: 'unsupported', reason: FIELD_RESULT_REASON };
          expect(editor.canExecuteImageCommand(command)).toEqual(refusal);
          expect(await editor.executeImageCommand(command)).toEqual(refusal);
          expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
          if (kind === 'object')
            expect(editor.query({ type: 'embeddedObjects' })[0]?.replaceable).toBe(true);
          const again = commandFor(editor, kind);
          expect(await editor.executeImageCommand(again)).toEqual({ ok: true, changed: true });
          const main = strFromU8((await saved(editor))['word/document.xml']!);
          const at = main.indexOf(kind === 'object' ? '<w:object' : '<pic:pic');
          expect(main.indexOf('w:fldCharType="separate"')).toBeLessThan(at);
          expect(main.indexOf('w:fldCharType="end"')).toBeGreaterThan(at);
          expect(main).not.toContain(kind === 'object' ? 'r:id="rPrev"' : 'r:embed="rPrev"');
        } finally {
          editor.destroy();
        }
      });
});

describe('a second replacement of the pending copy', () => {
  for (const [name, neighbor] of [
    ['a DrawingML shape', shape],
    ['a VML shape', vmlShape],
  ] as const)
    for (const kind of ['object', 'picture'] as const)
      test(`${kind} before ${name}: the copy is replaced again, and accept keeps the order`, async () => {
        const editor = open(docx([kind === 'object' ? vmlObject() : picture, neighbor]));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          expect(await editor.executeImageCommand(commandFor(editor, kind))).toEqual({
            ok: true,
            changed: true,
          });
          // The selection moved to the pending copy; the object command names it.
          const copy =
            kind === 'object'
              ? replacement({
                  drawingNodeId: editor
                    .query({ type: 'embeddedObjects' })
                    .find((o) => o.revision === 'insert')!.drawingNodeId,
                })
              : ({ type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const);
          if (kind === 'object')
            expect(
              editor.query({ type: 'embeddedObjects' }).find((o) => o.revision === 'insert')
            ).toMatchObject({ replaceable: true });
          expect(editor.canExecuteImageCommand(copy)).toEqual({ ok: true });
          expect(await editor.executeImageCommand(copy)).toEqual({ ok: true, changed: true });
          const pending = strFromU8((await saved(editor))['word/document.xml']!);
          expect(pending.match(/<w:ins /g)).toHaveLength(1);
          expect(pending.match(/<w:del /g)).toHaveLength(1);
          expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
          const main = strFromU8((await saved(editor))['word/document.xml']!);
          const tag = kind === 'object' ? '<w:object' : '<pic:pic';
          expect(main.split(tag)).toHaveLength(2);
          const marker = neighbor === shape ? '<mc:AlternateContent' : '<v:rect';
          expect(main.indexOf(tag)).toBeLessThan(main.indexOf(marker));
        } finally {
          editor.destroy();
        }
      });
});
