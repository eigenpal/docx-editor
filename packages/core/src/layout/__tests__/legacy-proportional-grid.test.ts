import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';

const text = (n: number) => 'x '.repeat(n - 1) + 'xx';
const paragraph = (t: string) =>
  `<w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${t}</w:t></w:r></w:p>`;
const margins = (name: string, w: number) =>
  `<w:${name}><w:left w:w="${w}" w:type="dxa"/><w:right w:w="${w}" w:type="dxa"/></w:${name}>`;
function table(first: string, second: string, heading: string, mode = 14) {
  const cell = (t: string) =>
    `<w:tc><w:tcPr>${margins('tcMar', 120)}</w:tcPr>${paragraph(t)}</w:tc>`;
  const parsed = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      `<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblInd w:w="0" w:type="dxa"/>${margins('tblCellMar', 60)}</w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="6320"/><w:gridCol w:w="3160"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${paragraph(heading)}</w:tc></w:tr>` +
      `<w:tr>${cell(first)}${cell(second)}</w:tr></w:tbl><w:p/>` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw Error(parsed.reason);
  const layout = layoutSemanticDocument(parsed.part, 1, {
    measurer: createFixedMeasurer(6, 14),
    compatibilityMode: mode,
    geometry: { width: 612, height: 792, margin: { top: 72, right: 72, bottom: 72, left: 72 } },
  });
  const result = layout.pages[0]!.fragments.find((f) => f.kind === 'table')!;
  return result.rows[1]!.cells.map((c) => c.box);
}

test('a legacy AutoFit grid keeps verified proportions and the first row origin', () => {
  // A 468 pt column plus 3 pt on each side. Unwrapped widths are 600 and 300 pt.
  const [left, right] = table(text(49), text(24), 'Heading');
  expect(left!.x).toBeCloseTo(-3);
  expect(left!.width).toBeCloseTo(316);
  expect(right!.width).toBeCloseTo(158);
  // A wide merged row can fill the column even when both ordinary cells fit.
  expect(table(text(9), text(4), text(45))[0]!.width).toBeCloseTo(316);
});

test('AutoFit lets changed content, word minimums, and modern placement override a saved grid', () => {
  expect(table(text(9), text(4), 'Heading')[0]!.width).toBeLessThan(316);
  expect(table(text(49), 'x'.repeat(30), 'Heading')[1]!.width).toBeGreaterThan(180);
  expect(table(text(49), text(24), 'Heading', 15)[0]!.x).toBeCloseTo(0);
});
