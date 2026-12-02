// `insertImage` gates and placement (issue 2249). The dry run applies the insert's own ops, so
// `canExecuteImageCommand` and `executeImageCommand` agree, with stable reasons, in editing and
// suggesting mode. A tracked insert is a `w:ins` (ECMA-376 Part 1, 17.13.5.18); a complex field
// (`w:fldChar`, 17.16.18) owns its result.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8 } from 'fflate';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { diagnosticCodeOfRefusal } from '../diagnostic-codes.ts';
import { INSERT_FIELD_RESULT_REASON, INSERT_POSITION_REASON } from '../image-byte-command-gates.ts';
import {
  PNG_B,
  docx,
  drawingsOf,
  inField,
  open,
  picture,
  saved,
  shape,
  vmlObject,
  vmlShape,
} from './embedded-object-fixtures.ts';

const MODES = ['editing', 'suggesting'] as const;
const insert = {
  type: 'insertImage',
  data: PNG_B,
  mime: 'image/png',
  widthPoints: 10,
  heightPoints: 5,
  title: 'NEW',
} as const;
const STABLE = [INSERT_POSITION_REASON, INSERT_FIELD_RESULT_REASON];

const caretAt = (editor: DocxEditorInstance, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
};
/** A text caret at `offset`, as typing leaves it: no drawing is selected. */
const textCaretAt = (editor: DocxEditorInstance, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  caretAt(editor, offset);
  expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  const range = { anchor: { paragraphId, offset }, head: { paragraphId, offset: offset + 1 } };
  expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
  expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
  expect(editor.surface!.drawingSelectionIntent().kind).toBe('none');
};
const body = async (editor: DocxEditorInstance) => {
  const xml = strFromU8((await saved(editor))['word/document.xml']!);
  return xml.slice(xml.indexOf('<w:body>'));
};

/** `canExecuteImageCommand` and `executeImageCommand` give the same answer. */
async function agree(editor: DocxEditorInstance) {
  const can = editor.canExecuteImageCommand(insert);
  const done = await editor.executeImageCommand(insert);
  expect(done.ok).toBe(can.ok);
  if (!can.ok) {
    expect(done).toEqual(can);
    expect(STABLE).toContain(can.reason);
    expect(diagnosticCodeOfRefusal(can.reason)).toBe('edit.indivisible-content');
  }
  return done;
}

describe('the dry run and the write agree', () => {
  for (const mode of MODES) {
    test(`${mode}: a caret just before a field`, async () => {
      const editor = open(docx([inField('PAGE', '<w:t>1</w:t>')]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        caretAt(editor, 7);
        await agree(editor);
      } finally {
        editor.destroy();
      }
    });

    test(`${mode}: a picture selected in a field result`, async () => {
      const editor = open(docx([inField('INCLUDEPICTURE "a.png" \\d', picture)]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        const target = drawingsOf(editor)[0]!;
        expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
        await agree(editor);
      } finally {
        editor.destroy();
      }
    });
  }
});

describe('a text caret beside an atom inserts at the caret', () => {
  const atoms = [
    ['a picture', picture, 'r:embed="rPrev"'],
    ['an object', vmlObject(), '<w:object'],
    ['a DrawingML shape', shape, '<mc:AlternateContent'],
    ['a VML shape', vmlShape, '<v:rect'],
  ] as const;
  for (const mode of MODES) {
    for (const [name, atom, marker] of atoms)
      test(`${mode}: ${name}`, async () => {
        const editor = open(docx([atom]));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
          textCaretAt(editor, 8);
          expect(await agree(editor)).toMatchObject({ ok: true, changed: true });
          const xml = await body(editor);
          expect(xml.indexOf('title="NEW"')).toBeGreaterThan(xml.indexOf(marker));
          expect(xml.indexOf('title="NEW"')).toBeLessThan(xml.indexOf(' after'));
        } finally {
          editor.destroy();
        }
      });

    for (const [name, atom, marker] of atoms.slice(1))
      test(`${mode}: ${name} that a host selection write selected takes the insert before it`, async () => {
        const editor = open(docx([atom]));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
          caretAt(editor, 7);
          expect(await agree(editor)).toMatchObject({ ok: true, changed: true });
          const xml = await body(editor);
          expect(xml.indexOf('title="NEW"')).toBeLessThan(xml.indexOf(marker));
          expect(xml.indexOf('title="NEW"')).toBeGreaterThan(xml.indexOf('Before'));
        } finally {
          editor.destroy();
        }
      });

    test(`${mode}: a caret between two pictures`, async () => {
      const second = picture.replace('wp:docPr id="9"', 'wp:docPr id="10"');
      const editor = open(docx([picture, second]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
        textCaretAt(editor, 8);
        expect(await agree(editor)).toMatchObject({ ok: true, changed: true });
        const xml = await body(editor);
        const at = xml.indexOf('title="NEW"');
        expect(xml.indexOf('wp:docPr id="9"')).toBeLessThan(at);
        expect(xml.indexOf('wp:docPr id="10"')).toBeGreaterThan(at);
      } finally {
        editor.destroy();
      }
    });
  }
});
