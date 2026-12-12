/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { checkPeers } from './document-form-peer-support.ts';

test('both editors keep a table indent inside a shared text frame', async () => {
  const frame =
    '<w:framePr w:hAnchor="page" w:vAnchor="page" w:wrap="around" w:x="900" w:y="1200"/>';
  const paragraph = (text: string) =>
    `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
  const source =
    paragraph('Before') +
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="2400"/><w:tblInd w:type="dxa" w:w="180"/>' +
    '<w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr>${cell('Left')}${cell('Right')}</w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Before', 'Left', 'Right', 'After']], {
    checkTable(table) {
      expect(table.box.height).toBeCloseTo(12, 5);
      expect(table.box.y).toBeCloseTo(42, 5);
      expect(table.box.x).toBeCloseTo(24, 5);
      expect(table.rows[0]!.cells[1]!.box.x).toBeCloseTo(84, 5);
    },
  });
});
