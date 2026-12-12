// A justified line (`w:jc` `both`, CT_Jc, ECMA-376 Part 1, 17.3.1.13) that keeps its last word by
// shrinking its spaces keeps it on a page that holds a floating table (`w:tblpPr`, CT_TblPPr,
// 17.4.57) above the paragraph, as it does on a page without one.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const run = (text: string) =>
  `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Every character is 6 pt wide and the measure is 120 pt: twenty characters fit. The first
// line needs one more, which its nine spaces lend. The word "abc" spans two runs.
const justified =
  `<w:p><w:pPr><w:jc w:val="both"/></w:pPr>${run('a a a a a a a a a ab')}${run('c')}` +
  `${run(' next words follow here')}</w:p>`;
const floatingTable =
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:tblpX="0" w:tblpY="0"/>' +
  '<w:tblW w:w="600" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="600"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="600" w:type="dxa"/></w:tcPr><w:p>${run('T')}</w:p></w:tc></w:tr></w:tbl>` +
  '<w:p><w:r><w:br w:type="textWrapping" w:clear="all"/></w:r></w:p>';

const firstLineOf = (body: string): string => {
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
    geometry: { width: 120, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const texts = linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
  return texts.find((text) => text.startsWith('a a'))!;
};

test('a floating table above the paragraph does not stop its spaces from shrinking', () => {
  expect(firstLineOf(justified).trimEnd()).toBe('a a a a a a a a a abc');
  expect(firstLineOf(floatingTable + justified).trimEnd()).toBe('a a a a a a a a a abc');
});
