// A legacy FORMCHECKBOX (ECMA-376 Part 1 §17.16.5.20) advances by one line height of the run's
// face at the check box size: its `w:size` (§17.16.29) or, with `w:sizeAuto` (§17.16.30), the
// run size. The advance does not come from the size alone or from the placeholder glyph.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import {
  layoutSemanticDocument,
  linesOf,
  type SemanticLayout,
  type TextMeasurer,
} from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** 'Tall' is 1.15 em per line and 'Short' 1.11 em; the ☐ glyph is half an em wide. */
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: (style) => {
    const em = style.fontFamily === 'Short' ? 1.11 : 1.15;
    return { height: style.fontSizePt * em, baseline: style.fontSizePt * 0.9 };
  },
};

const rpr = (sz: number, font: string) =>
  `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>` +
  `<w:sz w:val="${sz}"/></w:rPr>`;

/** FORMCHECKBOX as files store it; `size` is half-points, null for `w:sizeAuto`. */
function checkbox(size: number | null, sz: number, font: string): string {
  const sizing = size === null ? '<w:sizeAuto/>' : `<w:size w:val="${size}"/>`;
  const r = rpr(sz, font);
  return (
    `<w:r>${r}<w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val=""/><w:enabled/>` +
    `<w:checkBox>${sizing}<w:default w:val="0"/></w:checkBox></w:ffData>` +
    `</w:fldChar></w:r><w:r>${r}<w:instrText> FORMCHECKBOX </w:instrText></w:r>` +
    `<w:r>${r}<w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r>${r}<w:fldChar w:fldCharType="end"/></w:r>` +
    `<w:r>${r}<w:t>After</w:t></w:r>`
  );
}

function layout(runs: string): SemanticLayout {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p>${runs}</w:p>` +
      '<w:sectPr><w:pgSz w:w="8000" w:h="16000"/>' +
      '<w:pgMar w:top="0" w:bottom="0" w:left="0" w:right="0"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return layoutSemanticDocument(parsed.part, 1, { measurer });
}

/** The box span's advance and where the text after it starts. */
function advanceOf(runs: string): { box: number; after: number } {
  const spans = linesOf(layout(runs)).flatMap((line) => line.spans);
  const box = spans.find((span) => span.text === '☐')!;
  const after = spans.find((span) => span.text === 'After')!;
  return { box: box.box.width, after: after.box.x };
}

test('an explicit size advances by one line height of the run face at that size', () => {
  const { box, after } = advanceOf(checkbox(22, 16, 'Tall'));
  expect(box).toBeCloseTo(11 * 1.15, 6);
  expect(after).toBeCloseTo(11 * 1.15, 6);
});

test('an automatic size advances by one line height at the run size', () => {
  expect(advanceOf(checkbox(null, 20, 'Tall')).box).toBeCloseTo(10 * 1.15, 6);
});

test('the run face sets the advance', () => {
  expect(advanceOf(checkbox(40, 16, 'Short')).box).toBeCloseTo(20 * 1.11, 6);
  expect(advanceOf(checkbox(40, 16, 'Tall')).box).toBeCloseTo(20 * 1.15, 6);
});
