import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

// Every cell of a row ends its content above the row's largest bottom margin
// (`w:tcMar` bottom, ECMA-376 Part 1 §17.4.2), as it starts below the largest top margin.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function layoutRow(cells: readonly string[]): TableFragmentRecord {
  const xml = `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>
    <w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/></w:tblCellMar>
    </w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
    <w:tr>${cells.join('')}</w:tr></w:tbl></w:body></w:document>`;
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  const result = layoutSemanticDocument(parsed.part, 0, {
    geometry: { width: 400, height: 400, margin: { top: 10, right: 10, bottom: 10, left: 10 } },
    measurer: createFixedMeasurer(5, 12),
  });
  return result.pages[0]!.fragments.find(
    (item): item is TableFragmentRecord => item.kind === 'table'
  )!;
}

const cell = (bottom: number, lines: number, vAlign = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/><w:tcMar><w:bottom w:w="${bottom}" w:type="dxa"/></w:tcMar>` +
  `${vAlign ? `<w:vAlign w:val="${vAlign}"/>` : ''}</w:tcPr>` +
  Array.from({ length: lines }, (_, i) => `<w:p><w:r><w:t>L${i}</w:t></w:r></w:p>`).join('') +
  '</w:tc>';

const height = (cells: readonly string[]) => layoutRow(cells).rows[0]!.box.height;

test('a row is its tallest content plus its largest bottom margin', () => {
  const tallest = height([cell(0, 1), cell(0, 3)]);
  // 3 lines with no bottom margin beside 1 line with a 15 pt bottom margin.
  expect(height([cell(300, 1), cell(0, 3)])).toBeCloseTo(tallest + 15, 6);
  expect(height([cell(0, 3), cell(300, 1)])).toBeCloseTo(tallest + 15, 6);
  expect(height([cell(100, 3), cell(300, 3)])).toBeCloseTo(tallest + 15, 6);
});

test('a bottom-aligned cell ends its text above the row largest bottom margin', () => {
  const table = layoutRow([cell(300, 1), cell(0, 1, 'bottom')]);
  const [first, second] = table.rows[0]!.cells;
  expect(table.rows[0]!.box.height).toBeCloseTo(height([cell(0, 1), cell(0, 1)]) + 15, 6);
  expect(second!.blocks[0]!.box.y).toBeCloseTo(first!.blocks[0]!.box.y, 6);
});
