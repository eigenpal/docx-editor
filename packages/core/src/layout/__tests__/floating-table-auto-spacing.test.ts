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
function linesByText(
  body: string,
  compatibilityMode = 15
): Map<string, { y: number; height: number }> {
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode,
    geometry: { width: 120, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const boxes = new Map<string, { y: number; height: number }>();
  for (const line of linesOf(layout)) {
    const text = line.spans.map((span) => span.text).join('');
    if (!boxes.has(text)) boxes.set(text, line.box);
  }
  return boxes;
}

// A numeric table position encodes its offset plus one twip.
const bandAt = (topPt: number) =>
  '<w:tbl><w:tblPr>' +
  `<w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="${topPt * 20 + 1}"/>` +
  '<w:tblW w:w="2400" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>' +
  '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="800"/></w:trPr>' +
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraph('Cell')}</w:tc></w:tr></w:tbl>`;
const DOUBLE = '<w:spacing w:before="0" w:after="0" w:lineRule="auto" w:line="480"/>';

test('a floating table can use the space below a double-spaced line', () => {
  // The table starts inside the extra space below the text.
  for (const text of ['Target', '']) {
    const body = bandAt(18) + paragraph(text, DOUBLE) + paragraph('Next');
    const lines = linesByText(body);
    expect(lines.get(text)!.y).toBeCloseTo(0, 6);
    const single = linesByText(paragraph(text)).get(text)!;
    expect(lines.get(text)!.height).toBeCloseTo(2 * single.height, 6);
    expect(lines.get('Next')!.y).toBeCloseTo(58, 6);
    expect(linesByText(body, 14).get(text)!.y).toBeCloseTo(58, 6);
  }
});

test('the table moves a line that crosses its top, including an exact line', () => {
  const exact = '<w:spacing w:before="0" w:after="0" w:lineRule="exact" w:line="480"/>';
  expect(linesByText(bandAt(10) + paragraph('Target', DOUBLE)).get('Target')!.y).toBeCloseTo(50, 6);
  expect(linesByText(bandAt(18) + paragraph('Target', exact)).get('Target')!.y).toBeCloseTo(58, 6);
});

test('a later table anchor counts only the lines that must move below the table', () => {
  const body = paragraph('Above', DOUBLE) + paragraph('Below') + bandAt(18) + paragraph('Anchor');
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
    geometry: { width: 120, height: 90, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  expect(layout.pages).toHaveLength(1);
  const lines = [...linesOf(layout)];
  const line = (text: string) => lines.find((row) => row.spans[0]?.text === text)!.box;
  expect(line('Above').y).toBeCloseTo(0, 6);
  expect(line('Below').y).toBeCloseTo(58, 6);
  expect(line('Anchor').y).toBeCloseTo(line('Below').y + line('Below').height, 6);
});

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
