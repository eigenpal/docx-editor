// Compact matrix notation: `■(a&b@c&d)` is a matrix (`m:m`, ECMA-376 Part 1, 22.1.2.60), and a
// fence pair right around it is a delimiter (`m:d`). Input without `■(` parses as before.

import { describe, expect, test } from 'bun:test';
import {
  equationExpressionToLinearMath,
  linearMathToOmml,
  parseLinearMath,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
  type OoxmlNode,
} from '../index.ts';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const text = (value: string): EquationExpression => ({ kind: 'text', value });

const parsed = (input: string) => {
  const result = parseLinearMath(input);
  if (!result.ok) throw new Error(`${input}: ${result.reason}`);
  return result.expression;
};

/** The written `m:oMath` markup of compact `input`. */
function written(input: string): string {
  let next = 0;
  const result = linearMathToOmml(input, () => `n${++next}`);
  if (!result.ok) throw new Error(result.reason);
  return serializeOoxmlPart({
    name: '/word/document.xml',
    contentType: 'application/xml',
    root: result.equation,
    namespaceBindings: [],
  } as never);
}

/** The projected expression of `math` in a document. */
function projected(math: string): EquationExpression {
  const loaded = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body><w:p>${math}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  const find = (node: OoxmlNode): OoxmlNode | null => {
    if (node.kind === 'textValue') return null;
    if (node.kind === 'generic' && node.localName === 'oMath') return node;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  return projectOmmlEquation(find(loaded.part.root) as never)!.expression;
}

describe('the matrix notation', () => {
  test('reads rows and cells, and writes them back as the same text', () => {
    expect(parsed('■(a&b@c&d)')).toMatchObject({
      kind: 'matrix',
      rows: [
        [text('a'), text('b')],
        [text('c'), text('d')],
      ],
      columns: [],
      baseJustification: 'center',
      hidePlaceholders: false,
    });
    for (const input of [
      '■(a&b@c&d)',
      'A=(■(a&b@c&d))',
      '■(&@&)',
      '■(f(x)&(a+b))',
      '■({a}/{b}&x^{2}@√{y}&∑[i]{i})',
      '■(■(a)&b)',
      '{■(a)}/{2}',
      '(■(a))^{2}',
      'x(■(1&0@0&1))y',
    ]) {
      expect(equationExpressionToLinearMath(parsed(input))).toBe(input);
    }
  });

  test('every fence kind around a matrix is a delimiter with those characters', () => {
    for (const [opening, closing] of [
      ['(', ')'],
      ['[', ']'],
      ['|', '|'],
      ['‖', '‖'],
    ] as const) {
      const input = `${opening}■(a&b)${closing}`;
      expect(parsed(input)).toMatchObject({
        kind: 'delimiter',
        opening,
        closing,
        items: [{ kind: 'matrix' }],
      });
      expect(equationExpressionToLinearMath(parsed(input))).toBe(input);
      const markup = written(input);
      expect(markup).toContain('<m:m>');
      // `(` and `)` are the defaults of `m:begChr` and `m:endChr` (22.1.2.10, 22.1.2.33).
      if (opening !== '(') {
        expect(markup).toContain(`<m:begChr m:val="${opening}"/>`);
        expect(markup).toContain(`<m:endChr m:val="${closing}"/>`);
      }
    }
  });

  test('a fence without its matching pair around the matrix stays text', () => {
    expect(parsed('(■(a)')).toMatchObject({ kind: 'row', items: [text('('), { kind: 'matrix' }] });
    expect(parsed('|■(a)')).toMatchObject({ kind: 'row', items: [text('|'), { kind: 'matrix' }] });
    expect(parsed('(■(a)|')).toMatchObject({
      kind: 'row',
      items: [text('('), { kind: 'matrix' }, text('|')],
    });
    // A stray `]` is refused, as before.
    expect(parseLinearMath('(■(a)]')).toEqual({ ok: false, reason: 'invalid-syntax' });
    // Braces keep their grouping meaning around a matrix.
    expect(parsed('{■(a&b)}^{2}')).toMatchObject({ kind: 'script', base: { kind: 'matrix' } });
    expect(parsed('{■(a)}/{2}')).toMatchObject({
      kind: 'fraction',
      numerator: { kind: 'matrix' },
    });
  });

  test('refuses ragged rows, open cells, and stray separators with stable reasons', () => {
    const reason = (input: string) => {
      const result = parseLinearMath(input);
      return result.ok ? null : result.reason;
    };
    expect(reason('■(a&b@c)')).toBe('ragged-matrix');
    expect(reason('■(a@b&c)')).toBe('ragged-matrix');
    expect(reason('■(a&b')).toBe('invalid-syntax');
    expect(reason('■((a&b)')).toBe('invalid-syntax');
    expect(reason('■({a&b}/{c})')).toBe('invalid-syntax');
    expect(reason('[■(a)')).toBe('invalid-syntax');
    // A matrix script operand needs braces; without them only `■` or a fence would be raised.
    expect(reason('x^■(a)')).toBe('invalid-syntax');
    expect(reason('x_\\matrix(a)')).toBe('invalid-syntax');
    expect(reason('x_(■(a))')).toBe('invalid-syntax');
    const braced = parseLinearMath('x^{■(a&b)}');
    expect(braced.ok).toBe(true);
    if (braced.ok) expect(equationExpressionToLinearMath(braced.expression)).toBe('x^{■(a&b)}');
    // Cells count against the same node limit as the rest of the equation.
    const big = `■(${Array.from({ length: 12 }, () => Array(12).fill('a').join('&')).join('@')})`;
    expect(parseLinearMath(big, { maxNodes: 100 })).toEqual({ ok: false, reason: 'node-limit' });
  });
});

describe('input without a matrix', () => {
  test('parses as it did before the notation', () => {
    // Fence characters, `&`, `@`, and a `■` that no `(` follows are text, as before.
    const cases: [string, EquationExpression][] = [
      ['f(x)', text('f(x)')],
      [
        '(a+b)^{2}',
        {
          kind: 'row',
          items: [text('(a+b'), { kind: 'script', base: text(')'), superscript: text('2') }],
        },
      ],
      ['|x|', text('|x|')],
      ['‖v‖', text('‖v‖')],
      ['{(a)}', text('(a)')],
      ['a&b@c', text('a&b@c')],
      ['■', text('■')],
      ['x^■', { kind: 'script', base: text('x'), superscript: text('■') }],
      [
        '√[3]{(x)}',
        { kind: 'radical', radicand: text('(x)'), degree: text('3') } as EquationExpression,
      ],
      [
        '∑[i=1]^[n]{|a_{i}|}',
        {
          kind: 'nary',
          operator: '∑',
          body: {
            kind: 'row',
            items: [
              {
                kind: 'row',
                items: [text('|'), { kind: 'script', base: text('a'), subscript: text('i') }],
              },
              text('|'),
            ],
          },
          lowerLimit: text('i=1'),
          upperLimit: text('n'),
        } as EquationExpression,
      ],
      ['{a}/{b}', { kind: 'fraction', numerator: text('a'), denominator: text('b') }],
    ];
    for (const [input, expected] of cases) expect(parsed(input)).toEqual(expected);
    expect(parseLinearMath('[a')).toEqual({ ok: false, reason: 'invalid-syntax' });
  });
});

describe('the compact form of a source matrix', () => {
  const cell = (value: string) => `<m:e><m:r><m:t>${value}</m:t></m:r></m:e>`;
  const matrix = (properties: string) =>
    `<m:m>${properties}<m:mr>${cell('a')}${cell('b')}</m:mr></m:m>`;

  test('exists for default properties and a centered column group', () => {
    expect(equationExpressionToLinearMath(projected(`<m:oMath>${matrix('')}</m:oMath>`))).toBe(
      '■(a&b)'
    );
    const centered =
      '<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="center"/></m:mcPr>' +
      '</m:mc></m:mcs></m:mPr>';
    expect(
      equationExpressionToLinearMath(
        projected(
          '<m:oMath><m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>' +
            `<m:e>${matrix(centered)}</m:e></m:d></m:oMath>`
        )
      )
    ).toBe('[■(a&b)]');
  });

  test('is empty for any other property, so the matrix stays read-only in compact text', () => {
    for (const properties of [
      '<m:mPr><m:baseJc m:val="top"/></m:mPr>',
      '<m:mPr><m:plcHide/></m:mPr>',
      '<m:mPr><m:rSpRule m:val="1"/></m:mPr>',
      '<m:mPr><m:cGpRule m:val="1"/></m:mPr>',
      '<m:mPr><m:cSp m:val="720"/></m:mPr>',
      '<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="left"/></m:mcPr></m:mc>' +
        '</m:mcs></m:mPr>',
    ]) {
      expect(
        equationExpressionToLinearMath(projected(`<m:oMath>${matrix(properties)}</m:oMath>`))
      ).toBe('');
    }
    // A delimiter with a separator other than the default, or around more than the matrix.
    for (const math of [
      `<m:d><m:dPr><m:sepChr m:val=","/></m:dPr><m:e>${matrix('')}</m:e></m:d>`,
      `<m:d><m:e>${matrix('')}</m:e><m:e><m:r><m:t>x</m:t></m:r></m:e></m:d>`,
      `<m:d><m:dPr><m:begChr m:val="["/></m:dPr><m:e>${matrix('')}</m:e></m:d>`,
      `<m:d><m:dPr><m:grow m:val="0"/></m:dPr><m:e>${matrix('')}</m:e></m:d>`,
      // Braces group in compact text, so a brace delimiter has no compact form.
      `<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val="}"/></m:dPr><m:e>${matrix('')}</m:e></m:d>`,
    ]) {
      expect(equationExpressionToLinearMath(projected(`<m:oMath>${math}</m:oMath>`))).toBe('');
    }
  });

  test('is empty when cell text would read back as other cells', () => {
    const value: EquationExpression = {
      kind: 'matrix',
      rows: [[text('a&b')], [text('c@d')]],
      columns: [],
      baseJustification: 'center',
      hidePlaceholders: false,
      rowSpacing: { rule: 0, value: 0 },
      columnGap: { rule: 0, value: 0 },
      minColumnWidth: 0,
    };
    expect(equationExpressionToLinearMath(value)).toBe('');
    expect(equationExpressionToLinearMath({ ...value, rows: [[text('a)')]] })).toBe('');
    // Text that spells the notation is not a matrix.
    expect(equationExpressionToLinearMath(text('■(a)'))).toBe('');
  });
});

describe('the ASCII spelling and nested fences', () => {
  test('`\\matrix(` reads as `■(`, and the renderer writes `■(`', () => {
    expect(parsed('(\\matrix(a&b@c&d))')).toEqual(parsed('(■(a&b@c&d))'));
    expect(equationExpressionToLinearMath(parsed('[\\matrix(1&0@0&1)]'))).toBe('[■(1&0@0&1)]');
    // A backslash without `matrix(` stays text, as before.
    expect(parsed('\\alpha(x)')).toEqual(text('\\alpha(x)'));
  });

  test('fences without partners stay linear in the nesting depth', () => {
    // Each `|` before a matrix has no closing `|`, so every fence falls back to text. Without
    // the memo, each level would read its matrix twice, and the time would double per level.
    const levels = 30;
    const input = `${'|■('.repeat(levels)}a${')'.repeat(levels)}`;
    const started = performance.now();
    const result = parseLinearMath(input, { maxDepth: 200, maxTextLength: 4096 });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.ok).toBe(true);
  });
});

describe('text that spells the notation', () => {
  test('has no compact form, so the equation is read-only in the popover', () => {
    expect(equationExpressionToLinearMath(text('a■(b)'))).toBe('');
    expect(equationExpressionToLinearMath(text('a\\matrix(b)'))).toBe('');
    // Other text keeps its compact form.
    expect(equationExpressionToLinearMath(text('a■b'))).toBe('a■b');
  });
});
