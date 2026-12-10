// A table's last exact row puts its bottom rule below its authored height when the row has a
// merge continuation (`w:vMerge`, ECMA-376 Part 1 §17.4.84) and a cell without a rule
// (`w:tcBorders/w:bottom`, §17.4.3), as a row without a merge does.
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rule = (side: string) =>
  `<w:tcBorders><w:${side} w:val="single" w:sz="24" w:space="0" w:color="000000"/></w:tcBorders>`;
const cell = (text: string, props = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/>${props}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (...cells: string[]) =>
  `<w:tr><w:trPr><w:trHeight w:val="500" w:hRule="exact"/></w:trPr>${cells.join('')}</w:tr>`;

function document(merged: boolean): string {
  const head = merged ? '<w:vMerge w:val="restart"/>' : '';
  const tail = merged ? '<w:vMerge/>' : '';
  return (
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="3600" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid>` +
    row(cell('a', head), cell('x')) +
    row(cell('', tail + rule('bottom')), cell('y')) +
    `</w:tbl><w:p><w:r><w:t>AFTER</w:t></w:r></w:p>` +
    `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>` +
    `</w:body></w:document>`
  );
}

for (const merged of [false, true])
  test(`the closing rule of an exact last row sits below it (${merged ? 'merge continuation' : 'no merge'})`, () => {
    const read = readOoxmlPart(document(merged), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!read.ok) throw new Error(read.reason);
    const part = read.part;
    const result = layoutSemanticDocument(part, 0, { measurer: createFixedMeasurer(5, 12) });
    const table = result.pages[0]!.fragments.find((f) => f.kind === 'table');
    if (!table || table.kind !== 'table') throw new Error('The table is missing');
    // Two 25pt exact rows, then the 3pt closing rule below the second row.
    const lastRow = table.rows.at(-1)!;
    expect(lastRow.box.height).toBeCloseTo(25 + 3, 6);
    const after = result.pages[0]!.fragments.find(
      (f) => f.kind === 'paragraph' && f.lines.some((l) => l.spans.some((s) => s.text === 'AFTER'))
    );
    expect(after?.box.y).toBeCloseTo(table.box.y + table.box.height, 6);
  });
