// An exact-height row (`w:trHeight` hRule="exact", CT_Height, ECMA-376 Part 1 §17.4.80) with no
// top rule of its own holds the bottom rule of the row above (`w:tcBorders`, CT_TcBorders,
// §17.4.66) inside its height. When the row opens a page, that rule stays on the previous page
// and the row's height loses its band. A row that owns its top edge, directly or through
// `w:insideH` (§17.4.22), keeps its full height.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const edge = (side: string, size: number) =>
  `<w:${side} w:val="single" w:sz="${size}" w:space="0" w:color="000000"/>`;

const row = (text: string, twips: number, borders = '', rule = 'exact') =>
  `<w:tr><w:trPr><w:trHeight w:hRule="${rule}" w:val="${twips}"/></w:trPr><w:tc><w:tcPr>` +
  `<w:tcW w:w="4000" w:type="dxa"/><w:tcBorders>${borders}</w:tcBorders></w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;

/** Height of the first row on page 2: four 20 pt rows fill page 1, then a 60 pt row opens page 2. */
function continuedRowHeight(
  options: { lastBottom?: number; ownTop?: number; insideH?: number; rule?: string } = {}
): number {
  const fillers = Array.from({ length: 3 }, (_, i) => row(`F${i}`, 400)).join('');
  const last = row('LAST', 400, options.lastBottom ? edge('bottom', options.lastBottom) : '');
  const opening = row(
    'OPEN',
    1200,
    options.ownTop ? edge('top', options.ownTop) : '',
    options.rule
  );
  const inside = options.insideH
    ? `<w:tblBorders>${edge('insideH', options.insideH)}</w:tblBorders>`
    : '';
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>` +
      `<w:tblLayout w:type="fixed"/>${inside}<w:tblCellMar><w:top w:w="0" w:type="dxa"/>` +
      `<w:bottom w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${fillers}${last}${opening}` +
      `${row('NEXT', 400)}</w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 300, height: 100, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    compatibilityMode: 15,
  });
  const table = layout.pages[1]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  return table.rows[0]!.box.height;
}

test('the opening row loses the band of the bottom rule left on the previous page', () => {
  expect(continuedRowHeight()).toBeCloseTo(60, 6);
  expect(continuedRowHeight({ lastBottom: 4 })).toBeCloseTo(59.5, 6);
  expect(continuedRowHeight({ lastBottom: 24 })).toBeCloseTo(57, 6);
});

test('a row that owns its top edge keeps its full exact height', () => {
  expect(continuedRowHeight({ lastBottom: 4, ownTop: 12 })).toBeCloseTo(60, 6);
  expect(continuedRowHeight({ insideH: 24 })).toBeCloseTo(60, 6);
});

test('an at-least row is not affected', () => {
  expect(continuedRowHeight({ lastBottom: 24, rule: 'atLeast' })).toBeCloseTo(60, 6);
});
