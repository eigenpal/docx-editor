/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A bookmark in the result of a field covers the field (ECMA-376 Part 1, 17.13.6.2 and
// 17.13.6.1), in `w:fldSimple` (17.16.19) and in a `w:fldChar` field (17.16.18). Its range reads
// the result, and text that replaces the range goes in the field's place.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor } from '../../index.ts';
import { docx } from './support/docx.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const RESULT = `<w:bookmarkStart w:id="1" w:name="Client"/>${run('cat')}<w:bookmarkEnd w:id="1"/>`;
const SIMPLE = `<w:fldSimple w:instr=" DOCPROPERTY Client ">${RESULT}</w:fldSimple>`;
const FIELDS = {
  simple: SIMPLE,
  complex:
    `${mark('begin')}<w:r><w:instrText> DOCPROPERTY Client </w:instrText></w:r>` +
    `${mark('separate')}${RESULT}${mark('end')}`,
};

describe('the range of a bookmark in a field', () => {
  for (const [name, field] of Object.entries(FIELDS)) {
    test(`reads and replaces a ${name} field`, async () => {
      const runtime = await DocxEditor.createServer(
        docx(`<w:p>${run('One ')}${field}${run(' end.')}</w:p>`),
        { author: 'Agent' }
      );
      try {
        const text = await runtime.run(async (context) => {
          const range = context.document.getBookmarkRange('Client');
          range.load('text');
          await context.sync();
          const before = range.text;
          range.insertText('bird', 'Replace');
          await context.sync();
          return before;
        });
        expect(text).toBe('cat');
        const xml = strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
        const shown = [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)]
          .map(([, value]) => value)
          .join('');
        expect(shown).toBe('One bird end.');
      } finally {
        await runtime.dispose();
      }
    });
  }

  test('is the simple field in the result of a complex field, not the complex field', async () => {
    const quote =
      `${mark('begin')}<w:r><w:instrText> QUOTE </w:instrText></w:r>` +
      `${mark('separate')}${run('the ')}${SIMPLE}${mark('end')}`;
    const runtime = await DocxEditor.createServer(
      docx(`<w:p>${run('One ')}${quote}${run(' end.')}</w:p>`),
      { author: 'Agent' }
    );
    try {
      const text = await runtime.run(async (context) => {
        const range = context.document.getBookmarkRange('Client');
        range.load('text');
        await context.sync();
        const before = range.text;
        range.delete();
        await context.sync();
        return before;
      });
      expect(text).toBe('cat');
      const xml = strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
      expect(xml).toContain('QUOTE');
      expect(xml).toContain('the ');
      expect(xml).not.toContain('cat');
      expect(xml).not.toContain('w:bookmark');
    } finally {
      await runtime.dispose();
    }
  });

  test('does not include a field that comes before it in the same result', async () => {
    const quote = (result: string) =>
      `${mark('begin')}<w:r><w:instrText> QUOTE </w:instrText></w:r>` +
      `${mark('separate')}<w:fldSimple w:instr=" TITLE ">${run('cat')}</w:fldSimple>` +
      `<w:bookmarkStart w:id="1" w:name="Client"/>${result}<w:bookmarkEnd w:id="1"/>${mark('end')}`;
    for (const result of [run('dog'), '']) {
      const runtime = await DocxEditor.createServer(
        docx(`<w:p>${run('One ')}${quote(result)}${run(' end.')}</w:p>`),
        { author: 'Agent' }
      );
      try {
        const text = await runtime.run(async (context) => {
          const range = context.document.getBookmarkRange('Client');
          range.load('text');
          await context.sync();
          const before = range.text;
          range.delete();
          await context.sync();
          return before;
        });
        expect(text).toBe(result ? 'dog' : '');
        const xml = strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
        expect(xml).toContain('TITLE');
        expect(xml).toContain('cat');
        expect(xml).not.toContain('dog');
      } finally {
        await runtime.dispose();
      }
    }
  });

  test('is empty when nothing is between its markers, and a deletion keeps the field', async () => {
    const empty = '<w:bookmarkStart w:id="1" w:name="Client"/><w:bookmarkEnd w:id="1"/>';
    const result = `${run('cat')}${empty}${run('dog')}`;
    const fields = [
      `<w:fldSimple w:instr=" TITLE ">${result}</w:fldSimple>`,
      `${mark('begin')}<w:r><w:instrText> TITLE </w:instrText></w:r>${mark('separate')}${result}${mark('end')}`,
    ];
    for (const field of fields) {
      const runtime = await DocxEditor.createServer(
        docx(`<w:p>${run('One ')}${field}${run(' end.')}</w:p>`),
        { author: 'Agent' }
      );
      try {
        const text = await runtime.run(async (context) => {
          const range = context.document.getBookmarkRange('Client');
          range.load('text');
          await context.sync();
          const before = range.text;
          range.delete();
          await context.sync();
          return before;
        });
        expect(text).toBe('');
        const xml = strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
        expect(xml).toContain('TITLE');
        expect(xml).toContain('cat');
        expect(xml).toContain('dog');
      } finally {
        await runtime.dispose();
      }
    }
  });
});
