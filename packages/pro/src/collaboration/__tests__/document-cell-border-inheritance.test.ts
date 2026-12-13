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
