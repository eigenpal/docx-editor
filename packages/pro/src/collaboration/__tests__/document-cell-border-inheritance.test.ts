/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { checkPeers } from './document-form-peer-support.ts';
import { W } from './document-peer-support.ts';

test('a cell reset exposes the table grid after concurrent edits and reopen', async () => {
  const edges = ['top', 'left', 'bottom', 'right']
    .map((side) => `<w:${side} w:val="none" w:sz="0" w:color="auto"/>`)
    .join('');
  const styles =
    `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="Grid">` +
    '<w:tblStylePr w:type="firstRow"><w:tcPr><w:tcBorders>' +
    '<w:top w:val="double" w:sz="12" w:color="990000"/>' +
    '</w:tcBorders></w:tcPr></w:tblStylePr></w:style></w:styles>';
  const source =
    '<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/>' +
    '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="112233"/></w:tblBorders>' +
    '<w:tblLook w:firstRow="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr><w:tc><w:tcPr><w:tcBorders>${edges}<w:tl2br w:val="single" w:sz="8"/>` +
    '</w:tcBorders></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:r><w:t>After</w:t></w:r></w:p>';
  await checkPeers(source, 15, [['Cell', 'After']], {
    styles,
    checkTable(table) {
      const cell = table.rows[0]!.cells[0]!;
      const edge = cell.borders?.strokes?.find((stroke) => stroke.side === 'top');
      expect(edge?.height).toBeCloseTo(0.5, 5);
      expect(edge?.color).toBe('112233');
      expect(cell.borders?.diagonals?.map((line) => line.direction)).toEqual(['tl2br']);
    },
  });
});

test('a vertical merge keeps the neighboring text below the shared border after edits', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblBorders><w:insideH w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/><w:tcBorders>' +
    '<w:bottom w:val="single" w:sz="12"/></w:tcBorders></w:tcPr>' +
    '<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr>' +
    '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>' +
    '<w:tc><w:p><w:r><w:t>Next</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:r><w:t>After</w:t></w:r></w:p>';
  await checkPeers(source, 15, [['Cell', 'Next', 'After']], {
    checkTable(table) {
      const row = table.rows[1]!;
      expect(row.cells[1]!.blocks[0]!.box.y - row.box.y).toBeCloseTo(1.5, 5);
    },
  });
});

// A `single` rule with `w:sz="0"` (CT_Border, ECMA-376 Part 1 §17.3.4) paints a hairline and
// reserves no height. The two-eighth rule beside it sets the band of the whole row. Both editors
// and the reopened file must agree.
test('zero-width cell borders keep equal rows after concurrent edits and reopen', async () => {
  const cell = (size: number, content: string) =>
    '<w:tc><w:tcPr><w:tcBorders>' +
    ['top', 'bottom'].map((side) => `<w:${side} w:val="single" w:sz="${size}"/>`).join('') +
    `</w:tcBorders></w:tcPr>${content}</w:tc>`;
  const row = (text: string) =>
    `<w:tr>${cell(2, '<w:p/>')}${cell(0, `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)}</w:tr>`;
  const source =
    '<w:tbl><w:tblPr><w:tblBorders><w:insideH w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `${row('First')}${row('Second')}</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>`;
  await checkPeers(source, 15, [['First', 'Second', 'After']], {
    checkTable(table) {
      const second = table.rows[1]!;
      for (const [index, cell] of second.cells.entries()) {
        expect(cell.blocks[0]!.box.y - second.box.y).toBeCloseTo(0.25, 5);
        const rules = (table.rows[0]!.cells[index]!.borders?.strokes ?? []).filter(
          (stroke) => stroke.side === 'top' || stroke.side === 'bottom'
        );
        expect(rules.length).toBeGreaterThan(0);
        for (const stroke of rules) expect(stroke.height).toBeCloseTo(0.25, 5);
      }
    },
  });
});
