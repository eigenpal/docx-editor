// Equation arrays (`m:eqArr`, ECMA-376 Part 1, 22.1.2.34), fraction types (`m:type`,
// 22.1.2.118), function apply (`m:func`, 22.1.2.39), lower and upper limits (`m:limLow`,
// 22.1.2.54; `m:limUpp`, 22.1.2.56), accents (`m:acc`, 22.1.2.1), group characters
// (`m:groupChr`, 22.1.2.41), and phantoms (`m:phant`, 22.1.2.81): projection, write, and
// read-back.

import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  canonicalOoxmlFingerprint,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../index.ts';
import { equationArrayParts } from '../package/omml-equation-structures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const metadata = {
  name: '/word/document.xml',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
};

function parse(xml: string): OoxmlPart {
  const loaded = readOoxmlPart(xml, metadata);
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.part;
}

const documentOf = (math: string) =>
  `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body><w:p>` +
  `<m:oMath>${math}</m:oMath></w:p></w:body></w:document>`;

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
const read = (math: string) => expressionOf(parse(documentOf(math)));
const run = (value: string) => `<m:r><m:t>${value}</m:t></m:r>`;
const e = (value: string) => `<m:e>${run(value)}</m:e>`;
const text = (value: string): EquationExpression => ({ kind: 'text', value });

/** Write `expression` over a plain equation, save, and reopen. */
function roundTrip(expression: EquationExpression): { xml: string; reread: EquationExpression } {
  const part = parse(documentOf(run('x')));
  const written = applyTreeOp(part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    expression,
  });
  if (!written.ok)
    throw new Error(`${written.reason}: ${'detail' in written ? written.detail : ''}`);
  const xml = serializeOoxmlPart(written.part);
  return { xml, reread: expressionOf(parse(xml)) };
}

const SOURCES: readonly (readonly [string, string, string])[] = [
  ['an equation array', `<m:eqArr>${e('x&amp;=1')}${e('y&amp;=2')}</m:eqArr>`, 'equationArray'],
  [
    'an equation array with a base justification',
    `<m:eqArr><m:eqArrPr><m:baseJc m:val="top"/></m:eqArrPr>${e('a')}${e('b')}</m:eqArr>`,
    'equationArray',
  ],
  [
    'a fraction without a rule',
    `<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`,
    'fraction',
  ],
  [
    'a skewed fraction',
    `<m:f><m:fPr><m:type m:val="skw"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`,
    'fraction',
  ],
  [
    'a linear fraction',
    `<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`,
    'fraction',
  ],
  ['a function', `<m:func><m:fName>${run('sin')}</m:fName>${e('θ')}</m:func>`, 'function'],
  ['a lower limit', `<m:limLow>${e('lim')}<m:lim>${run('n→∞')}</m:lim></m:limLow>`, 'limit'],
  ['an upper limit', `<m:limUpp>${e('x')}<m:lim>${run('def')}</m:lim></m:limUpp>`, 'limit'],
  ['a default accent', `<m:acc>${e('a')}</m:acc>`, 'accent'],
  [
    'an accent with a character',
    `<m:acc><m:accPr><m:chr m:val="\u20d7"/></m:accPr>${e('v')}</m:acc>`,
    'accent',
  ],
  ['a default group character', `<m:groupChr>${e('a+b')}</m:groupChr>`, 'groupCharacter'],
  [
    'a group character above',
    '<m:groupChr><m:groupChrPr><m:chr m:val="\u23de"/><m:pos m:val="top"/>' +
      `<m:vertJc m:val="bot"/></m:groupChrPr>${e('a+b')}</m:groupChr>`,
    'groupCharacter',
  ],
  [
    'a hidden phantom',
    `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr>${e('xyz')}</m:phant>`,
    'phantom',
  ],
  [
    'a phantom with zero extents',
    '<m:phant><m:phantPr><m:zeroWid/><m:zeroAsc m:val="on"/><m:zeroDesc m:val="1"/>' +
      `<m:transp/></m:phantPr>${e('y')}</m:phant>`,
    'phantom',
  ],
];

describe('equation structures without a rule of their own', () => {
  test.each(SOURCES)('projects %s and writes it back the same', (_name, math, kind) => {
    const expression = read(math);
    expect(expression.kind).toBe(kind);
    const { reread } = roundTrip(expression);
    expect(reread).toEqual(expression);
  });

  test('reads the defaults that each schema type names', () => {
    expect(read(`<m:acc>${e('a')}</m:acc>`)).toMatchObject({ character: '\u0302' });
    expect(read(`<m:groupChr>${e('a')}</m:groupChr>`)).toMatchObject({
      character: '\u23df',
      position: 'bottom',
      verticalJustification: 'top',
    });
    // A present m:vertJc without m:val is bot (22.1.2.119).
    expect(
      read(`<m:groupChr><m:groupChrPr><m:vertJc/></m:groupChrPr>${e('a')}</m:groupChr>`)
    ).toMatchObject({ verticalJustification: 'bottom' });
    expect(read(`<m:phant>${e('a')}</m:phant>`)).toMatchObject({
      show: true,
      zeroWidth: false,
      zeroAscent: false,
      zeroDescent: false,
      transparent: false,
    });
    expect(read(`<m:eqArr>${e('a')}</m:eqArr>`)).toMatchObject({ baseJustification: 'center' });
    // An explicit bar type is the default, so it reads as no type.
    expect(
      read(
        `<m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`
      )
    ).not.toHaveProperty('type');
  });

  test('writes only the properties that differ from the defaults, in schema order', () => {
    const { xml } = roundTrip({
      kind: 'groupCharacter',
      character: '\u23de',
      position: 'top',
      verticalJustification: 'bottom',
      base: text('a'),
    });
    expect(xml).toContain(
      '<m:groupChrPr><m:chr m:val="\u23de"/><m:pos m:val="top"/><m:vertJc m:val="bot"/></m:groupChrPr>'
    );
    const plain = roundTrip({ kind: 'accent', character: '\u0302', base: text('a') }).xml;
    expect(plain).toContain('<m:acc><m:e>');
    const phantom = roundTrip({
      kind: 'phantom',
      body: text('a'),
      show: false,
      zeroWidth: true,
      zeroAscent: false,
      zeroDescent: false,
      transparent: false,
    }).xml;
    expect(phantom).toContain('<m:phantPr><m:show m:val="0"/><m:zeroWid m:val="1"/></m:phantPr>');
  });

  test.each([
    ['an equation array property outside the subset', '<m:eqArrPr><m:maxDist/></m:eqArrPr>'],
    ['an equation array with no row', ''],
  ])('keeps the source as fallback text for %s', (_name, properties) => {
    const body = properties === '' ? '' : `${properties}${e('a')}`;
    expect(read(`<m:eqArr>${body}</m:eqArr>`).kind).toBe('fallback');
  });

  test.each([
    [
      'an equation array of 65 rows',
      {
        kind: 'equationArray',
        rows: Array.from({ length: 65 }, () => text('a')),
        baseJustification: 'center',
      },
      'matrix-size',
    ],
    [
      'an equation array with no row',
      { kind: 'equationArray', rows: [], baseJustification: 'center' },
      'invalid-expression',
    ],
    ['an accent without a base', { kind: 'accent', character: 'x' }, 'invalid-expression'],
    [
      'a function without an argument',
      { kind: 'function', name: text('sin') },
      'invalid-expression',
    ],
    [
      'a fraction type outside ST_FType',
      { kind: 'fraction', numerator: text('a'), denominator: text('b'), type: 'wide' },
      'unwritable',
    ],
  ])('refuses %s and changes nothing', (_name, expression, detail) => {
    const part = parse(documentOf(run('x')));
    const result = applyTreeOp(part, {
      op: 'setMathEquation',
      equationId: equationOf(part).id,
      expression: expression as unknown as EquationExpression,
    });
    expect(result).toEqual({ ok: false, reason: 'invalid-property-value', detail });
    expect(canonicalOoxmlFingerprint(part)).toBe(
      canonicalOoxmlFingerprint(parse(documentOf(run('x'))))
    );
  });
});

describe('equationArrayParts', () => {
  test('splits a row at each ampersand and drops the ampersands', () => {
    const parts = equationArrayParts({
      kind: 'row',
      items: [text('&x+&&y'), { kind: 'fraction', numerator: text('1'), denominator: text('2') }],
    });
    expect(
      parts.map((part) => part.map((item) => (item.kind === 'text' ? item.value : item.kind)))
    ).toEqual([[], ['x+'], [], ['y', 'fraction']]);
  });
});
