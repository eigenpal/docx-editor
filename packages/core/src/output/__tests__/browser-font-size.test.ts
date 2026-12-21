import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { minimumFontPx } from '../browser-font-size.ts';
import { applyParagraphBorderStyle, paintedBorderThickness } from '../border-stroke-paint.ts';
import { paintSemanticLayoutWithAuthorSlots } from '../semantic-paint.ts';
import { elevenPointDefaults } from '../../layout/__tests__/fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

function paint(body: string) {
  const part = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!part.ok) throw new Error(part.reason);
  const layout = layoutSemanticDocument(part.part, 1, {
    measurer: createFixedMeasurer(6, 14),
    styleCascade: elevenPointDefaults(),
  });
  const container = document.createElement('div');
  return (minimumFontPx: number, marks = false, hint = false) => {
    const first = layout.pages[0]!.fragments[0]!;
    if (first.kind !== 'paragraph') throw new Error('Expected a paragraph');
    paintSemanticLayoutWithAuthorSlots(container, layout, {
      scale: 1,
      minimumFontPx,
      showParagraphMarks: marks,
      ...(hint ? { emptyTocPlaceholderIds: new Set([first.paragraphId]) } : {}),
    });
    return container.querySelector<HTMLElement>('.docx-paragraph-fragment')!;
  };
}

test('the 1 px probe detects a minimum at fractional browser zoom', () => {
  expect(minimumFontPx(0)).toBe(0);
  expect(minimumFontPx(1)).toBe(0);
  expect(minimumFontPx(NaN)).toBe(0);
  expect(minimumFontPx(15.984375)).toBe(16);
  expect(minimumFontPx(16)).toBe(16);
});

test('a changed browser minimum invalidates retained paint, without moving the paragraph', () => {
  const draw = paint('<w:p><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>small</w:t></w:r></w:p>');
  const normal = draw(0);
  expect(normal.style.transform).toBe('');
  const scaled = draw(16);
  expect(scaled).not.toBe(normal);
  expect(scaled.style.left).toBe(normal.style.left);
  expect(scaled.style.top).toBe(normal.style.top);
  expect(parseFloat(scaled.style.width)).toBeCloseTo(2 * parseFloat(normal.style.width));
  expect(scaled.style.transform).toBe('scale(0.5)');
  expect(scaled.querySelector<HTMLElement>('[data-start]')!.style.fontSize).toBe('16px');
  expect(draw(16)).toBe(scaled);
  expect(draw(8).style.transform).toBe('');
  expect(draw(0).querySelector<HTMLElement>('[data-start]')!.style.fontSize).toBe('8px');
});

for (const [name, content, selector] of [
  [
    'superscript',
    '<w:r><w:rPr><w:sz w:val="40"/><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r>',
    '[data-start]',
  ],
  [
    'a half-point superscript beside ordinary text',
    '<w:r><w:rPr><w:sz w:val="1"/><w:vertAlign w:val="superscript"/></w:rPr><w:t>x</w:t></w:r>' +
      '<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>abc</w:t></w:r>',
    '[data-start]',
  ],
  [
    'complex script',
    '<w:r><w:rPr><w:sz w:val="40"/><w:szCs w:val="14"/><w:rtl/></w:rPr><w:t>سلام</w:t></w:r>',
    '[data-start]',
  ],
  ['empty line', '<w:pPr><w:rPr><w:sz w:val="12"/></w:rPr></w:pPr>', '.docx-line'],
  [
    'equation script',
    '<m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>',
    '.docx-equation-text',
  ],
] as const) {
  test(`the smallest painted size determines the paragraph scale for ${name}`, () => {
    const draw = paint(`<w:p>${content}</w:p>`);
    const sizes = (element: HTMLElement) =>
      [...element.querySelectorAll<HTMLElement>(selector)].map((el) =>
        parseFloat(el.style.fontSize)
      );
    const before = sizes(draw(0));
    expect(Math.min(...before)).toBeLessThan(16);
    const scaled = draw(16);
    const after = sizes(scaled);
    expect(Math.min(...after)).toBeGreaterThanOrEqual(16);
    const factor = parseFloat(scaled.style.transform.slice(6));
    for (const [index, size] of after.entries()) expect(size * factor).toBeCloseTo(before[index]!);
  });
}

test('thin paragraph and run borders keep their visible thickness at a browser minimum', () => {
  const draw = paint(
    '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="2"/></w:pBdr></w:pPr>' +
      '<w:r><w:rPr><w:sz w:val="20"/><w:bdr w:val="single" w:sz="2"/></w:rPr><w:t>abc</w:t></w:r></w:p>'
  );
  for (const minimum of [0, 16, 24]) {
    const paragraph = draw(minimum);
    const factor = parseFloat(paragraph.style.transform.slice(6)) || 1;
    const pixel = parseFloat(paragraph.style.getPropertyValue('--docx-screen-pixel')) || 1;
    expect(pixel * factor).toBeCloseTo(1);
    const rules = paragraph.querySelectorAll<HTMLElement>(
      '.docx-paragraph-border, .docx-run-border'
    );
    expect(rules).toHaveLength(5);
    for (const rule of rules) {
      expect(
        Math.min(parseFloat(rule.style.width), parseFloat(rule.style.height)) * factor
      ).toBeCloseTo(1);
    }
  }
});

test('screen hairlines apply to simple border styles and preserve compound bands', () => {
  for (const style of ['ridge', 'groove', 'inset', 'outset']) {
    for (const factor of [1, 2, 3]) {
      const rule = document.createElement('div');
      const width = paintedBorderThickness(style, 0.25 * factor, factor);
      applyParagraphBorderStyle(rule, style, '445566', false, width, factor, factor);
      expect(parseFloat(rule.style.borderTopWidth) / factor).toBe(1);
      expect(rule.style.borderTopStyle).toBe(style);
    }
  }
  expect(paintedBorderThickness('single', 0.25)).toBe(1);
  expect(paintedBorderThickness('double', 0.75, 3)).toBe(0.75);
  expect(paintedBorderThickness('triple', 1.25, 3)).toBe(1.25);
});

test('break labels use their own size even beside larger text', () => {
  const draw = paint(
    '<w:p><w:pPr><w:rPr><w:sz w:val="48"/></w:rPr></w:pPr>' +
      '<w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>Heading</w:t><w:br w:type="page"/></w:r></w:p>'
  );
  const before = draw(0, true).querySelector<HTMLElement>('.docx-break-mark')!;
  const scaled = draw(16, true);
  const label = scaled.querySelector<HTMLElement>('.docx-break-mark')!;
  expect(parseFloat(label.style.fontSize)).toBeGreaterThanOrEqual(16);
  expect(
    parseFloat(label.style.fontSize) * parseFloat(scaled.style.transform.slice(6))
  ).toBeCloseTo(parseFloat(before.style.fontSize));
});

test('the empty table of contents hint fits its reserved line', () => {
  const draw = paint('<w:p><w:pPr><w:rPr><w:sz w:val="48"/></w:rPr></w:pPr></w:p>');
  const hint = (el: HTMLElement) => parseFloat(el.style.getPropertyValue('--docx-toc-empty-size'));
  const original = hint(draw(0, false, true));
  const scaled = draw(16, false, true);
  expect(hint(scaled)).toBeGreaterThanOrEqual(16);
  expect(hint(scaled) * parseFloat(scaled.style.transform.slice(6))).toBeCloseTo(original);
});
