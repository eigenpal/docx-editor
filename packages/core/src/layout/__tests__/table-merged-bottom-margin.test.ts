// A vertically merged cell (`w:vMerge`, CT_VMerge, ECMA-376 Part 1 §17.4.84) ends its content
// in the last row of the merge. So it takes the largest bottom margin (`w:tcMar` §17.4.68,
// `w:bottom` §17.4.2, CT_TblWidth) of that last row, not of its first row.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => `<w:p><w:r><w:t>L${i}</w:t></w:r></w:p>`).join('');
const cell = (body: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${body}</w:tc>`;
const bottom = (twips: number) =>
  twips ? `<w:tcMar><w:bottom w:w="${twips}" w:type="dxa"/></w:tcMar>` : '';

/** The height of a two-row table whose six-line first cell merges down both rows. */
function tableHeight(firstRowBottom: number, lastRowBottom: number): number {
  const head = cell(lines(6), '<w:vMerge w:val="restart"/>');
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/>` +
    `<w:bottom w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
    `<w:tr>${head}${cell(lines(1), bottom(firstRowBottom))}</w:tr>` +
    `<w:tr>${cell('<w:p/>', '<w:vMerge/>')}${cell(lines(1), bottom(lastRowBottom))}</w:tr>` +
    `</w:tbl><w:p/></w:body></w:document>`;
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = layoutSemanticDocument(parsed.part, 0, {
    geometry: { width: 400, height: 400, margin: { top: 10, right: 10, bottom: 10, left: 10 } },
    measurer: createFixedMeasurer(5, 12),
  });
  const table = result.pages[0]!.fragments.find(
    (item): item is TableFragmentRecord => item.kind === 'table'
  )!;
  return table.rows.reduce((sum, row) => sum + row.box.height, 0);
}

test("a merged cell's content ends above the last row's bottom margin", () => {
  // 15 pt in the last row adds below the merged content.
  expect(tableHeight(0, 300)).toBeCloseTo(tableHeight(0, 0) + 15, 6);
});

test("the first row's bottom margin adds no space below the merged content", () => {
  expect(tableHeight(300, 0)).toBeCloseTo(tableHeight(0, 0), 6);
});
