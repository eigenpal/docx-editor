/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { test } from 'bun:test';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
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

test('both editors keep a note below a floating table and above the next section', async () => {
  const floating =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:vertAnchor="page" w:tblpX="0" w:tblpY="800"/>' +
    '<w:tblW w:w="7000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="7000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="2200"/></w:trPr><w:tc>' +
    paragraph('Cited', reference) +
    '</w:tc></w:tr></w:tbl>';
  const end =
    '<w:p><w:pPr><w:spacing w:line="280" w:lineRule="exact"/>' + section + '</w:pPr></w:p>';
  const body = floating + paragraph('Anchor') + end + paragraph('Next') + section;
  await checkPeers(body, 14, [['Cited', 'Anchor'], ['Next']], { footnotes, footnotePage: 0 });
});

// `w:keepNext` (CT_OnOff, ECMA-376 Part 1 §17.3.1.15) before double-spaced text. The 44 points
// below the spacers hold the two rows and the glyphs of that text, but not its line spacing.
for (const [mode, labels] of [
  [15, [['Cited'], ['Kept', 'After', 'Last']]],
  [14, [['Cited', 'Kept', 'After'], ['Last']]],
] as const) {
  test(`both editors place a kept table with the text below it above a note in mode ${mode}`, async () => {
    const keep = '<w:keepNext/><w:keepLines/>';
    const rows = table(paragraph('First', '', keep), paragraph('Kept', '', keep));
    const after = paragraph('After').replace(
      'w:line="280" w:lineRule="exact"',
      'w:line="480" w:lineRule="auto"'
    );
    const body =
      table(paragraph('Cited', reference)) +
      paragraph('Before').repeat(5) +
      rows +
      after +
      paragraph('Last');
    await checkPeers(
      body + section,
      mode,
      labels.map((names) => [...names]),
      { footnotes, footnotePage: 0, measurer: createFixedMeasurer(6, 14) }
    );
  });
}
