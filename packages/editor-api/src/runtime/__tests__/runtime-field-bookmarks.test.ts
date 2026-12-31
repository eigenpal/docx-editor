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
const FIELDS = {
  simple: `<w:fldSimple w:instr=" DOCPROPERTY Client ">${RESULT}</w:fldSimple>`,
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
});
