import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
} from '@docx-editor.dev/core/store';
import { layoutSemanticDocument, linesOf, type TextMeasurer } from '@docx-editor.dev/core/layout';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { mountEquationGeometry } from '../semantic-paint-equation.ts';

const ASCENT = 1946 / 2048;
const DESCENT = 455 / 2048;
/** Every glyph reaches the lowercase top and does not descend. */
const LOWERCASE_TOP = 973 / 2048;
const fontBox: TextMeasurer = {
  measure: (text, style) => Array.from(text).length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({
    height: style.fontSizePt * (ASCENT + DESCENT),
    baseline: style.fontSizePt * ASCENT,
  }),
};
const inked: TextMeasurer = {
  ...fontBox,
  textOutline: (text, style) => ({
    path: null,
    ink: {
      left: 0,
      top: -style.fontSizePt * LOWERCASE_TOP,
      right: fontBox.measure(text, style),
      bottom: 0,
    },
  }),
};

/** Each glyph's ink reaches a quarter em left of its advance. */
const overhanging: TextMeasurer = {
  ...fontBox,
  textOutline: (text, style) => ({
    path: null,
    ink: {
      left: -style.fontSizePt * 0.25,
      top: -style.fontSizePt * LOWERCASE_TOP,
      right: fontBox.measure(text, style),
      bottom: 0,
    },
  }),
};

const run = (text: string, points: number) =>
  `<m:r><w:rPr><w:sz w:val="${points * 2}"/></w:rPr><m:t>${text}</m:t></m:r>`;

test('only the line extent of a fitted equation takes presses', () => {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}"><w:body>` +
      `<w:p><w:r><w:t>A</w:t></w:r><m:oMath>${run('x', 12)}${run('x', 48)}</m:oMath></w:p>` +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: inked });
  const equation = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!;
  const { geometry } = equation;
  const container = document.createElement('div');
  paintSemanticLayout(container, layout, { scale: 1 });
  const host = container.querySelector<HTMLElement>('[data-docx-equation]')!;
  const px = (value: string) => Number.parseFloat(value || '0');
  // The larger run's font box reaches above the line extent. The host's border box holds it,
  // so a frame drawn from the host does not cut it.
  expect(px(host.style.marginTop)).toBeLessThan(0);
  for (const node of host.querySelectorAll<HTMLElement>('.docx-equation-node'))
    expect(px(node.style.top)).toBeGreaterThanOrEqual(-1e-6);
  // The margins give the line exactly the extent the equation claims.
  expect(
    px(host.style.height) + px(host.style.marginTop) + px(host.style.marginBottom)
  ).toBeCloseTo(geometry.box.height, 5);
  expect(px(host.style.width) + px(host.style.marginLeft) + px(host.style.marginRight)).toBeCloseTo(
    geometry.box.width,
    5
  );
  // Presses land on the hit area, which is the line extent; the host and glyphs take none.
  expect(host.style.pointerEvents).toBe('none');
  const hit = host.querySelector<HTMLElement>(':scope > .docx-equation-hit')!;
  expect(hit.style.pointerEvents).toBe('auto');
  expect(px(hit.style.left)).toBeCloseTo(-px(host.style.marginLeft), 5);
  expect(px(hit.style.top)).toBeCloseTo(-px(host.style.marginTop), 5);
  expect(px(hit.style.width)).toBeCloseTo(geometry.box.width, 5);
  expect(px(hit.style.height)).toBeCloseTo(geometry.box.height, 5);
  const nodes = [...host.querySelectorAll<HTMLElement>('.docx-equation-node')];
  expect(nodes.length).toBe(2);
  for (const node of nodes) expect(node.style.pointerEvents).toBe('none');
  // The baseline still meets the text: the bottom margin edge is the bottom of the extent.
  expect(px(host.style.verticalAlign)).toBeCloseTo(-(geometry.box.height - geometry.baseline), 5);
});

test('a highlighted equation fills its line extent, not its painted box', () => {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}"><w:body>` +
      `<w:p><m:oMath>${run('x', 12)}${run('x', 48)}</m:oMath></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, { measurer: inked });
  const equation = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!;
  const host = document.createElement('span');
  // The run face (highlight or shading) is set on the host before the equation mounts.
  host.style.backgroundColor = 'yellow';
  mountEquationGeometry(document, host, equation, 1);
  expect(host.style.backgroundColor).toBe('');
  const hit = host.querySelector<HTMLElement>(':scope > .docx-equation-hit')!;
  expect(hit.style.backgroundColor).toBe('yellow');
  expect(Number.parseFloat(hit.style.height)).toBeCloseTo(equation.geometry.box.height, 5);
});

test('a justify gap before an equation adds to the margin of its painted overhang', () => {
  // The larger run reaches past the line extent on the left, so the host starts left of its
  // advance. A justify gap before the host must move it right by the gap and keep that offset.
  const paint = (jc: string) => {
    const read = readOoxmlPart(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}"><w:body>` +
        // A scaled run cannot take the gap as word spacing, so it stays a margin on the host.
        `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:rPr><w:w w:val="90"/></w:rPr><w:t xml:space="preserve">A </w:t></w:r>` +
        `<m:oMath>${run('x', 48)}${run('x', 12)}</m:oMath><w:r><w:t xml:space="preserve"> B</w:t></w:r></w:p>` +
        '</w:body></w:document>',
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    const layout = layoutSemanticDocument(read.part, 1, { measurer: overhanging });
    const span = linesOf(layout)[0]!.spans.find((candidate) => candidate.equation)!;
    const container = document.createElement('div');
    paintSemanticLayout(container, layout, { scale: 1 });
    const host = container.querySelector<HTMLElement>('[data-docx-equation]')!;
    return { x: span.box.x, margin: Number.parseFloat(host.style.marginLeft || '0') };
  };
  const left = paint('left');
  const spread = paint('distribute');
  expect(left.margin).toBeLessThan(0);
  const gap = spread.x - left.x;
  expect(gap).toBeGreaterThan(1);
  expect(spread.margin).toBeCloseTo(left.margin + gap, 4);
});
