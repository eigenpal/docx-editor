// The paragraph right after a floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57)
// takes no automatic space before (`w:spacing` `w:beforeAutospacing`, 17.3.1.33). An authored
// measurement stays, the next paragraph keeps its automatic space, and an in-flow table changes
// nothing.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const AUTO = '<w:spacing w:before="100" w:beforeAutospacing="1" w:after="0"/>';
const AUTHORED = '<w:spacing w:before="280" w:after="0"/>';
const paragraph = (text: string, spacing = '<w:spacing w:before="0" w:after="0"/>') =>
  `<w:p><w:pPr>${spacing}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = (floating: boolean) =>
  `<w:tbl><w:tblPr>${floating ? '<w:tblpPr w:vertAnchor="text" w:tblpY="0"/>' : ''}` +
  '<w:tblW w:w="1200" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr>${paragraph('Cell')}</w:tc></w:tr></w:tbl>`;

/** The first line box of each text. */
function linesByText(body: string): Map<string, { y: number; height: number }> {
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
    geometry: { width: 120, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const boxes = new Map<string, { y: number; height: number }>();
  for (const line of linesOf(layout)) {
    const text = line.spans.map((span) => span.text).join('');
    if (!boxes.has(text)) boxes.set(text, line.box);
  }
  return boxes;
}

/** The space between the bottom of `above` and the top of `below`. */
function gap(body: string, above: string, below: string): number {
  const boxes = linesByText(body);
  return boxes.get(below)!.y - (boxes.get(above)!.y + boxes.get(above)!.height);
}

test('the paragraph after a floating table drops only its automatic space before', () => {
  const lead = paragraph('Lead');
  const auto = lead + table(true) + paragraph('Target', AUTO) + paragraph('Next', AUTO);
  // The table floats beside Target, which sits right below Lead. The next paragraph keeps its
  // automatic 14 pt.
  expect(gap(auto, 'Lead', 'Target')).toBeCloseTo(0, 6);
  expect(gap(auto, 'Target', 'Next')).toBeCloseTo(14, 6);

  const authored = lead + table(true) + paragraph('Target', AUTHORED);
  expect(gap(authored, 'Lead', 'Target')).toBeCloseTo(14, 6);
});

test('the paragraph after an in-flow table keeps its automatic space before', () => {
  const body = paragraph('Lead') + table(false) + paragraph('Target', AUTO);
  expect(gap(body, 'Cell', 'Target')).toBeCloseTo(14, 6);
});
