// Text that w:vanish (CT_OnOff, ECMA-376 Part 1, 17.3.2.41) hides is no content for the cell end
// mark. A run default, a style, or the run itself can state it, and a nearer one turns it off.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { hasShownRunContent } from '../cell-end-paragraph-content.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function load(xml: string, name: string): OoxmlElement {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part.root;
}
const styles = (defaults = '', hidden = '') =>
  buildStyleCascadeTable(
    load(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="20"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>` +
        `<w:style w:type="paragraph" w:styleId="Plain"><w:rPr><w:b/></w:rPr></w:style>` +
        `<w:style w:type="paragraph" w:styleId="Hidden"><w:rPr><w:b/>${hidden}</w:rPr></w:style>` +
        `<w:style w:type="character" w:styleId="HiddenText"><w:rPr>${hidden}</w:rPr></w:style></w:styles>`,
      '/word/styles.xml'
    )
  );
const paragraph = (style: string, run = '') =>
  load(
    `<w:p xmlns:w="${W}"><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>Text</w:t></w:r></w:p>`,
    '/word/document.xml'
  );

const VANISH = '<w:vanish/>';
const SHOWN = '<w:vanish w:val="0"/>';

test('without a style that hides text, only the run can hide it', () => {
  for (const table of [styles(), undefined]) {
    expect(hasShownRunContent(paragraph('Plain'), table)).toBe(true);
    expect(hasShownRunContent(paragraph('Plain', '<w:b/>'), table)).toBe(true);
    expect(hasShownRunContent(paragraph('Plain', VANISH), table)).toBe(false);
    expect(hasShownRunContent(paragraph('Plain', SHOWN), table)).toBe(true);
  }
});

test('a style that hides text applies to the runs that take it', () => {
  const table = styles('', VANISH);
  expect(hasShownRunContent(paragraph('Plain'), table)).toBe(true);
  expect(hasShownRunContent(paragraph('Hidden'), table)).toBe(false);
  expect(hasShownRunContent(paragraph('Hidden', SHOWN), table)).toBe(true);
  expect(hasShownRunContent(paragraph('Plain', '<w:rStyle w:val="HiddenText"/>'), table)).toBe(
    false
  );
});

test('a run default that hides text applies to every run', () => {
  const table = styles(VANISH);
  expect(hasShownRunContent(paragraph('Plain'), table)).toBe(false);
  expect(hasShownRunContent(paragraph('Plain', SHOWN), table)).toBe(true);
});
