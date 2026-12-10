// A vertically merged cell in a table with cell spacing (`w:tblCellSpacing`, CT_TblWidth,
// ECMA-376 Part 1 §17.4.45) keeps every member's own `w:tcBorders` (CT_TcBorders, §17.4.66).
// The merge (`w:vMerge`, CT_VMerge, §17.4.84) draws its top from the restart cell, its left and
// right sides beside each row from that row's member, and its bottom from the last member.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const edge = (side: string, color: string) =>
  `<w:${side} w:val="single" w:sz="8" w:color="${color}"/>`;
const nil = (side: string) => `<w:${side} w:val="nil"/>`;

const cell = (text: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${tcPr}</w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const merged = (borders: string, restart: boolean) =>
  cell(
    restart ? 'm' : '',
    `<w:vMerge${restart ? ' w:val="restart"' : ''}/><w:tcBorders>${borders}</w:tcBorders>`
  );

function layoutTable(rows: readonly string[]): TableFragmentRecord {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/>` +
      `<w:tblCellSpacing w:w="100" w:type="dxa"/></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>` +
      `${rows.join('')}</w:tbl><w:p/></w:body></w:document>`,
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

interface Stroke {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/** The merged cell's strokes as `side color`, with their extent from the cell top. */
function strokesOf(table: TableFragmentRecord): Stroke[] {
  return (table.rows[0]!.cells[0]!.borders?.strokes ?? []).map((stroke) => ({
    name: `${stroke.side} ${stroke.color}`,
    start: stroke.y,
    end: stroke.y + stroke.height,
  }));
}

const names = (table: TableFragmentRecord, side: string) =>
  strokesOf(table)
    .map((stroke) => stroke.name)
    .filter((name) => name.startsWith(side))
    .sort();

test('the last member gives the bottom, and each member gives the sides beside its row', () => {
  const head = ['top', 'left', 'bottom', 'right'].map((side) => edge(side, '000000')).join('');
  const last = nil('left') + edge('bottom', 'FF0000') + edge('right', 'FF0000');
  const table = layoutTable([
    `<w:tr>${merged(head, true)}${cell('a')}</w:tr>`,
    `<w:tr>${merged(last, false)}${cell('b')}</w:tr>`,
  ]);
  expect(names(table, 'top')).toEqual(['top 000000']);
  expect(names(table, 'bottom')).toEqual(['bottom FF0000']);
  expect(names(table, 'left')).toEqual(['left 000000']);
  expect(names(table, 'right')).toEqual(['right 000000', 'right FF0000']);
  // The left rule stops at the second row, and the red right rule starts there.
  const secondRow = table.rows[1]!.box.y - table.rows[0]!.box.y;
  const find = (name: string) => strokesOf(table).find((stroke) => stroke.name === name)!;
  expect(find('left 000000').end).toBeLessThanOrEqual(secondRow + 1);
  expect(find('right FF0000').start).toBeGreaterThanOrEqual(secondRow - 1);
});

test('a middle member draws its own sides, and a member top border does not draw', () => {
  const head = edge('top', '000000') + edge('left', '000000') + edge('right', '000000');
  const middle = edge('top', '00B050') + edge('left', '0070C0') + edge('right', '0070C0');
  const table = layoutTable([
    `<w:tr>${merged(head, true)}${cell('a')}</w:tr>`,
    `<w:tr>${merged(middle, false)}${cell('b')}</w:tr>`,
    `<w:tr>${merged(head, false)}${cell('c')}</w:tr>`,
  ]);
  expect(names(table, 'left')).toContain('left 0070C0');
  expect(names(table, 'right')).toContain('right 0070C0');
  expect(names(table, 'top')).toEqual(['top 000000']);
  expect(names(table, 'bottom')).toEqual([]);
});

test("the merged cell's content clears the last member's bottom, not a later member's side", async () => {
  // A 12 pt left and bottom border on the last member only (`w:sz` is in eighths of a point).
  const thick = (side: string) => `<w:${side} w:val="single" w:sz="96" w:color="FF0000"/>`;
  const lines = Array.from({ length: 4 }, (_, i) => `<w:p><w:r><w:t>m${i}</w:t></w:r></w:p>`);
  const tall = (borders: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/><w:vMerge w:val="restart"/>` +
    `<w:tcBorders>${edge('top', '000000')}</w:tcBorders></w:tcPr>${lines.join('')}</w:tc>` +
    borders;
  const table = (memberBorders: string) =>
    layoutTable([
      `<w:tr>${tall('')}${cell('a')}</w:tr>`,
      `<w:tr>${merged(memberBorders, false)}${cell('b')}</w:tr>`,
    ]);
  const withEdges = table(thick('left') + thick('bottom'));
  const plain = table('');
  const head = withEdges.rows[0]!.cells[0]!;
  const blocks = head.blocks.map((block) => block.box);
  const bottom = strokesOf(withEdges).find((stroke) => stroke.name === 'bottom FF0000')!;
  expect(strokesOf(withEdges).some((stroke) => stroke.name === 'left FF0000')).toBe(true);
  const lastBlock = blocks[blocks.length - 1]!;
  expect(lastBlock.y + lastBlock.height).toBeLessThanOrEqual(head.box.y + bottom.start + 0.01);
  // The side insets come from the restart cell's row: the later member's left rule paints
  // beside its own row and leaves the text where it is.
  const plainBlocks = plain.rows[0]!.cells[0]!.blocks.map((block) => block.box);
  blocks.forEach((box, i) => expect(box.x).toBeCloseTo(plainBlocks[i]!.x, 6));
});
