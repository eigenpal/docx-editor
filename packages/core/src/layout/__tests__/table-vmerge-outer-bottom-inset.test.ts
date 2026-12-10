// A merged cell's outer bottom rule sits where its last member's bottom border puts it.
//
// The bottom edge of a `w:vMerge` group (ECMA-376 Part 1 §17.4.84) is its last member's
// `w:tcBorders` bottom (§17.4.66). A thicker bottom border on the restart cell draws nothing,
// so it must not move the rule that does draw away from its neighbors' rule.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const geometry = { width: 612, height: 792, margin: { top: 40, bottom: 40, left: 40, right: 40 } };
const measurer = {
  measure: (text: string) => [...text].length * 5,
  lineMetrics: () => ({ height: 12, baseline: 10 }),
};
const rule = (side: string, size: number) =>
  `<w:${side} w:val="single" w:sz="${size}" w:space="0" w:color="000000"/>`;

function cell(properties: string, borders: string): string {
  return (
    `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${properties}` +
    `<w:tcBorders>${borders}</w:tcBorders></w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc>`
  );
}

/** The page y of the bottom strokes of the merged cell and of its neighbor in the last row. */
function bottomRules(headBottom: string): { merged: number; neighbor: number } {
  const row = (cells: string) =>
    `<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>${cells}</w:tr>`;
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:tbl>` +
    '<w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    row(cell('<w:vMerge w:val="restart"/>', headBottom) + cell('', '')) +
    row(cell('<w:vMerge/>', rule('bottom', 4)) + cell('', rule('bottom', 4))) +
    '</w:tbl><w:p/><w:sectPr/></w:body></w:document>';
  const loaded = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!loaded.ok) throw new Error(loaded.reason);
  const table = layoutSemanticDocument(loaded.part, 0, {
    geometry,
    measurer,
  }).pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  const strokeY = (rowIndex: number, gridColumn: number) => {
    const target = table.rows[rowIndex]!.cells.find(
      (candidate) => candidate.gridColumn === gridColumn
    )!;
    const stroke = target.borders?.strokes?.find((candidate) => candidate.side === 'bottom');
    if (!stroke) throw new Error('no bottom stroke');
    return target.box.y + stroke.y;
  };
  return { merged: strokeY(0, 0), neighbor: strokeY(1, 1) };
}

describe('merged cell outer bottom rule', () => {
  test('a thicker bottom border on the restart cell does not move the drawn rule', () => {
    const plain = bottomRules('');
    const thick = bottomRules(rule('bottom', 24));
    expect(thick.merged).toBeCloseTo(plain.merged, 3);
    expect(thick.merged).toBeCloseTo(thick.neighbor, 3);
  });
});
