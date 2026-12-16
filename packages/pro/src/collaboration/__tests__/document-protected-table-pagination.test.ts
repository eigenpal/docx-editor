/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { test } from 'bun:test';
import { checkPeers } from './document-form-peer-support.ts';

const page =
  '<w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/>';

// Filling a FORMTEXT result (ECMA-376 Part 1 §17.16.5.22) or an inline
// w:sdt (CT_SdtRun, §17.5.2.31) keeps w:documentProtection (CT_DocProtect,
// §17.15.1.29) active. Neither editor can replace the surrounding table.
test('two editors fill protected fields in a fixed table and keep the same pages', async () => {
  const legacy =
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:enabled/><w:textInput/></w:ffData></w:fldChar></w:r>' +
    '<w:r><w:instrText> FORMTEXT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:t>Alpha</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const control =
    '<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Bravo</w:t></w:r></w:sdtContent></w:sdt>';
  const rows = Array.from({ length: 8 }, (_, i) => {
    const inner = i === 2 ? legacy : i === 3 ? control : '<w:r><w:t>Label</w:t></w:r>';
    return (
      '<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="atLeast"/></w:trPr>' +
      '<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="4300"/><w:vAlign w:val="bottom"/></w:tcPr>' +
      `<w:p>${inner}</w:p></w:tc></w:tr>`
    );
  });
  const form =
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblW w:type="dxa" w:w="4300"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4300"/></w:tblGrid>' +
    rows.join('') +
    `</w:tbl><w:p/><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Alpha', 'Bravo'], []], {
    settings: '<w:documentProtection w:edit="forms" w:enforcement="true"/>',
  });
});
