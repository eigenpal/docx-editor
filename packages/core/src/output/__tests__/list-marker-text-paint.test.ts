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
import { paintSemanticLayout, paintSemanticLayoutWithAuthorSlots } from '../semantic-paint.ts';
import { PAINTED_TEXT_CSS } from '../painted-text-sheet.ts';

// List marker text (`w:lvlText`, CT_LevelText, ECMA-376 Part 1, 17.9.11) and the paragraph
// and line-break mark glyphs. The editable surface paints the text as an attribute that the
// engine's painted-text sheet draws as generated content: a text node near an empty editable
// line made the browser drop input-method composition there (#2227). Paint adopts that sheet
// itself, so no host stylesheet is needed. Standalone paint keeps the text nodes.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ITEM = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>';

function layoutList(levelText: string, underline: boolean) {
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
  return layoutSemanticDocument(read.part, 7, {
    measurer: createFixedMeasurer(6, 14),
    styleCascade: elevenPointDefaults(),
    numberingIndex: buildNumberingIndex(numbering.part.root),
  });
}

function paintList(
  levelText: string,
  { underline = false, surface = true }: { underline?: boolean; surface?: boolean } = {}
): HTMLElement {
  const layout = layoutList(levelText, underline);
  const container = document.createElement('div');
  if (surface) {
    paintSemanticLayoutWithAuthorSlots(container, layout, { scale: 1 });
  } else {
    paintSemanticLayout(container, layout, { scale: 1 });
  }
  return container.querySelector<HTMLElement>('.docx-list-marker')!;
}

test('the editable surface paints an empty list item marker with no DOM text', () => {
  const marker = paintList('%1.');
  expect(marker.textContent).toBe('');
  expect(marker.querySelector<HTMLElement>('[data-docx-marker-text]')!.dataset.docxMarkerText).toBe(
    '1.'
  );
});

test('standalone paint shows marker text as a text node', () => {
  const marker = paintList('%1.', { surface: false });
  expect(marker.textContent).toBe('1.');
  expect(marker.querySelector('[data-docx-marker-text]')).toBeNull();
});

test('the same container switches between the two forms', () => {
  // The marker form is part of the paint-reuse key, so a reused page never keeps the other.
  const layout = layoutList('%1.', false);
  const container = document.createElement('div');
  paintSemanticLayoutWithAuthorSlots(container, layout, { scale: 1 });
  expect(container.querySelector('.docx-list-marker')!.textContent).toBe('');
  paintSemanticLayout(container, layout, { scale: 1 });
  expect(container.querySelector('.docx-list-marker')!.textContent).toBe('1.');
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
  const marker = paintList('%1.', { underline: true });
  const host = marker.querySelector<HTMLElement>('[data-docx-marker-text]')!;
  expect(host.dataset.docxDeco).toBe('strike');
  expect(host.querySelector('*')).toBeNull();
  expect(marker.textContent).toBe('');
  const standalone = paintList('%1.', { underline: true, surface: false });
  expect(standalone.querySelector('[data-docx-deco="strike"]')!.textContent).toBe('1.');
});

test('the surface draws furniture text from a sheet that paint adopts, with no host stylesheet', () => {
  const layout = layoutList('%1.', false);
  const container = document.createElement('div');
  document.body.append(container);
  paintSemanticLayoutWithAuthorSlots(container, layout, { scale: 1 });
  expect(PAINTED_TEXT_CSS).toContain(
    '.docx-page) [data-docx-marker-text]::before { content: attr(data-docx-marker-text);'
  );
  const sheets = document.adoptedStyleSheets ?? [];
  const styles = [...document.querySelectorAll('style[data-docx-painted-text]')];
  // Constructed sheets where the browser has them, else one `<style>` element.
  expect(sheets.length + styles.length).toBeGreaterThan(0);
  container.remove();
});

test('paragraph and line-break marks follow the same two forms', () => {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>a</w:t><w:br/><w:t>b</w:t></w:r></w:p>` +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 7, { measurer: createFixedMeasurer(6, 14) });
  const glyphs = (surface: boolean) => {
    const container = document.createElement('div');
    const options = { scale: 1, showParagraphMarks: true };
    if (surface) paintSemanticLayoutWithAuthorSlots(container, layout, options);
    else paintSemanticLayout(container, layout, options);
    return ['.docx-paragraph-mark', '.docx-line-break-mark'].map((selector) => {
      const glyph = container.querySelector<HTMLElement>(selector)!;
      return [glyph.textContent, glyph.dataset.docxMarkerText ?? null];
    });
  };
  expect(glyphs(true)).toEqual([
    ['', '\u00b6'],
    ['', '\u21b5'],
  ]);
  expect(glyphs(false)).toEqual([
    ['\u00b6', null],
    ['\u21b5', null],
  ]);
});
