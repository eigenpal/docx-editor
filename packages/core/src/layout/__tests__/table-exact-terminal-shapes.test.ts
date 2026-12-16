// The bottom rule of an exact last row sits below its authored height in three more shapes:
// a row whose cells hold a form field, a row whose cell holds a nested table, and a floating
// table. A nested table in an exact row keeps the rows that start above the row's bottom.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { isOutOfFlowTableFragment } from '../table-float-position.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
// A text form field: `w:ffData` inside the field's begin character.
const formField =
  '<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Text1"/><w:enabled/>' +
  '<w:calcOnExit w:val="0"/><w:textInput><w:maxLength w:val="500"/></w:textInput></w:ffData>' +
  '</w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>value</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const borders =
  '<w:tblBorders>' +
  ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
    .join('') +
  '</w:tblBorders>';
const table = (lastCell: string, position = '') =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:type="dxa" w:w="4000"/>${borders}` +
  '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr><w:tc>${p('First')}</w:tc></w:tr>` +
  `<w:tr><w:trPr><w:trHeight w:val="576" w:hRule="exact"/></w:trPr><w:tc>${lastCell}</w:tc></w:tr>` +
  '</w:tbl>';

function tablesOf(body: string) {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 0, { measurer: createFixedMeasurer(6, 12) });
  const fragments = layout.pages[0]!.fragments;
  const tables = fragments.filter(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  );
  return { fragments, tables };
}

test('an exact last row whose cell holds a form field puts its bottom rule below its height', () => {
  for (const lastCell of [p('plain'), formField]) {
    const { fragments, tables } = tablesOf(table(lastCell) + p('After'));
    const placed = tables[0]!;
    // 28.8pt authored height plus the 0.5pt rule, as for a row without the field.
    expect(placed.rows.at(-1)!.box.height).toBeCloseTo(29.3, 6);
    expect(fragments.at(-1)!.box.y).toBeCloseTo(placed.box.y + placed.box.height, 6);
  }
});

test('a floating table puts the bottom rule of its exact last row below its height', () => {
  const position = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="0"/>';
  const { tables } = tablesOf(p('Lead') + table(p('last'), position) + p('Anchor'));
  const floating = tables.find(isOutOfFlowTableFragment)!;
  expect(floating.rows.at(-1)!.box.height).toBeCloseTo(29.3, 6);
});

/** A one-column nested table whose exact rows have these heights in twips. */
const nested = (...heights: number[]) =>
  '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="3000"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  heights
    .map(
      (height, index) =>
        `<w:tr><w:trPr><w:trHeight w:val="${height}" w:hRule="exact"/></w:trPr>` +
        `<w:tc>${p(`Nested ${index + 1}`)}</w:tc></w:tr>`
    )
    .join('') +
  '</w:tbl>';

test('an exact last row whose cell holds a nested table puts its bottom rule below its height', () => {
  const { fragments, tables } = tablesOf(table(p('In') + nested(200) + p('')) + p('After'));
  const placed = tables[0]!;
  expect(placed.rows.at(-1)!.box.height).toBeCloseTo(29.3, 6);
  expect(fragments.at(-1)!.box.y).toBeCloseTo(placed.box.y + placed.box.height, 6);
});

test('a nested table in an exact row keeps the rows that start above the row bottom', () => {
  // The 28.8pt row holds a 12pt line, then nested rows of 12pt, 10pt and 10pt: the second
  // starts at 24pt, inside the row, and the third at 34pt, below it.
  const { tables } = tablesOf(table(p('In') + nested(240, 200, 200) + p('')) + p('After'));
  const cell = tables[0]!.rows.at(-1)!.cells[0]!;
  const inner = cell.blocks.find((block): block is TableFragmentRecord => block.kind === 'table')!;
  expect(inner.rows.map((row) => row.rowIndex)).toEqual([0, 1]);
});
