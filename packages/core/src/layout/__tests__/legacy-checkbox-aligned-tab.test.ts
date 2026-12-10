// A legacy check box after a right tab stop.
//
// A legacy check box (`FORMCHECKBOX`, ECMA-376 Part 1 §17.16.5.20) is drawn as a box one font
// size wide, not as its placeholder glyph. A right tab stop (`w:tab`, §17.3.1.37, CT_TabStop;
// `w:val="right"`, ST_TabJc §17.18.84) aligns the end of the text after it at the stop. The
// box is that text, so it ends at the stop, and a stop at the right margin keeps the box on
// the line.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { layoutSemanticDocument, linesOf, type TextMeasurer } from '../index.ts';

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

/** One line: `Q`, a tab to a right stop at `stop` points, and `tail`, on a 200pt measure. */
function lay(stop: number, tail: string) {
  const paragraph =
    `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="${stop * 20}"/></w:tabs>` +
    `<w:spacing w:before="0" w:after="0"/></w:pPr>${run('<w:t>Q</w:t>')}${run('<w:tab/>')}${tail}</w:p>`;
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${paragraph}` +
      '<w:sectPr><w:pgSz w:w="4000" w:h="16000"/>' +
      '<w:pgMar w:top="0" w:bottom="0" w:left="0" w:right="0"/></w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return linesOf(layoutSemanticDocument(parsed.part, 1, { measurer }));
}

describe('a legacy check box after a right tab stop', () => {
  test.each([200, 199, 195])('ends at a stop at %ppt and stays on the line', (stop) => {
    const lines = lay(stop, CHECKBOX);
    expect(lines).toHaveLength(1);
    const box = lines[0]!.spans.find((span) => span.text === '☐')!;
    // The box is one font size (10pt) wide.
    expect(box.box.width).toBe(10);
    expect(box.box.x + box.box.width).toBeCloseTo(stop, 6);
  });

  test('takes the place of text of the same width', () => {
    const text = lay(195, run('<w:t>ab</w:t>'))[0]!.spans.at(-1)!;
    const box = lay(195, CHECKBOX)[0]!.spans.at(-1)!;
    expect(box.box.x).toBeCloseTo(text.box.x, 6);
  });
});
