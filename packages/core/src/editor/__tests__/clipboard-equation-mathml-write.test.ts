// The MathML half of a copied equation: run color, control color, m:grow, and hidden limits.
//
// ISO/IEC 29500-1: w:color (17.3.2.6), m:ctrlPr (22.1.2.23), m:grow (22.1.2.43),
// m:subHide (22.1.2.113), m:supHide (22.1.2.115).
import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
} from '@docx-editor.dev/core/store';
import { equationHtml } from '../clipboard-html-write-equations.ts';

function mathml(body: string): string {
  const parsed = readOoxmlPart(
    `<m:oMath xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">${body}</m:oMath>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  const html = equationHtml(parsed.part.root);
  const start = html.indexOf('<math');
  return html.slice(start, html.indexOf('</math>') + '</math>'.length);
}

const run = (text: string, properties = '') =>
  `<m:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<m:t>${text}</m:t></m:r>`;
const sum = (properties: string, lower: string, upper: string) =>
  `<m:nary><m:naryPr><m:chr m:val="∑"/>${properties}</m:naryPr><m:sub>${lower}</m:sub>` +
  `<m:sup>${upper}</m:sup><m:e>${run('x')}</m:e></m:nary>`;

describe('equation MathML on copy', () => {
  test('a run color becomes mathcolor on its tokens; auto adds none', () => {
    const out = mathml(
      run('x', '<w:color w:val="c00000"/>') + run('=1', '<w:color w:val="auto"/>')
    );
    expect(out).toContain('<mi mathcolor="#C00000">x</mi>');
    expect(out).toContain('<mo>=</mo><mn>1</mn>');
  });

  test('a control color colors the operator and the delimiter characters', () => {
    const color = '<m:ctrlPr><w:rPr><w:color w:val="FF0000"/></w:rPr></m:ctrlPr>';
    expect(mathml(sum(color, '', ''))).toContain('<mo mathcolor="#FF0000">∑</mo>');
    expect(mathml(`<m:d><m:dPr>${color}</m:dPr><m:e>${run('a')}</m:e></m:d>`)).toContain(
      '<mo fence="true" mathcolor="#FF0000">(</mo>'
    );
  });

  test('a grown operator is stretchy', () => {
    expect(mathml(sum('<m:grow/>', '', ''))).toContain('<mo stretchy="true">∑</mo>');
    expect(mathml(sum('', '', ''))).toContain('<mo>∑</mo>');
  });

  test('a hidden limit and its content stay out of the MathML', () => {
    expect(mathml(sum('<m:subHide/>', run('0'), run('1')))).toContain(
      '<mover><mo>∑</mo><mrow><mn>1</mn></mrow></mover>'
    );
    expect(mathml(sum('<m:supHide/>', run('0'), run('1')))).toContain(
      '<munder><mo>∑</mo><mrow><mn>0</mn></mrow></munder>'
    );
    const both = mathml(sum('<m:subHide/><m:supHide/>', run('0'), run('1')));
    expect(both).not.toContain('<mn>0</mn>');
    expect(both).not.toContain('<mn>1</mn>');
  });
});
