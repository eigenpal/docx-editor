// A page or column break after text (`w:br` with `w:type` `page` or `column`, CT_Br, ECMA-376
// Part 1 §17.3.3.1) adds no box to the line it ends: the text gives the line its height, also
// when the run that holds the break has a larger font (`w:sz`, §17.3.2.38).

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function firstLineHeight(breakXml: string, columns = ''): number {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:rPr><w:sz w:val="22"/></w:rPr></w:pPr>` +
      '<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>Text</w:t></w:r>' +
      `<w:r><w:rPr><w:sz w:val="56"/></w:rPr>${breakXml}</w:r></w:p>` +
      '<w:p><w:r><w:t>Next</w:t></w:r></w:p>' +
      `<w:sectPr><w:pgSz w:w="8000" w:h="8000"/>${columns}` +
      '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0"/>' +
      '</w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const paragraph = layoutSemanticDocument(read.part, 1, { measurer }).pages[0]!.fragments.find(
    (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
  )!;
  return paragraph.lines[0]!.box.height;
}

test('a page break in a larger run does not raise the line of text it ends', () => {
  expect(firstLineHeight('<w:br w:type="page"/>')).toBe(14);
});

test('a column break in a larger run does not raise the line of text it ends', () => {
  expect(firstLineHeight('<w:br w:type="column"/>', '<w:cols w:num="2" w:space="0"/>')).toBe(14);
});

test('a line break keeps the same rule', () => {
  expect(firstLineHeight('<w:br/>')).toBe(14);
});
