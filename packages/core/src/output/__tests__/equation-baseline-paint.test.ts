// Equation DOM baseline alignment: `m:oMath` (CT_OMath, ISO/IEC 29500-1 22.1.2.77) paints text
// nodes at layout's published baseline via a baseline strut rather than CSS `line-height`
// half-leading, so faces with non-zero `hhea.lineGap` and trimmed boxes stay aligned with rules
// and vertically stretched glyphs.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  layoutSemanticDocument,
  linesOf,
  type EquationGeometry,
  type EquationTextGeometry,
  type TextMeasurer,
} from '@docx-editor.dev/core/layout';
import { PAINTED_TEXT_CSS } from '../painted-text-sheet.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';

// A math face with non-zero lineGap: height = 1.2 em, baseline = 1.006 em (as in Latin Modern Math).
const lineGapMeasurer: TextMeasurer = {
  measure: (text, style) => Array.from(text).length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({
    height: style.fontSizePt * 1.2,
    baseline: style.fontSizePt * 1.006,
  }),
};

function paint(body: string, scale = 1) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">` +
      `<w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: lineGapMeasurer });
  const container = document.createElement('div');
  paintSemanticLayout(container, layout, { scale });
  const geometry = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!.geometry;
  return { container, geometry };
}

function textNodes(node: EquationGeometry): EquationTextGeometry[] {
  switch (node.kind) {
    case 'text':
    case 'fallback':
      return [node];
    case 'row':
      return node.items.flatMap(textNodes);
    case 'fraction':
      return [...textNodes(node.numerator), ...textNodes(node.denominator)];
    case 'radical':
      return [
        node.sign,
        ...textNodes(node.radicand),
        ...(node.degree ? textNodes(node.degree) : []),
      ];
    case 'bar':
    case 'borderBox':
      return textNodes(node.body);
    case 'delimiter':
      return [...node.fences, ...node.items.flatMap(textNodes)];
    case 'matrix':
      return node.rows.flat().flatMap(textNodes);
    case 'script':
      return [
        ...textNodes(node.base),
        ...(node.subscript ? textNodes(node.subscript) : []),
        ...(node.superscript ? textNodes(node.superscript) : []),
      ];
    case 'nary':
      return [
        node.operator,
        ...textNodes(node.body),
        ...(node.lowerLimit ? textNodes(node.lowerLimit) : []),
        ...(node.upperLimit ? textNodes(node.upperLimit) : []),
      ];
  }
}

test('the painted-text stylesheet places equation text baselines with a zero-width strut', () => {
  expect(PAINTED_TEXT_CSS).toContain('.docx-equation-text::before');
  expect(PAINTED_TEXT_CSS).toContain('.docx-equation-fallback:not([data-docx-customized])::before');
  expect(PAINTED_TEXT_CSS).toContain('var(--docx-eq-baseline, 0px)');
});

test('single text nodes, stretched signs, fraction parts, and fallbacks set --docx-eq-baseline', () => {
  const scale = 1.5;
  const { container, geometry } = paint(
    '<w:p><w:r><w:t>A</w:t></w:r><m:oMath>' +
      '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
      '<m:rad><m:deg/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad>' +
      '<m:unsupported><m:r><m:t>u</m:t></m:r></m:unsupported>' +
      '</m:oMath></w:p>',
    scale
  );
  const expected = textNodes(geometry);
  const painted = Array.from(
    container.querySelectorAll<HTMLElement>('.docx-equation-text, .docx-equation-fallback')
  );
  expect(painted).toHaveLength(expected.length);
  painted.forEach((element, index) => {
    expect(element.style.lineHeight).toBe('0');
    expect(Number.parseFloat(element.style.getPropertyValue('--docx-eq-baseline'))).toBeCloseTo(
      expected[index]!.baseline * scale,
      5
    );
  });
});

test('a spaced multi-atom text run sets line-height 0 and --docx-eq-baseline', () => {
  const scale = 1.25;
  const { container, geometry } = paint(
    '<w:p><m:oMath><m:r><m:t>a+b=c</m:t></m:r></m:oMath></w:p>',
    scale
  );
  const first = textNodes(geometry)[0]!;
  const span = container.querySelector<HTMLElement>('.docx-equation-text')!;
  expect(span.style.lineHeight).toBe('0');
  expect(Number.parseFloat(span.style.getPropertyValue('--docx-eq-baseline'))).toBeCloseTo(
    first.baseline * scale,
    5
  );
});

test('a host component in place of a fallback keeps the line height of the box, without the strut', () => {
  const scale = 1.5;
  const { container, geometry } = paint(
    '<w:p><m:oMath><m:unsupported><m:r><m:t>u</m:t></m:r></m:unsupported></m:oMath></w:p>',
    scale
  );
  const node = textNodes(geometry)[0]!;
  const element = container.querySelector<HTMLElement>('.docx-equation-fallback')!;
  expect(Number.parseFloat(element.style.getPropertyValue('--docx-eq-height'))).toBeCloseTo(
    node.box.height * scale,
    5
  );
  // The strut would push a block-level component one line below the box.
  expect(PAINTED_TEXT_CSS).not.toContain('.docx-equation-fallback::before');
  expect(PAINTED_TEXT_CSS).toContain(
    '.docx-equation-fallback[data-docx-customized] { line-height: var(--docx-eq-height) !important; }'
  );
});
