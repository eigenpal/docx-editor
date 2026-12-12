// A row of a table of contents the editor builds ends with a `PAGEREF <bookmark> \h` field
// (ECMA-376 Part 1 §17.16.5.45) inside the `TOC` field result (§17.16.5.68), whose cached
// result is the page number. Rows were written with a plain-text number (#2350).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const heading = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function documentXml(editor: ReturnType<typeof createDocxEditor>): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The PAGEREF instruction and cached result of each row, in order. */
function pageRefs(xml: string): { target: string; result: string }[] {
  const rows: { target: string; result: string }[] = [];
  const pattern =
    /<w:instrText[^>]*> PAGEREF (\S+) \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:t>([^<]*)<\/w:t><\/w:r><w:r><w:fldChar w:fldCharType="end"\/>/g;
  for (const match of xml.matchAll(pattern)) rows.push({ target: match[1]!, result: match[2]! });
  return rows;
}

function bookmarkNames(xml: string): string[] {
  return [...xml.matchAll(/<w:bookmarkStart [^>]*w:name="([^"]+)"/g)].map((match) => match[1]!);
}

describe('TOC rows name their page with PAGEREF', () => {
  test('an inserted TOC ends each row with a PAGEREF field to its heading bookmark', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container });
    editor.load(docx('<w:p/>' + heading('Introduction') + heading('Details')));
    const first = container.querySelector<HTMLElement>('[data-paragraph-id]')!.dataset.paragraphId!;
    editor.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    expect(editor.exec({ type: 'insertToc' })).toEqual({ ok: true, changed: true });
    const xml = await documentXml(editor);
    const refs = pageRefs(xml);
    expect(refs.map((ref) => ref.result)).toEqual(['1', '1']);
    const names = bookmarkNames(xml);
    for (const ref of refs) expect(names).toContain(ref.target);
    expect(new Set(refs.map((ref) => ref.target)).size).toBe(2);
    editor.destroy();
    container.remove();
  });

  test('a refreshed TOC writes PAGEREF rows, and a page-number pass updates their results', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container });
    editor.load(
      docx(
        '<w:sdt><w:sdtPr><w:alias w:val="Contents"/></w:sdtPr><w:sdtContent>' +
          '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" \\h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
          '<w:p><w:r><w:t>Old cached entry</w:t></w:r></w:p>' +
          '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
          '</w:sdtContent></w:sdt>' +
          '<w:p><w:r><w:t>Filler</w:t></w:r></w:p>' +
          heading('Introduction')
      )
    );
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({
      ok: true,
      changed: true,
    });
    expect(pageRefs(await documentXml(editor))).toEqual([
      { target: expect.stringMatching(/^_Toc/) as unknown as string, result: '1' },
    ]);

    // Move the heading to page 2; a page-number pass rewrites the field's cached result.
    const filler = [...container.querySelectorAll<HTMLElement>('.docx-paragraph-fragment')].find(
      (fragment) => fragment.textContent === 'Filler'
    )!;
    editor.surface!.setSelection({
      anchor: { paragraphId: filler.dataset.paragraphId!, offset: 6 },
      head: { paragraphId: filler.dataset.paragraphId!, offset: 6 },
    });
    expect(editor.exec({ type: 'insertBreak', kind: 'page' }).ok).toBe(true);
    expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' })).toEqual({
      ok: true,
      changed: true,
    });
    expect(pageRefs(await documentXml(editor)).map((ref) => ref.result)).toEqual(['2']);
    editor.destroy();
    container.remove();
  });

  test('a reopened TOC keeps PAGEREF rows, and a page-number pass updates them', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container });
    editor.load(docx('<w:p/><w:p><w:r><w:t>Filler</w:t></w:r></w:p>' + heading('Introduction')));
    const first = container.querySelector<HTMLElement>('[data-paragraph-id]')!.dataset.paragraphId!;
    editor.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    expect(editor.exec({ type: 'insertToc' })).toEqual({ ok: true, changed: true });
    const fragment = (text: string) =>
      [...container.querySelectorAll<HTMLElement>('.docx-paragraph-fragment')].find(
        (candidate) => candidate.textContent === text
      )!;
    const filler = fragment('Filler').dataset.paragraphId!;
    editor.surface!.setSelection({
      anchor: { paragraphId: filler, offset: 6 },
      head: { paragraphId: filler, offset: 6 },
    });
    expect(editor.exec({ type: 'insertBreak', kind: 'page' }).ok).toBe(true);
    // The row's PAGEREF follows the document, as every TOC row's does (the first row too), so
    // it paints the new page at once.
    const row = [...container.querySelectorAll<HTMLElement>('.docx-paragraph-fragment')].find(
      (candidate) => candidate.textContent?.includes('Introduction\t')
    )!;
    expect(row.textContent?.endsWith('2')).toBe(true);

    // Save, reopen, and run a page-number pass on the reopened TOC.
    const saved = new Uint8Array(await editor.save());
    editor.destroy();
    const reopened = createDocxEditor({ container });
    reopened.load(saved);
    expect(reopened.exec({ type: 'refreshToc', mode: 'pageNumbers' }).ok).toBe(true);
    expect(pageRefs(await documentXml(reopened)).map((ref) => ref.result)).toEqual(['2']);
    expect(reopened.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
    expect(pageRefs(await documentXml(reopened)).map((ref) => ref.result)).toEqual(['2']);
    reopened.destroy();
    container.remove();
  });
});
