// The table's closing row reserves one bottom band for all its cells (`w:tcBorders` bottom,
// CT_TcBorders, ECMA-376 Part 1, 17.4.66): the widest bottom rule of the row sits below the row's
// tallest content, also when the cell with that rule holds less content than another cell.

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

const paragraph = (text: string) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (texts: readonly string[], bottomSize: number) =>
  '<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:tcBorders>' +
  (bottomSize
    ? `<w:bottom w:val="single" w:sz="${bottomSize}" w:space="0" w:color="000000"/>`
    : '<w:bottom w:val="nil"/>') +
  `</w:tcBorders></w:tcPr>${texts.map(paragraph).join('')}</w:tc>`;

/** Top of the paragraph after a table whose last cells differ in content and rule. */
function afterTop(
  shortRule: number,
  tallRule: number,
  { earlierRows = '', spacing = 0 }: { earlierRows?: string; spacing?: number } = {}
): number {
  const body =
    '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>' +
    (spacing ? `<w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>` : '') +
    '<w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    earlierRows +
    '<w:tr>' +
    cell(['Short'], shortRule) +
    cell(['Tall1', 'Tall2', 'Tall3'], tallRule) +
    '</w:tr></w:tbl>' +
    paragraph('After');
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
    geometry: { width: 200, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const line = linesOf(layout).find((entry) => entry.spans.some((span) => span.text === 'After'));
  if (!line) throw new Error('no After line');
  return line.box.y;
}

test('the widest bottom rule of the closing row sits below its tallest cell', () => {
  // Three 12 pt lines, then a 3 pt rule from the shorter cell.
  expect(afterTop(24, 0)).toBeCloseTo(39, 3);
  // The tall cell's own rule gives the same band.
  expect(afterTop(0, 24)).toBeCloseTo(39, 3);
  // The wider of two rules wins.
  expect(afterTop(24, 6)).toBeCloseTo(39, 3);
  expect(afterTop(0, 0)).toBeCloseTo(36, 3);
});

test('a vertical merge above the last row does not suppress its shared bottom border', () => {
  const row = (merge: string) =>
    `<w:tr><w:tc><w:tcPr>${merge}</w:tcPr>${paragraph('')}</w:tc>${cell(['Other'], 0)}</w:tr>`;
  const earlierRows = row('<w:vMerge w:val="restart"/>') + row('<w:vMerge/>');
  const plain = afterTop(0, 0, { earlierRows });
  expect(plain).toBeCloseTo(60);
  expect(afterTop(24, 0, { earlierRows })).toBeCloseTo(plain + 3);
  expect(afterTop(24, 8, { earlierRows })).toBeCloseTo(plain + 3);
  expect(afterTop(0, 24, { earlierRows })).toBeCloseTo(plain + 3);
});

test('separate cells reserve only their own bottom border', () => {
  const separate = { spacing: 40 };
  const plain = afterTop(0, 0, separate);
  expect(afterTop(24, 0, separate)).toBeCloseTo(plain);
  expect(afterTop(0, 24, separate)).toBeCloseTo(plain + 3);
});

test('a merge restart leaves room for the closing border below its neighboring cell', () => {
  const row = (name: string, merge: string) =>
    '<w:tr><w:tc><w:tcPr>' +
    merge +
    '</w:tcPr>' +
    paragraph('') +
    '</w:tc><w:tc>' +
    paragraph(name) +
    '</w:tc></w:tr>';
  const part = load(
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblBorders>' +
      '<w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/>' +
      '</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      row('Lead', '') +
      row('Start', '<w:vMerge w:val="restart"/>') +
      row('Next', '<w:vMerge/>') +
      '</w:tbl>'
  );
  const firstPage = (height: number) =>
    layoutSemanticDocument(part, 1, {
      measurer: createFixedMeasurer(6, 12),
      compatibilityMode: 12,
      geometry: { width: 200, height, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    }).pages[0]!.fragments.find((f) => f.kind === 'table')!.rows.length;
  expect(firstPage(25.4)).toBe(1);
  expect(firstPage(25.5)).toBe(2);
});
