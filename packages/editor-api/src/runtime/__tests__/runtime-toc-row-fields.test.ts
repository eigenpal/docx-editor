/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `body.fields` over a table of contents: a TOC field (ECMA-376 Part 1, §17.16.5.68) spans its
// row paragraphs, and each row ends with a PAGEREF field (§17.16.5.45) nested in the TOC
// result. The first row shares its paragraph with the TOC `begin`, instruction, and
// `separate` (`CT_FldChar`, §17.16.18), so its PAGEREF is nested in a field that closes in a
// later paragraph. It is a field like the PAGEREF of every other row.
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor, type RequestContext } from '../../index.ts';
import { docx } from './support/docx.ts';

const fld = (type: 'begin' | 'separate' | 'end') =>
  `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = (code: string) =>
  `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`;
const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const pageRef = (bookmark: string, cached: string) =>
  `${fld('begin')}${instr(`PAGEREF ${bookmark} \\h`)}${fld('separate')}${t(cached)}${fld('end')}`;
const tocStart = `${fld('begin')}${instr('TOC \\o "1-3" \\h')}${fld('separate')}`;

/** One TOC row: title, tab, PAGEREF; inside a `w:hyperlink` when `linked`. */
function row(index: number, cached: string, linked: boolean): string {
  const content = `${t(`Heading ${index}`)}<w:r><w:tab/></w:r>${pageRef(`_Toc${index}`, cached)}`;
  return linked
    ? `<w:hyperlink w:anchor="_Toc${index}" w:history="1">${content}</w:hyperlink>`
    : content;
}

/** A three-row TOC: the first row shares the TOC start, the last row shares the TOC end. */
function tocDocument(linked: boolean, cached = ['1', '1', '1']): Uint8Array {
  const headings = [1, 2, 3]
    .map(
      (index) =>
        `<w:p><w:bookmarkStart w:id="${index}" w:name="_Toc${index}"/>${t(`Heading ${index}`)}` +
        `<w:bookmarkEnd w:id="${index}"/></w:p>`
    )
    .join('');
  return docx(
    `<w:p>${tocStart}${row(1, cached[0]!, linked)}</w:p>` +
      `<w:p>${row(2, cached[1]!, linked)}</w:p>` +
      `<w:p>${row(3, cached[2]!, linked)}${fld('end')}</w:p>` +
      headings
  );
}

async function fieldReads(c: RequestContext): Promise<{ code: string; result: string }[]> {
  const fields = c.document.body.fields;
  fields.load('items/code');
  await c.sync();
  for (const field of fields.items) field.load('result');
  await c.sync();
  return fields.items.map((field) => ({ code: field.code.trim(), result: field.result.text }));
}

describe('body.fields lists the PAGEREF field of every TOC row', () => {
  for (const linked of [true, false]) {
    test(`rows ${linked ? 'inside' : 'outside'} hyperlinks`, async () => {
      const runtime = await DocxEditor.createServer(tocDocument(linked));
      try {
        const reads = await runtime.run(fieldReads);
        expect(reads).toEqual([
          { code: 'PAGEREF _Toc1 \\h', result: '1' },
          { code: 'PAGEREF _Toc2 \\h', result: '1' },
          { code: 'PAGEREF _Toc3 \\h', result: '1' },
        ]);
        // The row text is unchanged: the TOC markers take no offsets.
        const paragraphs = await runtime.run(async (c) => {
          const list = c.document.body.paragraphs;
          list.load('items/text');
          await c.sync();
          return list.items.slice(0, 3).map((paragraph) => paragraph.text);
        });
        expect(paragraphs).toEqual(['Heading 1\t1', 'Heading 2\t1', 'Heading 3\t1']);
      } finally {
        runtime.dispose();
      }
    });
  }

  test('the first row takes a result write like the other rows', async () => {
    const runtime = await DocxEditor.createServer(tocDocument(true));
    try {
      await runtime.run(async (c) => {
        const fields = c.document.body.fields;
        fields.load('items');
        await c.sync();
        fields.items[0]!.result.insertText('7', 'Replace');
        await c.sync();
      });
      const xml = strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
      const first = xml.split('</w:p>')[0]!;
      // The TOC start stays in place, and the first row's PAGEREF holds the new result.
      expect(first).toContain('TOC \\o &quot;1-3&quot; \\h');
      expect(first).toMatch(/PAGEREF _Toc1 \\h <\/w:instrText>.*<w:t>7<\/w:t>/);
      expect(xml.match(/fldCharType="begin"/g)?.length).toBe(4);
      expect(xml.match(/fldCharType="end"/g)?.length).toBe(4);
    } finally {
      runtime.dispose();
    }
  });

  test('a field that holds another field in one paragraph is not listed, nor the inner one', async () => {
    const body =
      `<w:p>${t('Before ')}${fld('begin')}${instr('QUOTE')}${fld('separate')}` +
      `${pageRef('_Toc1', '2')}${fld('end')}${t(' after ')}${pageRef('_Toc1', '3')}</w:p>` +
      `<w:p><w:bookmarkStart w:id="1" w:name="_Toc1"/>${t('Target')}<w:bookmarkEnd w:id="1"/></w:p>`;
    const runtime = await DocxEditor.createServer(docx(body));
    try {
      expect(await runtime.run(fieldReads)).toEqual([{ code: 'PAGEREF _Toc1 \\h', result: '3' }]);
    } finally {
      runtime.dispose();
    }
  });

  test('a field without an end that is not a list field still lists no nested field', async () => {
    // A REF result that runs past the paragraph keeps the old rule: the paragraph suffix is
    // ordinary text.
    const body =
      `<w:p>${fld('begin')}${instr('REF Clause')}${fld('separate')}${t('see ')}` +
      `${pageRef('_Toc1', '4')}</w:p><w:p>${t('more')}${fld('end')}</w:p>` +
      `<w:p><w:bookmarkStart w:id="1" w:name="_Toc1"/>${t('Target')}<w:bookmarkEnd w:id="1"/></w:p>`;
    const runtime = await DocxEditor.createServer(docx(body));
    try {
      expect(await runtime.run(fieldReads)).toEqual([]);
    } finally {
      runtime.dispose();
    }
  });
});
