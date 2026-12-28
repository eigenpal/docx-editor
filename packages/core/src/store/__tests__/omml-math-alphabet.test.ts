// Math alphabets: `m:scr` (ECMA-376 Part 1, 22.1.2.94) with an `ST_Script` value (22.1.3.9)
// beside `m:sty` (22.1.2.111) projects as a text format and survives a write and read-back.

import { expect, test } from 'bun:test';
import {
  applyTreeOp,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../index.ts';
import { equationExpressionReplacementOmml } from '../package/omml-equation.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
type Text = Extract<EquationExpression, { kind: 'text' }>;

function parse(math: string): OoxmlPart {
  const loaded = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body><w:p><m:oMath>${math}</m:oMath></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.part;
}

function equationOf(part: OoxmlPart): OoxmlElement {
  const find = (node: OoxmlNode): OoxmlElement | null => {
    if (node.kind === 'textValue') return null;
    if (node.kind === 'generic' && node.localName === 'oMath') return node;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const found = find(part.root);
  if (!found) throw new Error('missing equation');
  return found;
}

const expressionOf = (part: OoxmlPart) => projectOmmlEquation(equationOf(part))!.expression;
const run = (text: string, properties: string) =>
  `<m:r><m:rPr>${properties}</m:rPr><m:t>${text}</m:t></m:r>`;

test.each(['roman', 'script', 'fraktur', 'double-struck', 'sans-serif', 'monospace'] as const)(
  'projects the %s alphabet as a text format with the source letter',
  (script) => {
    const expression = expressionOf(
      parse(run('R', `<m:scr m:val="${script}"/><m:sty m:val="p"/>`))
    );
    expect(expression).toEqual({
      kind: 'text',
      value: 'R',
      format: { script, mathStyle: 'p' },
    });
  }
);

test('reads an m:scr without a value as roman', () => {
  expect((expressionOf(parse(run('x', '<m:scr/>'))) as Text).format).toEqual({
    script: 'roman',
  });
});

test.each([
  '<m:scr m:val="gothic"/>',
  '<m:scr m:val="Fraktur"/>',
  '<m:scr w:val="fraktur"/>',
  '<m:scr m:val="fraktur"><m:t/></m:scr>',
  '<m:scr m:val="fraktur"/><m:scr m:val="script"/>',
])('keeps the fallback for an m:scr outside ST_Script: %s', (properties) => {
  expect(expressionOf(parse(run('g', properties))).kind).toBe('fallback');
});

test('a write keeps the alphabet of a run and reads it back', () => {
  const part = parse(
    run('R', '<m:scr m:val="double-struck"/><m:sty m:val="p"/>') +
      '<m:r><m:t>+</m:t></m:r>' +
      run('g', '<m:scr m:val="fraktur"/><m:sty m:val="b"/>')
  );
  const read = expressionOf(part) as Extract<EquationExpression, { kind: 'row' }>;
  const [struck, plus, fraktur] = read.items as Text[];
  const changed: EquationExpression = {
    kind: 'row',
    items: [{ ...struck!, value: 'C' }, plus!, { ...fraktur!, value: 'h' }],
  };
  const result = applyTreeOp(part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    expression: changed,
  });
  if (!result.ok) throw new Error(result.reason);
  const saved = serializeOoxmlPart(result.part);
  expect(saved).toContain(
    '<m:r><m:rPr><m:scr m:val="double-struck"/><m:sty m:val="p"/></m:rPr><m:t>C</m:t></m:r>'
  );
  expect(saved).toContain(
    '<m:r><m:rPr><m:scr m:val="fraktur"/><m:sty m:val="b"/></m:rPr><m:t>h</m:t></m:r>'
  );
  expect(expressionOf(result.part)).toEqual(changed);
  const reopened = readOoxmlPart(saved, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(expressionOf(reopened.part)).toEqual(changed);
});

test('a write refuses an alphabet that no run of the equation has', () => {
  const part = parse(run('R', '<m:scr m:val="double-struck"/><m:sty m:val="p"/>'));
  const read = expressionOf(part) as Text;
  let next = 0;
  expect(
    equationExpressionReplacementOmml(
      { ...read, format: { ...read.format, script: 'script' } },
      () => `s${++next}`,
      equationOf(part)
    )
  ).toEqual({ ok: false, reason: 'run-format' });
});
