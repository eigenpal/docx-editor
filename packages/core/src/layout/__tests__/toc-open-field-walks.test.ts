// A TOC, TOA, INDEX, or BIBLIOGRAPHY field that stays open at the end of its first paragraph
// is transparent there (`parsedFieldScanOf`): the fields in the first entry are fields of the
// paragraph, as in every later entry. The other field walks see the same fields.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage, type OoxmlElement } from '@docx-editor.dev/core/store';
import { strToU8, zipSync } from 'fflate';
import { listNumFieldsOf } from '../field-listnum-scan.ts';
import { complexSymbolFieldFonts } from '../synthesized-font-families.ts';
import { detectStoryPageFields } from '../field-instruction.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (inner: string) => `<w:r>${inner}</w:r>`;
const fld = (type: string) => run(`<w:fldChar w:fldCharType="${type}"/>`);
const instr = (text: string) => run(`<w:instrText xml:space="preserve"> ${text} </w:instrText>`);
const field = (instruction: string, result = '') =>
  fld('begin') +
  instr(instruction) +
  fld('separate') +
  (result ? run(`<w:t>${result}</w:t>`) : '') +
  fld('end');

/** A TOC of two entries; `entry` is the field inside each entry. */
function tocBody(entry: (row: number) => string): string {
  return (
    `<w:p>${fld('begin')}${instr('TOC \\o "1-3" \\h')}${fld('separate')}` +
    `${run('<w:t>One</w:t>')}${entry(1)}</w:p>` +
    `<w:p>${run('<w:t>Two</w:t>')}${entry(2)}${fld('end')}</w:p>`
  );
}

function paragraphsOf(xml: string, root: 'document' | 'hdr' = 'document'): OoxmlElement[] {
  const part = root === 'document' ? 'word/document.xml' : 'word/document.xml';
  const body =
    root === 'document'
      ? `<w:document xmlns:w="${W}"><w:body>${xml}</w:body></w:document>`
      : `<w:document xmlns:w="${W}"><w:body>${xml}</w:body></w:document>`;
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    [part]: strToU8(body),
  });
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  const doc = read.package.parts.get(read.package.mainDocumentPart)!.root as OoxmlElement;
  const bodyNode = doc.children.find((c) => c.kind === 'body') as OoxmlElement;
  return bodyNode.children.filter((c) => c.kind === 'paragraph') as OoxmlElement[];
}

describe('fields in the first entry of an open TOC', () => {
  test('LISTNUM is counted in the first entry as in later ones', () => {
    const [first, second] = paragraphsOf(tocBody(() => field('LISTNUM NumberDefault \\l 1', '1)')));
    expect(listNumFieldsOf(second!)).toHaveLength(1);
    expect(listNumFieldsOf(first!)).toHaveLength(1);
  });

  test('a SYMBOL face in the first entry is collected', () => {
    const [first, second] = paragraphsOf(
      tocBody(() => field('SYMBOL 61623 \\f "Row Symbol Face"'))
    );
    expect(complexSymbolFieldFonts(second!)).toContain('Row Symbol Face');
    expect(complexSymbolFieldFonts(first!)).toContain('Row Symbol Face');
  });

  test('a PAGE field in the first entry needs page fields', () => {
    const [first, second] = paragraphsOf(tocBody(() => field('PAGE', '1')));
    expect(detectStoryPageFields(second!).hasPage).toBe(true);
    expect(detectStoryPageFields(first!).hasPage).toBe(true);
  });
});

describe('painted LISTNUM numbers in an open TOC', () => {
  test('the first entry counts, so the entries number 1 and 2', async () => {
    const { docx, openLayout } =
      await import('../../editor/__tests__/paginated-surface-fixtures.ts');
    const { paragraphTextFromLayout } = await import('../semantic-interaction.ts');
    const { layout } = openLayout(docx(tocBody(() => field('LISTNUM NumberDefault \\l 1', '9)'))));
    const texts = [...layout.pages.flatMap((page) => page.fragments)]
      .filter((fragment) => fragment.kind === 'paragraph')
      .map((fragment) =>
        paragraphTextFromLayout(layout, (fragment as { paragraphId: string }).paragraphId)
      );
    expect(texts).toEqual(['One1', 'Two2']);
  });
});
