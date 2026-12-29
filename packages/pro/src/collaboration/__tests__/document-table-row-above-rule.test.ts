/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The w:bottom (CT_Border, ECMA-376 Part 1 §17.4.3) of a row can be wider than the table's
// w:insideH (CT_Border, §17.4.22). The wider rule uses the top cell margin (w:tblCellMar,
// CT_TblCellMar, §17.4.42) of the next row. Both editors and the reopened file must agree.
import { expect, test } from 'bun:test';
import { checkPeers } from './document-form-peer-support.ts';
import { W } from './document-peer-support.ts';

const RULE = '<w:tcBorders><w:bottom w:val="single" w:sz="12" w:color="auto"/></w:tcBorders>';
const line = (text: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="230" w:lineRule="exact"/></w:pPr>' +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;
const source = (style: string, tcPr: string) => {
  const row = (text: string, borders = '') =>
    `<w:tr><w:tc><w:tcPr>${borders}</w:tcPr>${line(text)}</w:tc>` +
    `<w:tc><w:tcPr>${borders}</w:tcPr>${line('')}</w:tc></w:tr>`;
  return (
    `<w:tbl><w:tblPr>${style}<w:tblBorders><w:insideH w:val="single" w:sz="2" w:color="auto"/></w:tblBorders>` +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="57" w:type="dxa"/>' +
    '<w:bottom w:w="85" w:type="dxa"/></w:tblCellMar><w:tblLook w:firstRow="1"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `${row('Head', tcPr)}${row('Item')}${row('Last')}</w:tbl>${line('After')}`
  );
};
const styles =
  `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="Grid">` +
  `<w:tblStylePr w:type="firstRow"><w:tcPr>${RULE}</w:tcPr></w:tblStylePr></w:style></w:styles>`;

for (const [mode, name, body] of [
  [15, 'table style', source('<w:tblStyle w:val="Grid"/>', '')],
  [14, 'cell', source('', RULE)],
] as const)
  test(`a wide bottom rule from the ${name} keeps the row pitch after concurrent edits, undo, and reopen (mode ${mode})`, async () => {
    await checkPeers(body, mode, [['Head', 'Item', 'After']], {
      styles,
      checkTable(table) {
        const tops = table.rows.map((row) => {
          const block = row.cells[0]!.blocks[0]!;
          if (block.kind !== 'paragraph') throw new Error('Missing paragraph');
          return block.lines[0]!.box.y;
        });
        expect(tops[1]! - tops[0]!).toBeCloseTo(18.85, 5);
        expect(tops[2]! - tops[1]!).toBeCloseTo(18.85, 5);
      },
    });
  });
