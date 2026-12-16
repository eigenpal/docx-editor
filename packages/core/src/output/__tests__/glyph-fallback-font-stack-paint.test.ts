// Paint names the glyph fallback faces in a run's CSS font stack, right behind the alias of
// the face that layout shaped the run in. A character that face lacks then draws in the face
// that layout measured it in, not in a font the browser picks.
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { withGlyphFallbackAliases } from '../../layout/glyph-fallback-aliases.ts';
import type { TextMeasurer } from '../../layout/semantic-records.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { textRunBox } from '../semantic-paint-run-face.ts';
import { paintedFontFamily } from '../semantic-paint-font-family.ts';
import { DEFAULT_RUN_STYLE } from '../../layout/run-style.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: () => ({ height: 16, baseline: 12 }),
};

function paintedStack(
  fontAlias: (family: string) => string | undefined,
  text = 'abc ☐',
  rPr = ''
): string {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Brand Sans" w:hAnsi="Brand Sans" w:cs="Brand Sans"/>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const result = layoutSemanticDocument(read.part, 0, {
    measurer,
    geometry: { width: 400, height: 900, margin: { top: 10, bottom: 10, left: 10, right: 10 } },
  });
  const host = document.createElement('div');
  paintSemanticLayout(host, result, { scale: 1, fontAlias });
  return host.querySelector<HTMLElement>('.layout-run-text')!.style.fontFamily;
}

const families = (stack: string): string[] =>
  stack.split(',').map((family) => family.trim().replace(/^"|"$/g, ''));

test('the glyph fallback faces follow the alias of the run', () => {
  const stack = families(
    paintedStack(
      withGlyphFallbackAliases(
        (family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined),
        ['docx-symbols', 'docx-emoji']
      )
    )
  );
  expect(stack.slice(0, 4)).toEqual(['docx-brand', 'docx-symbols', 'docx-emoji', 'Brand Sans']);
});

test('a run with no alias names them behind its declared family', () => {
  const stack = families(paintedStack(withGlyphFallbackAliases(() => undefined, ['docx-symbols'])));
  expect(stack.slice(0, 2)).toEqual(['Brand Sans', 'docx-symbols']);
});

test('with no glyph fallback face held, the stack is the alias and the family', () => {
  const stack = families(
    paintedStack((family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined))
  );
  expect(stack.slice(0, 2)).toEqual(['docx-brand', 'Brand Sans']);
  expect(stack).not.toContain('docx-symbols');
});

// The shaper puts a face that declares the run's script first (`orderFacesForScript`), so a
// math face that only maps Arabic letters does not draw them isolated and wider (#2635).
test('the faces that declare the run script come first, as the shaper orders them', () => {
  const lookup = withGlyphFallbackAliases(
    (family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined),
    ['docx-symbols', 'docx-math', 'docx-arabic'],
    (alias, script) => alias === 'docx-arabic' && script === 'Arab'
  );
  const arabic = families(paintedStack(lookup, '\u0645\u0631\u062d\u0628\u0627', '<w:rtl/>'));
  expect(arabic.slice(0, 5)).toEqual([
    'docx-brand',
    'docx-arabic',
    'docx-symbols',
    'docx-math',
    'Brand Sans',
  ]);
  // Latin text keeps the fallback order.
  const latin = families(paintedStack(lookup));
  expect(latin.slice(0, 4)).toEqual(['docx-brand', 'docx-symbols', 'docx-math', 'docx-arabic']);
});

// A script that the shaper falls back per cluster keeps the held face order in layout, so
// paint keeps it too, even when a face declares that script.
test('a per-cluster script keeps the fallback order', () => {
  const lookup = withGlyphFallbackAliases(
    (family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined),
    ['docx-symbols', 'docx-math', 'docx-hebrew'],
    (alias, script) => alias === 'docx-hebrew' && script === 'Hebr'
  );
  const hebrew = families(paintedStack(lookup, 'שלום', '<w:rtl/>'));
  expect(hebrew.slice(0, 4)).toEqual(['docx-brand', 'docx-symbols', 'docx-math', 'docx-hebrew']);
});

// A run without a script item shapes in the script of its own complex-script text, or else
// in the default script, which falls back per cluster. Its stack keeps the same order.
test('a run without a script item keeps the order of the script it shapes in', () => {
  const lookup = withGlyphFallbackAliases(
    (family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined),
    ['docx-symbols', 'docx-math', 'docx-arabic'],
    (alias, script) => alias === 'docx-arabic' && script === 'Arab'
  );
  const style = { ...DEFAULT_RUN_STYLE, fontFamily: 'Brand Sans' };
  const arabic = paintedFontFamily(style, '\u0645\u0631\u062d\u0628\u0627', { fontAlias: lookup });
  expect(families(arabic!).slice(0, 4)).toEqual([
    'docx-brand',
    'docx-symbols',
    'docx-math',
    'docx-arabic',
  ]);
});

// The shaper draws a Latin letter, digit, or punctuation mark that the run's face lacks in the
// text face first (`TEXT_GLYPH_FALLBACK_FAMILY`). The alias of that face for Latin characters
// only leads the glyph fallback faces, so the browser draws those characters in it too, while
// a symbol still passes it and reaches the symbol face.
test('the text face for Latin characters leads the glyph fallback faces', () => {
  const lookup = withGlyphFallbackAliases(
    (family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined),
    ['docx-symbols', 'docx-math', 'docx-serif'],
    undefined,
    'docx-serif-latin'
  );
  expect(families(paintedStack(lookup, '1.2')).slice(0, 6)).toEqual([
    'docx-brand',
    'docx-serif-latin',
    'docx-symbols',
    'docx-math',
    'docx-serif',
    'Brand Sans',
  ]);
});

test('a run of a joining script keeps its script order without the Latin text face', () => {
  const lookup = withGlyphFallbackAliases(
    (family: string) => (family === 'Brand Sans' ? 'docx-brand' : undefined),
    ['docx-symbols', 'docx-arabic', 'docx-serif'],
    (alias, script) => alias === 'docx-arabic' && script === 'Arab',
    'docx-serif-latin'
  );
  const arabic = families(paintedStack(lookup, 'مرحبا 12', '<w:rtl/>'));
  expect(arabic.slice(0, 4)).toEqual(['docx-brand', 'docx-arabic', 'docx-symbols', 'docx-serif']);
  expect(arabic).not.toContain('docx-serif-latin');
});

test('a qualified family paints as a single quoted name', () => {
  const paint = (fontFamily: string) =>
    paintedFontFamily({ ...DEFAULT_RUN_STYLE, fontFamily }, 'Hello', {});
  expect(paint('Orchard (A3)')).toStartWith('"Orchard (A3)"');
  for (const bad of [
    'Orchard (A");color:red',
    'Orchard (A\\)',
    'Orchard (A\n)',
    'local(Orchard)',
  ]) {
    expect(paint(bad)).toBeNull();
  }
});

test('repeated run boxes keep their own face, text, highlight, and source position', () => {
  const style = { ...DEFAULT_RUN_STYLE, fontFamily: 'Brand Sans' };
  let alias = 'first-font';
  const ctx = { scale: 2, fontAlias: () => alias };
  const first = textRunBox(
    document,
    { ...style, color: '112233', highlight: 'yellow' },
    ctx,
    'X',
    12,
    2
  );
  first.dataset.start = '5';
  first.textContent = 'X';
  const second = textRunBox(document, style, ctx, 'Y', 12, 2);
  expect(second).not.toBe(first);
  expect(second.style.height).toBe('24px');
  expect(second.style.lineHeight).toBe('20px');
  expect(second.style.fontFamily).toContain('first-font');
  expect(second.style.color).toBe('');
  expect(second.style.backgroundColor).toBe('');
  expect(second.textContent).toBe('');
  expect(second.dataset.start).toBeUndefined();
  expect(second.dataset.highlight).toBeUndefined();
  alias = 'other-font';
  const third = textRunBox(document, style, ctx, 'X', 12, 2);
  expect(third.style.fontFamily).toContain('other-font');
  expect(third.style.fontFamily).not.toContain('first-font');
  expect(first.dataset.highlight).toBe('yellow');
  expect(first.style.fontFamily).toContain('first-font');
});
