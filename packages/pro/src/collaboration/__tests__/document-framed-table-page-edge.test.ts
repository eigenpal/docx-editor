/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { checkPeers } from './document-form-peer-support.ts';

const paragraph = (text: string, properties = '') =>
  `<w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

// The page is 200 pt tall and its text ends at 180 pt. The 30 pt table starts at 160 pt.
const documentWith = (position: string, frame: string) => {
  const row = (text: string, height: number) =>
    `<w:tr><w:trPr><w:trHeight w:hRule="atLeast" w:val="${height}"/></w:trPr>` +
    `<w:tc>${paragraph(text, frame)}</w:tc></w:tr>`;
  return (
    paragraph('Lead') +
    `<w:tbl><w:tblPr>${position}<w:tblW w:w="5200" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="5200"/></w:tblGrid>' +
    row('First', 400) +
    row('Last', 200) +
    '</w:tbl>' +
    paragraph('Anchor') +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>'
  );
};

// w:framePr (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) positions the table through its paragraphs.
test.each([
  ['page', 3200],
  ['margin', 2800],
])('both editors keep a table in a %s-anchored frame whole in the bottom margin', async (a, y) => {
  const frame = `<w:framePr w:wrap="around" w:vAnchor="${a}" w:hAnchor="page" w:x="400" w:y="${y}"/>`;
  await checkPeers(documentWith('', frame), 15, [['Lead', 'First', 'Last', 'Anchor', 'After']], {
    checkTable(placed) {
      expect(placed.positioned).toBe(true);
      expect(placed.rows).toHaveLength(2);
    },
  });
});

// A table's own w:tblpPr (CT_TblPPr, §17.4.57) still breaks at the bottom margin.
test('both editors split a table with its own position at the bottom margin', async () => {
  const position =
    '<w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="401" w:tblpY="3201"/>';
  await checkPeers(documentWith(position, ''), 15, [
    ['Lead', 'First'],
    ['Last', 'Anchor', 'After'],
  ]);
});
