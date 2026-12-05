// A table with cell spacing (`w:tblCellSpacing`, CT_TblWidth, ECMA-376 Part 1 §17.4.45) whose
// cells state their own borders (`w:tcBorders`, CT_TcBorders, §17.4.66). For 5pt spacing
// (`s`), 3pt outer rules (`T`) and 1.5pt cell rules (`c`), the measured placement is: the
// first cell `2s + c / 2` in from the left edge, the last cell `2s - c / 2` in from the right
// edge, and the first row `2s + T` below the top. The outer rules do not move the cells.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const edge = (side: string, size: number) => `<w:${side} w:val="single" w:sz="${size}"/>`;
const sides = (size: number, names = ['top', 'left', 'bottom', 'right']) =>
  names.map((side) => edge(side, size)).join('');

function firstTable(tblBorders: string, tcPr: string): TableFragmentRecord {
  const cell = (text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>` +
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/>` +
      `<w:tblCellSpacing w:w="100" w:type="dxa"/><w:tblBorders>${tblBorders}</w:tblBorders>` +
      `</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>` +
      `<w:tr>${cell('a')}${cell('b')}</w:tr></w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const layout = layoutSemanticDocument(result.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 400, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    compatibilityMode: 15,
  });
  return layout.pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
}

/** The first cell's left and top inset and the last cell's right inset, rounded. */
function insets(table: TableFragmentRecord) {
  const cells = table.rows[0]!.cells;
  const first = cells[0]!.box;
  const last = cells.at(-1)!.box;
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    left: round(first.x - table.box.x),
    top: round(first.y - table.box.y),
    right: round(table.box.x + table.box.width - (last.x + last.width)),
  };
}

test('cells with their own borders sit by their own rule, whatever the outer rules', () => {
  const own = `<w:tcBorders>${sides(12)}</w:tcBorders>`;
  for (const outer of [8, 24])
    expect(insets(firstTable(sides(outer), own))).toEqual({
      left: 10.75,
      top: 10 + outer / 8,
      right: 9.25,
    });
});

test('an own left rule alone moves the cells sideways and keeps the top inset', () => {
  const table = firstTable(sides(24), `<w:tcBorders>${edge('left', 12)}</w:tcBorders>`);
  // Without an own top rule or an inside rule the top inset stays `2s + 2T`.
  expect(insets(table)).toEqual({ left: 10.75, top: 16, right: 9.25 });
});

test('cells drawn from the inside borders keep the table rule placement', () => {
  const inside = sides(24) + edge('insideH', 12) + edge('insideV', 12);
  // `2s + 1.5T - c` from the left, `2s + 2T - c` below the top, `2s + 0.5T - c` from the right.
  expect(insets(firstTable(inside, ''))).toEqual({ left: 13, top: 14.5, right: 10 });
});
