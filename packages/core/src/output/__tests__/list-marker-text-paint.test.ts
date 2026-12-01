import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  buildNumberingIndex,
  createFixedMeasurer,
  layoutSemanticDocument,
} from '@docx-editor.dev/core/layout';
import { elevenPointDefaults } from '../../layout/__tests__/fixtures/eleven-point-defaults.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';

// List marker text (`w:lvlText`, CT_LevelText, ECMA-376 Part 1, 17.9.11) is painted as an
// attribute that the core stylesheet draws as generated content. A marker text node near an
// empty editable line made the browser drop input-method composition there (#2227).
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ITEM = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>';

function paintList(levelText: string, underline = false): HTMLElement {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${ITEM}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const numbering = readOoxmlPart(
    `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1">` +
      `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>` +
      `<w:lvlText w:val="${levelText}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>` +
      `${underline ? '<w:rPr><w:u w:val="single"/><w:strike/></w:rPr>' : ''}</w:lvl>` +
      `</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
    { name: '/word/numbering.xml', contentType: 'app/xml' }
  );
  if (!numbering.ok) throw new Error(numbering.reason);
  const layout = layoutSemanticDocument(read.part, 7, {
    measurer: createFixedMeasurer(6, 14),
    styleCascade: elevenPointDefaults(),
    numberingIndex: buildNumberingIndex(numbering.part.root),
  });
  const container = document.createElement('div');
  paintSemanticLayout(container, layout, { scale: 1 });
  return container.querySelector<HTMLElement>('.docx-list-marker')!;
}

test('an empty list item paints its marker with no DOM text', () => {
  const marker = paintList('%1.');
  expect(marker.textContent).toBe('');
  expect(marker.querySelector<HTMLElement>('[data-docx-marker-text]')!.dataset.docxMarkerText).toBe(
    '1.'
  );
});

test('file-supplied marker text stays an inert attribute value', () => {
  // Markup and quote characters reach the attribute verbatim and never become elements.
  const marker = paintList(`&lt;b&gt;&quot;%1'\\`);
  expect(marker.querySelector('b')).toBeNull();
  expect(marker.textContent).toBe('');
  expect(marker.querySelector<HTMLElement>('[data-docx-marker-text]')!.dataset.docxMarkerText).toBe(
    `<b>"1'\\`
  );
});

test('a decorated marker puts the text inside its innermost decoration layer', () => {
  // Underline and strike nest two layers; generated content inherits both decorations.
  const marker = paintList('%1.', true);
  const host = marker.querySelector<HTMLElement>('[data-docx-marker-text]')!;
  expect(host.dataset.docxDeco).toBe('strike');
  expect(host.querySelector('*')).toBeNull();
  expect(marker.textContent).toBe('');
});
