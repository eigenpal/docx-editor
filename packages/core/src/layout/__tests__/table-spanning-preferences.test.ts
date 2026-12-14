import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';

function cell(width: number, span: number, text: string) {
  const content =
    text === 'revised'
      ? '<w:del w:id="1" w:author="A"><w:r><w:delText>abcdefghij</w:delText></w:r></w:del>' +
        '<w:ins w:id="2" w:author="B"><w:r><w:t xml:space="preserve"> B</w:t></w:r></w:ins>'
      : `<w:r><w:t>${text}</w:t></w:r>`;
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
    (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
    `</w:tcPr><w:p>${content}</w:p></w:tc>`
  );
}

function layout(
  label = 'B',
  end = 1200,
  mode = 15,
  fixed = false,
  displayMode: 'all-markup' | 'original' | 'proposed' = 'all-markup'
) {
  const part = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:tbl><w:tblPr>` +
      '<w:tblW w:w="3600" w:type="dxa"/>' +
      (fixed ? '<w:tblLayout w:type="fixed"/>' : '') +
      '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
      `<w:tr>${cell(1500, 1, 'A')}${cell(2700, 2, label)}</w:tr>` +
      `<w:tr>${cell(3000, 2, 'C')}${cell(end, 1, 'D')}</w:tr>` +
      '</w:tbl></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!part.ok) throw Error(part.reason);
  const table = layoutSemanticDocument(part.part, 1, {
    compatibilityMode: mode,
    displayMode,
    measurer: {
      measure: (text) => text.length * 10,
      lineMetrics: () => ({ height: 14, baseline: 11 }),
    },
  }).pages[0]!.fragments[0]!;
  if (table.kind !== 'table') throw Error('Missing table');
  const [first, second] = table.rows;
  const left = first!.cells[0]!.box.width;
  const right = second!.cells[1]!.box.width;
  return { left, right, middle: second!.cells[0]!.box.width - left, total: table.box.width };
}

test('overlapping spans resolve a column without an individual width', () => {
  for (const mode of [14, 15]) {
    const { left, middle, right, total } = layout('B', 1200, mode);
    // Both rows state 75 / 75 / 60 pt. Shrink 30 pt from the 190 pt
    // above the two outer cells' 10 pt minimums.
    expect(total).toBeCloseTo(180, 5);
    expect(left).toBeCloseTo(75 - (30 * 65) / 190, 5);
    expect(middle).toBeCloseTo(75 - (30 * 75) / 190, 5);
    expect(right).toBeCloseTo(60 - (30 * 50) / 190, 5);
  }
});

test('a wider word in a spanning cell keeps more of the shared columns', () => {
  const ordinary = layout();
  const wide = layout('abcdefghij');
  expect(wide.left).toBeLessThan(ordinary.left);
  expect(wide.middle + wide.right).toBeGreaterThanOrEqual(100);
  expect(wide.total).toBeCloseTo(180, 5);
});

test('a conflicting width or fixed layout keeps the original grid calculation', () => {
  for (const actual of [layout('B', 1220), layout('B', 1200, 15, true)]) {
    expect(actual.total).toBeCloseTo(180, 5);
    expect(actual.left).toBeGreaterThan(actual.middle);
  }
});

test('hidden edits in a spanning cell reserve the same widths in each view', () => {
  const all = layout('revised');
  expect(all.left).toBeLessThan(layout().left);
  expect(layout('revised', 1200, 15, false, 'proposed')).toEqual(all);
  expect(layout('revised', 1200, 15, false, 'original')).toEqual(all);
});
