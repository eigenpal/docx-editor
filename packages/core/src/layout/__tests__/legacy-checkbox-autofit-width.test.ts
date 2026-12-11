// A legacy check box in an automatically sized table cell.
//
// A legacy check box (`FORMCHECKBOX`, ECMA-376 Part 1 §17.16.5.20) advances by one line height
// of its face, not by the width of its placeholder glyph. An automatically sized cell (`w:tcW` with
// `w:type="auto"`, §17.4.71; `w:tblLayout` absent, §17.4.52) takes the width of its content,
// so it measures the box at that advance too, and the line that holds the box fits in the cell.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { layoutSemanticDocument, type TextMeasurer } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A glyph is half an em wide, so the placeholder glyph is narrower than the drawn box. */
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.15, baseline: style.fontSizePt * 0.9 }),
};

const RPR = '<w:rPr><w:sz w:val="20"/></w:rPr>';
const run = (inner: string) => `<w:r>${RPR}${inner}</w:r>`;
const CHECKBOX =
  run(
    '<w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val=""/><w:enabled/>' +
      '<w:checkBox><w:sizeAuto/><w:default w:val="0"/></w:checkBox></w:ffData></w:fldChar>'
  ) +
  run('<w:instrText> FORMCHECKBOX </w:instrText>') +
  run('<w:fldChar w:fldCharType="separate"/>') +
  run('<w:fldChar w:fldCharType="end"/>');

test('an automatically sized cell holds a legacy check box at its drawn width', () => {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>' +
      `<w:p>${run('<w:t xml:space="preserve">Email </w:t>')}${CHECKBOX}${run('<w:t xml:space="preserve"> Post </w:t>')}${CHECKBOX}</w:p>` +
      '</w:tc></w:tr></w:tbl><w:p/><w:sectPr><w:pgSz w:w="12000" w:h="16000"/>' +
      '<w:pgMar w:top="0" w:bottom="0" w:left="0" w:right="0"/></w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  const table = layoutSemanticDocument(parsed.part, 1, { measurer }).pages[0]!.fragments.find(
    (fragment) => fragment.kind === 'table'
  );
  if (table?.kind !== 'table') throw new Error('Missing table');
  const cell = table.rows[0]!.cells[0]!;
  const paragraph = cell.blocks[0]!;
  if (paragraph.kind !== 'paragraph') throw new Error('Missing paragraph');
  expect(paragraph.lines).toHaveLength(1);
  const boxes = paragraph.lines[0]!.spans.filter((span) => span.text === '☐');
  expect(boxes.map((box) => box.box.width)).toEqual([11.5, 11.5]);
});
