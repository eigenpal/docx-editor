/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:fldSimple` (CT_SimpleField, ECMA-376 Part 1 §17.16.19) holds its result as children, and the
// range's text shows only the text of that result. A range edit must not remove a picture or an
// equation that the text does not show.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { reviewModule } from '@docx-editor.dev/pro';
import { createBrowser } from '../../runtime/browser.ts';
import type { RequestContext } from '../../runtime/request-context.ts';
import { createServer } from '../../runtime/server.ts';
import { documentPart, flatOpc, X_SQUARED } from '../../runtime/__tests__/support/flat-opc.ts';
import type { Range } from '../range.ts';
import { docx, mainXmlOf } from './support/documents.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const PICTURE =
  '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="914400" cy="914400"/><wp:docPr id="7" name="Kept"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="x"/></a:graphic>' +
  '</wp:inline></w:drawing></w:r>';
const EQUATION =
  '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>Kept</m:t></m:r></m:oMath>';
const SYMBOL = '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const FLAT_EQUATION = flatOpc(documentPart(`<w:p>${X_SQUARED}</w:p>`));

const inserted = (author: string, content: string) =>
  `<w:ins w:id="77" w:author="${author}" w:date="2026-01-05T10:00:00Z">${content}</w:ins>`;
const deleted = (author: string, content: string) =>
  `<w:del w:id="78" w:author="${author}" w:date="2026-01-05T10:00:00Z">${content}</w:del>`;
const simple = (result: string) =>
  `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>`;
const complex = (result: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> DOCPROPERTY Client </w:instrText></w:r>' +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}` +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const around = (field: string) =>
  `<w:p>${run('One ')}${field}${run(' end')}</w:p><w:p>${run('next')}</w:p>`;

type Edit = (match: Range, context: RequestContext) => unknown;

const EDITS: Readonly<Record<string, Edit>> = {
  'insertText Replace': (match) => match.insertText('dog', 'Replace'),
  'insertText Replace with a paragraph break': (match) => match.insertText('dog\nfox', 'Replace'),
  delete: (match) => match.delete(),
  clear: (match) => match.clear(),
  'insertInlinePictureFromBase64 Replace': (match) =>
    match.insertInlinePictureFromBase64(PNG, 'Replace'),
  'insertField Replace': (match) => match.insertField('Replace', 'Page'),
  'insertOoxml Replace': (match) => match.insertOoxml(FLAT_EQUATION, 'Replace'),
};
const TEXT_EDITS = ['insertText Replace', 'delete', 'clear'];
const REFUSAL = {
  code: 'NotSupported',
  debugInfo: { innerError: { code: 'edit.field-structure' } },
};

/** Run one edit on the match of `cat`; the error, if any, and the main part before and after. */
async function edit(body: string, apply: Edit, mode: 'Off' | 'TrackMineOnly' = 'Off') {
  const runtime = await createServer(docx(body), { author: 'Ada' });
  try {
    const before = await mainXmlOf(runtime);
    let error: unknown = null;
    try {
      await runtime.run(async (context) => {
        context.document.changeTrackingMode = mode;
        const matches = context.document.body.search('cat').load('items');
        await context.sync();
        expect(matches.items).toHaveLength(1);
        await apply(matches.items[0]!, context);
        await context.sync();
      });
    } catch (caught) {
      error = caught;
    }
    return { error, before, after: await mainXmlOf(runtime) };
  } finally {
    runtime.dispose();
  }
}

describe('a range edit on a simple field with an object that the text does not show', () => {
  const HELD = {
    picture: PICTURE,
    equation: EQUATION,
    'inserted picture': inserted('Bob', PICTURE),
    'deleted picture': deleted('Bob', PICTURE),
  };
  for (const [held, content] of Object.entries(HELD))
    for (const [name, apply] of Object.entries(EDITS))
      test(`${name} refuses and keeps the ${held}`, async () => {
        const result = await edit(around(simple(run('cat') + content)), apply);
        expect(result.error).toMatchObject(REFUSAL);
        expect(result.after).toBe(result.before);
        expect(result.after).toContain('Kept');
      });

  test('a range over the whole paragraph refuses too', async () => {
    const result = await edit(around(simple(run('cat') + PICTURE)), (_match, context) =>
      context.document.body.paragraphs.getFirst().getRange('Content').delete()
    );
    expect(result.error).toMatchObject(REFUSAL);
    expect(result.after).toBe(result.before);
  });

  test('a range that ends after the field in the next paragraph refuses too', async () => {
    const result = await edit(
      `<w:p>${run('first')}</w:p>${around(simple(run('cat') + PICTURE))}`,
      (match, context) =>
        context.document.body.paragraphs.getFirst().getRange('Start').expandTo(match).delete()
    );
    expect(result.error).toMatchObject(REFUSAL);
    expect(result.after).toBe(result.before);
  });

  for (const name of TEXT_EDITS) {
    test(`a tracked ${name} refuses when the author's own insertion holds the object`, async () => {
      for (const field of [
        simple(run('cat') + inserted('Ada', PICTURE)),
        inserted('Ada', simple(run('cat') + PICTURE)),
      ]) {
        const result = await edit(around(field), EDITS[name]!, 'TrackMineOnly');
        expect(result.error).toMatchObject(REFUSAL);
        expect(result.after).toBe(result.before);
      }
    });

    test(`a tracked ${name} strikes the field and keeps the object`, async () => {
      const result = await edit(
        around(simple(run('cat') + PICTURE)),
        EDITS[name]!,
        'TrackMineOnly'
      );
      expect(result.error).toBeNull();
      expect(result.after).toContain('Kept');
      expect(result.after).toContain('<w:del ');
    });
  }
});

describe('a range edit that hides nothing from the caller', () => {
  for (const name of TEXT_EDITS) {
    test(`${name} replaces a simple field that holds only text`, async () => {
      const result = await edit(around(simple(run('cat'))), EDITS[name]!);
      expect(result.error).toBeNull();
      expect(result.after).not.toContain('w:fldSimple');
    });

    test(`${name} on a complex field keeps its picture`, async () => {
      const result = await edit(around(complex(run('cat') + PICTURE)), EDITS[name]!);
      expect(result.error).toBeNull();
      expect(result.after).toContain('Kept');
    });
  }

  test('a symbol is a character in the range text, so its field can go', async () => {
    const result = await edit(around(simple(run('cat') + SYMBOL)), async (_match, context) => {
      const field = context.document.body.paragraphs.getFirst().getRange('Content').load('text');
      await context.sync();
      expect(field.text).not.toBe('One cat end');
      field.delete();
    });
    expect(result.error).toBeNull();
    expect(result.after).not.toContain('w:sym');
  });

  const NAMED: Readonly<Record<string, Edit>> = {
    'Field.delete': (_match, context) => context.document.body.fields.getFirst().delete(),
    'Paragraph.delete': (_match, context) => context.document.body.paragraphs.getFirst().delete(),
    'Paragraph.clear': (_match, context) => context.document.body.paragraphs.getFirst().clear(),
    'Body.clear': (_match, context) => context.document.body.clear(),
    'a range over several whole paragraphs': (_match, context) => {
      const paragraphs = context.document.body.paragraphs;
      paragraphs
        .getFirst()
        .getRange('Start')
        .expandTo(paragraphs.getLast().getRange('End'))
        .delete();
    },
  };
  for (const [name, apply] of Object.entries(NAMED))
    test(`${name} removes the field and its picture`, async () => {
      const result = await edit(around(simple(run('cat') + PICTURE)), apply);
      expect(result.error).toBeNull();
      expect(result.after).not.toContain('w:fldSimple');
    });
});

test('in suggesting mode the author decides whether the object goes', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(
      around(simple(run('cat') + PICTURE)) +
        `<w:p>${simple(run('cow') + inserted('Reviewer', PICTURE))}</w:p>`
    ),
    modules: [reviewModule()],
    author: 'Reviewer',
  });
  const runtime = createBrowser(editor, { author: 'Agent' });
  const replace = (query: string) =>
    runtime.run(async (context) => {
      const matches = context.document.body.search(query).load('items');
      await context.sync();
      matches.items[0]!.insertText('dog', 'Replace');
      await context.sync();
    });
  try {
    editor.setEditingMode('suggesting');
    // The struck field stays as a suggestion, so its picture stays too.
    await replace('cat');
    // The author's own pending picture would go at once, so the edit refuses.
    await expect(replace('cow')).rejects.toMatchObject(REFUSAL);
    const saved = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(saved.split('name="Kept"')).toHaveLength(3);
  } finally {
    runtime.dispose();
    editor.destroy();
    container.remove();
  }
});
