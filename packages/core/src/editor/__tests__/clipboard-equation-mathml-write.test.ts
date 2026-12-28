// The MathML half of a copied equation: run color, control color, m:grow, hidden limits, and
// the structures without a rule of their own.
//
// ISO/IEC 29500-1: w:color (17.3.2.6), m:ctrlPr (22.1.2.23), m:grow (22.1.2.43),
// m:subHide (22.1.2.113), m:supHide (22.1.2.115), m:eqArr (22.1.2.34), m:type (22.1.2.118),
// m:func (22.1.2.39), m:limLow (22.1.2.54), m:acc (22.1.2.1), m:groupChr (22.1.2.41),
// m:phant (22.1.2.81).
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

  test('an m:scr alphabet (22.1.2.94) becomes a mathvariant; roman adds none', () => {
    const alphabet = (text: string, script: string, style = '') =>
      `<m:r><m:rPr><m:scr m:val="${script}"/>${style}</m:rPr><m:t>${text}</m:t></m:r>`;
    const out = mathml(
      alphabet('R', 'double-struck', '<m:sty m:val="p"/>') +
        alphabet('g', 'fraktur', '<m:sty m:val="b"/>') +
        alphabet('x', 'sans-serif') +
        alphabet('L', 'script', '<m:sty m:val="bi"/>') +
        alphabet('2', 'monospace') +
        alphabet('y', 'roman')
    );
    expect(out).toContain('<mi mathvariant="double-struck">R</mi>');
    expect(out).toContain('<mi mathvariant="bold-fraktur">g</mi>');
    expect(out).toContain('<mi mathvariant="sans-serif-italic">x</mi>');
    expect(out).toContain('<mi mathvariant="bold-script">L</mi>');
    expect(out).toContain('<mn mathvariant="monospace">2</mn>');
    expect(out).toContain('<mi>y</mi>');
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

describe('equation structures in copied MathML', () => {
  const e = (text: string) => `<m:e>${run(text)}</m:e>`;
  const fraction = (type: string) =>
    `<m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${run('a')}</m:num>` +
    `<m:den>${run('b')}</m:den></m:f>`;

  test('an equation array becomes a table with one cell per aligned part', () => {
    const out = mathml(`<m:eqArr>${e('x&amp;=1')}${e('y&amp;=2')}</m:eqArr>`);
    expect(out).toContain('<mtable columnalign="right left">');
    expect(out).not.toContain('&amp;');
    expect(out.match(/<mtr>/g)).toHaveLength(2);
  });

  test('fraction types keep their shape', () => {
    expect(mathml(fraction('noBar'))).toContain('<mfrac linethickness="0">');
    expect(mathml(fraction('lin'))).toContain('<mo>/</mo>');
  });

  test('a function, a limit, an accent, a group character, and a phantom', () => {
    expect(mathml(`<m:func><m:fName>${run('sin')}</m:fName>${e('x')}</m:func>`)).toContain(
      '<mo>&#x2061;</mo>'
    );
    expect(mathml(`<m:limLow>${e('lim')}<m:lim>${run('n')}</m:lim></m:limLow>`)).toContain(
      '<munder>'
    );
    expect(mathml(`<m:acc>${e('a')}</m:acc>`)).toContain('<mover accent="true">');
    expect(mathml(`<m:groupChr>${e('a')}</m:groupChr>`)).toContain(
      '<mo stretchy="true">\u23df</mo></munder>'
    );
    expect(
      mathml(`<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr>${e('a')}</m:phant>`)
    ).toContain('<mphantom>');
  });
});
