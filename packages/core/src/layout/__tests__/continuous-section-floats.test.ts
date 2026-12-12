// A page-anchored floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57) at the start of
// a continuous section (`w:type`, 17.6.22) shares the sheet where the earlier section ends. The
// earlier section's text on that sheet wraps around it. When that text would no longer fit, the
// table opens the next sheet with its section, and the earlier text keeps its place.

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

// A 120 x 240 pt sheet without margins, and a continuous section.
const PAGE =
  '<w:type w:val="continuous"/><w:pgSz w:w="2400" w:h="4800"/>' +
  '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0" w:gutter="0"/>';
const paragraph = (text: string, properties = '') =>
  `<w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
// A full-width table 80 pt tall at the top of the page.
const TABLE =
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="0" w:tblpY="0"/>' +
  '<w:tblW w:w="2400" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
  '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr>' +
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraph('Cell')}</w:tc></w:tr></w:tbl>`;

function layOut(fillers: number) {
  const body =
    Array.from({ length: fillers }, (_, index) => paragraph(`Fill${index + 1}`)).join('') +
    paragraph('', `<w:sectPr>${PAGE}</w:sectPr>`) +
    TABLE +
    paragraph('After') +
    `<w:sectPr>${PAGE}</w:sectPr>`;
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
  });
  const boxes = new Map<string, { page: number; y: number }>();
  layout.pages.forEach((page, index) => {
    for (const line of linesOf({ pages: [page] } as typeof layout)) {
      const text = line.spans.map((span) => span.text).join('');
      if (!boxes.has(text)) boxes.set(text, { page: index, y: line.box.y });
    }
  });
  const tables = layout.pages.map(
    (page) => page.fragments.filter((fragment) => fragment.kind === 'table').length
  );
  return { boxes, tables };
}

test('a page-anchored table that opens a continuous section moves the earlier text below it', () => {
  const { boxes, tables } = layOut(5);
  expect(tables).toEqual([1]);
  expect(boxes.get('Fill1')).toEqual({ page: 0, y: 80 });
  expect(boxes.get('Fill5')).toEqual({ page: 0, y: 128 });
  // The next section resumes right after the earlier text.
  expect(boxes.get('After')).toEqual({ page: 0, y: 140 });
});

test('a page-anchored table that would push the earlier text off the sheet opens the next one', () => {
  const { boxes, tables } = layOut(15);
  // The earlier text keeps its place, with no gap where the table would have been.
  expect(boxes.get('Fill1')).toEqual({ page: 0, y: 0 });
  expect(boxes.get('Fill15')).toEqual({ page: 0, y: 168 });
  // The table and its section start the next sheet.
  expect(tables).toEqual([0, 1]);
  expect(boxes.get('After')).toEqual({ page: 1, y: 80 });
});
