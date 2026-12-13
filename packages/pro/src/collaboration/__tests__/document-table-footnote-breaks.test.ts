/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { test } from 'bun:test';
import { checkPeers } from './document-form-peer-support.ts';
import { W } from './document-peer-support.ts';

const section =
  '<w:sectPr><w:pgSz w:w="8200" w:h="4200"/><w:pgMar w:left="600" w:right="600" w:top="400" w:bottom="400"/></w:sectPr>';
const paragraph = (label: string, extra = '', props = '') =>
  '<w:p><w:pPr>' +
  props +
  '<w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/></w:pPr>' +
  '<w:r><w:t>' +
  label +
  '</w:t>' +
  extra +
  '</w:r></w:p>';
const reference = '<w:footnoteReference w:id="1"/>';
const footnotes =
  '<w:footnotes xmlns:w="' +
  W +
  '">' +
  '<w:footnote w:type="separator" w:id="-1">' +
  paragraph('', '<w:separator/>') +
  '</w:footnote>' +
  '<w:footnote w:id="1">' +
  paragraph('Note', '<w:br/><w:t>More</w:t>') +
  '</w:footnote></w:footnotes>';
const table = (...rows: string[]) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
  rows.map((row) => '<w:tr><w:tc>' + row + '</w:tc></w:tr>').join('') +
  '</w:tbl>';

test('the first row and its note move together after concurrent edits', async () => {
  const body =
    table(paragraph('First')) +
    paragraph('Before').repeat(9) +
    table(paragraph('Cited', reference));
  await checkPeers(body + section, 15, [['First'], ['Cited']], { footnotes });
});

test('both editors reserve space below a nested table', async () => {
  const body = table(
    table(paragraph('Cited', reference)) + paragraph('Next').repeat(15) + paragraph('Last')
  );
  await checkPeers(body + section, 15, [['Cited'], ['Last']], { footnotes, footnotePage: 0 });
});

test('the reference moves within a row after a kept heading in both editors', async () => {
  const body = table(
    paragraph('Heading', '', '<w:keepNext/>'),
    paragraph('Before').repeat(9) +
      paragraph('') +
      paragraph('Cited', reference + '<w:br/><w:t>More</w:t>') +
      paragraph('Last')
  );
  await checkPeers(body + section, 11, [['Heading'], ['Cited', 'Last']], {
    footnotes,
    footnoteInContinuation: true,
  });
});
