// `setMathEquation` with a typed expression: a matrix (`m:m`, ECMA-376 Part 1, 22.1.2.60) is
// written, read back, and changed one cell at a time, and invalid input is refused whole.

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
import { equationExpressionReplacementOmml } from '../package/omml-equation.ts';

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
  `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body><w:p><w:r><w:t>A</w:t></w:r>` +
  `${math}</w:p></w:body></w:document>`;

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
const text = (value: string): EquationExpression => ({ kind: 'text', value });
const matrix = (
  rows: EquationExpression[][],
  extra: Partial<Extract<EquationExpression, { kind: 'matrix' }>> = {}
): EquationExpression => ({
  kind: 'matrix',
  rows,
  columns: [],
  baseJustification: 'center',
  hidePlaceholders: false,
  rowSpacing: { rule: 0, value: 0 },
  columnGap: { rule: 0, value: 0 },
  minColumnWidth: 0,
  ...extra,
});
const parens = (item: EquationExpression): EquationExpression => ({
  kind: 'delimiter',
  opening: '(',
  closing: ')',
  separator: '|',
  items: [item],
  grow: true,
  shape: 'centered',
});
const TWO_BY_TWO = parens(
  matrix([
    [text('a'), text('b')],
    [text('c'), text('d')],
  ])
);
const PLAIN = documentOf('<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>');

function write(part: OoxmlPart, expression: unknown) {
  return applyTreeOp(part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    expression: expression as EquationExpression,
  });
}

describe('setMathEquation with an expression', () => {
  test('writes a two-by-two matrix in parentheses that saves, reopens, and reads back the same', () => {
    const written = write(parse(PLAIN), TWO_BY_TWO);
    if (!written.ok) throw new Error(written.reason);
    const xml = serializeOoxmlPart(written.part);
    expect(xml).toContain('<m:d><m:e><m:m><m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e>');
    const reopened = parse(xml);
    expect(expressionOf(reopened)).toEqual(expressionOf(written.part));
    expect(JSON.stringify(expressionOf(reopened))).toContain('"kind":"matrix"');
    // The equation keeps its identity, so an open popover and the undo record still address it.
    expect(equationOf(written.part).id).toBe(equationOf(parse(PLAIN)).id);
  });

  test('changes one cell of a matrix that a document holds and keeps every property', () => {
    const source = documentOf(
      '<m:oMath><m:d><m:e><m:m><m:mPr><m:baseJc m:val="top"/><m:rSpRule m:val="3"/>' +
        '<m:rSp m:val="240"/><m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="right"/>' +
        '</m:mcPr></m:mc></m:mcs></m:mPr>' +
        '<m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e><m:e><m:r><m:t>b</m:t></m:r></m:e></m:mr>' +
        '<m:mr><m:e><m:r><m:t>c</m:t></m:r></m:e><m:e><m:r><m:t>d</m:t></m:r></m:e></m:mr>' +
        '</m:m></m:e></m:d></m:oMath>'
    );
    const part = parse(source);
    const read = expressionOf(part);
    const replace = (node: EquationExpression): EquationExpression =>
      node.kind === 'delimiter'
        ? { ...node, items: node.items.map(replace) }
        : node.kind === 'matrix'
          ? { ...node, rows: [node.rows[0]!, [node.rows[1]![0]!, text('x')]] }
          : node;
    const written = write(part, replace(read));
    if (!written.ok) throw new Error(written.reason);
    const xml = serializeOoxmlPart(written.part);
    expect(xml).toContain('<m:baseJc m:val="top"/>');
    expect(xml).toContain('<m:rSp m:val="240"/>');
    expect(xml).toContain('<m:mcJc m:val="right"/>');
    expect(xml).toContain('<m:t>x</m:t>');
    expect(xml).not.toContain('<m:t>d</m:t>');
    expect(expressionOf(parse(xml))).toEqual(replace(read));
  });

  test('accepts a row of one item where the reader writes the item alone', () => {
    const written = write(parse(PLAIN), { kind: 'row', items: [TWO_BY_TWO] });
    expect(written.ok).toBe(true);
  });

  test.each([
    ['ragged rows', parens(matrix([[text('a'), text('b')], [text('c')]])), 'ragged-matrix'],
    [
      'a row spacing rule outside ST_SpacingRule',
      matrix([[text('a')]], { rowSpacing: { rule: 7 as 0, value: 0 } }),
      'unwritable',
    ],
    [
      'a column count outside ST_Integer255',
      matrix([[text('a')]], { columns: [{ count: 300, justification: 'left' }] }),
      'unwritable',
    ],
    [
      'run format that the writer cannot write',
      { kind: 'text', value: 'a', format: { bold: true } },
      'run-format',
    ],
    ['a fallback', { kind: 'fallback', text: 'a' }, 'unwritable'],
    ['65 rows', matrix(Array.from({ length: 65 }, () => [text('a')])), 'matrix-size'],
    ['65 columns', matrix([Array.from({ length: 65 }, () => text('a'))]), 'matrix-size'],
    [
      'a 46 by 46 matrix of empty cells, past the node limit',
      matrix(
        Array.from({ length: 46 }, () =>
          Array.from({ length: 46 }, (): EquationExpression => ({ kind: 'row', items: [] }))
        )
      ),
      'node-limit',
    ],
    ['an unknown kind', { kind: 'table', rows: [] }, 'invalid-expression'],
    ['a missing field', { kind: 'fraction', numerator: text('a') }, 'invalid-expression'],
    [
      'a value that is not plain data',
      { kind: 'text', value: 'a', extra: new Date(0) },
      'invalid-expression',
    ],
    ['a string that XML cannot carry', text('a\u0001'), 'invalid-xml-text'],
    [
      'an attribute string that XML cannot carry',
      { ...(TWO_BY_TWO as object), opening: '\uFFFF' },
      'invalid-xml-text',
    ],
  ])('refuses %s with a stable reason and changes nothing', (_name, expression, reason) => {
    const part = parse(PLAIN);
    // The operation names the specific rejection in `detail`.
    expect(write(part, expression)).toEqual({
      ok: false,
      reason: 'invalid-property-value',
      detail: reason,
    });
    let next = 0;
    const direct = equationExpressionReplacementOmml(expression, () => `t${++next}`, null);
    expect(direct).toEqual({ ok: false, reason: reason as never });
    expect(canonicalOoxmlFingerprint(part)).toBe(canonicalOoxmlFingerprint(parse(PLAIN)));
  });

  test('writes the largest matrix within the node limit, and counts only cell text as text', () => {
    const cells = (size: number) =>
      Array.from({ length: size }, () => Array.from({ length: size }, () => text('a')));
    expect(write(parse(PLAIN), parens(matrix(cells(16)))).ok).toBe(true);
    // Optional fields that a spread sets to undefined are absent fields.
    expect(write(parse(PLAIN), { ...TWO_BY_TWO, controlColor: undefined }).ok).toBe(true);
    let next = 0;
    const long = { kind: 'row', items: Array.from({ length: 9 }, () => text('a'.repeat(60))) };
    expect(equationExpressionReplacementOmml(long, () => `t${++next}`, null)).toEqual({
      ok: false,
      reason: 'text-limit',
    });
  });

  test('refuses a column group that is not a record without an exception', () => {
    const odd = matrix([[text('a')]], { columns: [null as never] });
    const result = equationExpressionReplacementOmml(odd, () => 'x', null);
    expect(result).toEqual({ ok: false, reason: 'invalid-expression' });
  });

  test('refuses hidden and accessor fields instead of failing later', () => {
    const hidden = { kind: 'text' } as Record<string, unknown>;
    Object.defineProperty(hidden, 'value', { value: 'a\u0001', enumerable: false });
    const accessor = {
      kind: 'text',
      get value() {
        return 'a';
      },
    };
    const symbol = { kind: 'text', value: 'a', [Symbol('extra')]: 1 };
    for (const expression of [hidden, accessor, symbol]) {
      expect(write(parse(PLAIN), expression)).toEqual({
        ok: false,
        reason: 'invalid-property-value',
        detail: 'invalid-expression',
      });
    }
    expect(write(parse(PLAIN), text('a\u0001'))).toEqual({
      ok: false,
      reason: 'invalid-property-value',
      detail: 'invalid-xml-text',
    });
  });

  test('writes a copy, so a value that changes after the check cannot reach the writer', () => {
    let reads = 0;
    const cell = new Proxy(
      { kind: 'text', value: 'a' },
      {
        get: (target, key) =>
          key === 'value' && ++reads > 1 ? 'a\u0001' : Reflect.get(target, key),
      }
    );
    const written = write(parse(PLAIN), parens(matrix([[cell as EquationExpression]])));
    if (!written.ok) throw new Error(written.reason);
    expect(serializeOoxmlPart(written.part)).toContain('<m:t>a</m:t>');
  });

  test('refuses content nested too deep in a matrix cell with depth-limit', () => {
    let deep: EquationExpression = text('a');
    for (let level = 0; level < 12; level += 1) {
      deep = { kind: 'fraction', numerator: deep, denominator: text('b') };
    }
    expect(write(parse(PLAIN), parens(matrix([[deep]])))).toEqual({
      ok: false,
      reason: 'invalid-property-value',
      detail: 'depth-limit',
    });
  });

  test('keeps the ids of every node that a one-cell edit does not change', () => {
    const ids = (node: OoxmlNode, into = new Set<string>()): Set<string> => {
      into.add(node.id);
      if (node.kind !== 'textValue') for (const child of node.children) ids(child, into);
      return into;
    };
    const square = parens(
      matrix(
        Array.from({ length: 16 }, (_, row) =>
          Array.from({ length: 16 }, (_, column) =>
            text(String.fromCharCode(97 + ((row + column) % 26)))
          )
        )
      )
    );
    const first = write(parse(PLAIN), square);
    if (!first.ok) throw new Error(first.reason);
    const before = ids(equationOf(first.part));
    const edited = write(first.part, {
      ...square,
      items: [
        {
          ...(square as Extract<EquationExpression, { kind: 'delimiter' }>).items[0]!,
          rows: (
            (square as Extract<EquationExpression, { kind: 'delimiter' }>).items[0] as Extract<
              EquationExpression,
              { kind: 'matrix' }
            >
          ).rows.map((row, index) => (index === 7 ? [text('x'), ...row.slice(1)] : row)),
        },
      ],
    });
    if (!edited.ok) throw new Error(edited.reason);
    const after = ids(equationOf(edited.part));
    // Only the changed text value is new; every element, the changed cell's run and text
    // element among them, keeps its id.
    expect([...after].filter((id) => !before.has(id))).toHaveLength(1);
    expect([...before].filter((id) => !after.has(id))).toHaveLength(1);
    expect(serializeOoxmlPart(edited.part)).toContain('<m:t>x</m:t>');
  });

  test('compact replacement keeps the ids of the nodes that it does not change', () => {
    const part = parse(documentOf('<m:oMath><m:r><m:t>a</m:t></m:r></m:oMath>'));
    const first = applyTreeOp(part, {
      op: 'setMathEquation',
      equationId: equationOf(part).id,
      linear: '{a}/{b}',
    });
    if (!first.ok) throw new Error(first.reason);
    const numerator = (equationOf(first.part).children[0] as OoxmlElement).children;
    const second = applyTreeOp(first.part, {
      op: 'setMathEquation',
      equationId: equationOf(part).id,
      linear: '{a}/{c}',
    });
    if (!second.ok) throw new Error(second.reason);
    const after = (equationOf(second.part).children[0] as OoxmlElement).children;
    // The numerator is the same object; the denominator keeps its id with new text.
    expect(after[0]).toBe(numerator[0]);
    expect(after[1]).not.toBe(numerator[1]);
    expect(after[1]!.id).toBe(numerator[1]!.id);
    expect(serializeOoxmlPart(second.part)).toContain('<m:den><m:r><m:t>c</m:t></m:r></m:den>');
  });

  test('refuses prototype keys by name', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const expression = { kind: 'text', value: 'a' } as Record<string, unknown>;
      Object.defineProperty(expression, key, { value: { polluted: true }, enumerable: true });
      expect(write(parse(PLAIN), expression)).toEqual({
        ok: false,
        reason: 'invalid-property-value',
        detail: 'invalid-expression',
      });
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('names a fallback unwritable whatever its text', () => {
    expect(write(parse(PLAIN), { kind: 'fallback', text: 'a'.repeat(600) })).toEqual({
      ok: false,
      reason: 'invalid-property-value',
      detail: 'unwritable',
    });
  });

  test('refuses a cyclic value within the node limit', () => {
    const row: { kind: 'row'; items: unknown[] } = { kind: 'row', items: [] };
    row.items.push(row);
    const result = equationExpressionReplacementOmml(row, () => 'x', null);
    expect(result.ok).toBe(false);
  });

  test('refuses both linear and expression, and neither', () => {
    const part = parse(PLAIN);
    const equationId = equationOf(part).id;
    const both = { op: 'setMathEquation', equationId, linear: 'x', expression: text('x') };
    const neither = { op: 'setMathEquation', equationId };
    for (const op of [both, neither]) {
      expect(applyTreeOp(part, op as never)).toEqual({
        ok: false,
        reason: 'invalid-property-value',
      });
    }
  });
});

describe('source property markup', () => {
  const cell = (value: string) => `<m:e><m:r><m:t>${value}</m:t></m:r></m:e>`;
  /** The saved `m:oMath` after compact `linear` replaces `math`. */
  const written = (math: string, linear: string) => {
    const part = parse(documentOf(`<m:oMath>${math}</m:oMath>`));
    const result = applyTreeOp(part, {
      op: 'setMathEquation',
      equationId: equationOf(part).id,
      linear,
    });
    if (!result.ok) throw new Error(result.reason);
    return serializeOoxmlPart(result.part).match(/<m:oMath.*<\/m:oMath>/)![0];
  };
  const group = (justification: string) =>
    `<m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="${justification}"/></m:mcPr>` +
    '</m:mc></m:mcs>';
  const row = `<m:mr>${cell('a')}${cell('b')}</m:mr>`;

  test('stays only where it means the values that the write gives', () => {
    // A centered column group is the compact default, so it stays.
    expect(written(`<m:m><m:mPr>${group('center')}</m:mPr>${row}</m:m>`, '■(x&b)')).toContain(
      group('center')
    );
    // A left column group means other values, so the compact write does not keep it.
    expect(written(`<m:m><m:mPr>${group('left')}</m:mPr>${row}</m:m>`, '■(x&b)')).not.toContain(
      '<m:mcs>'
    );
    // `[` and `]` differ from the parentheses that the write gives.
    const brackets =
      '<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>' +
      `<m:e><m:m>${row}</m:m></m:e></m:d>`;
    expect(written(brackets, '(■(x&b))')).not.toContain('m:val="["');
    expect(written(brackets, '[■(x&b)]')).toContain('<m:begChr m:val="["/><m:endChr m:val="]"/>');
  });

  test('stays only while the column count is the same', () => {
    // `m:count` (22.1.2.21) counts columns, so a group of two cannot describe three or one.
    const centered = `<m:m><m:mPr>${group('center')}</m:mPr>${row}</m:m>`;
    const inserted = written(centered, '■(a&b&c)');
    expect(inserted).not.toContain('<m:count');
    expect(inserted).toContain('<m:t>c</m:t>');
    expect(written(centered, '■(a)')).not.toContain('<m:count');
    // A row insert keeps the column count, so the group stays.
    expect(written(centered, '■(a&b@c&d)')).toContain(group('center'));
  });

  test('is written in schema order when the source order is invalid', () => {
    // `CT_MPr` (22.1.2.68) puts `m:baseJc` before `m:mcs`.
    const reordered = `<m:m><m:mPr>${group('center')}<m:baseJc m:val="center"/></m:mPr>${row}</m:m>`;
    expect(written(reordered, '■(x&b)')).toContain(
      `<m:mPr><m:baseJc m:val="center"/>${group('center')}</m:mPr>`
    );
  });
});

describe('equation limits after source markup', () => {
  // 120 delimiters, each with explicit default `m:dPr` (22.1.2.31) children. A write that keeps
  // that markup adds elements after the expression is checked, so the result is checked again.
  const dPr =
    '<m:dPr><m:begChr m:val="("/><m:sepChr m:val="|"/><m:endChr m:val=")"/>' +
    '<m:grow m:val="1"/><m:shp m:val="centered"/></m:dPr>';
  const source = parse(
    documentOf(
      `<m:oMath>${Array.from({ length: 120 }, () => `<m:d>${dPr}<m:e><m:r><m:t>a</m:t></m:r></m:e></m:d>`).join('')}</m:oMath>`
    )
  );
  const original = expressionOf(source);
  const items = original.kind === 'row' ? original.items : [original];
  const withMatrix = (rows: number): EquationExpression => ({
    kind: 'row',
    items: [
      ...items,
      matrix(
        Array.from({ length: rows }, () =>
          Array.from({ length: 30 }, (): EquationExpression => ({ kind: 'row', items: [] }))
        )
      ),
    ],
  });

  test('refuses an expression whose written OMML with the kept markup passes the node limit', () => {
    let next = 0;
    const result = equationExpressionReplacementOmml(
      withMatrix(30),
      () => `n${++next}`,
      equationOf(source)
    );
    expect(result).toEqual({ ok: false, reason: 'node-limit' });
    // Every accepted write projects whole.
    for (const rows of [2, 10, 20]) {
      const accepted = equationExpressionReplacementOmml(
        withMatrix(rows),
        () => `n${++next}`,
        equationOf(source)
      );
      expect(accepted.ok).toBe(true);
      if (!accepted.ok) continue;
      expect(projectOmmlEquation(accepted.equation)?.truncated).toBe(false);
    }
  });
});

test('a compact write past the node limit names the limit in detail', () => {
  // Each written run carries the default `w:rPr` of the replaced equation.
  const run =
    '<m:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/>' +
    '<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><m:t>x</m:t></m:r>';
  const part = parse(documentOf(`<m:oMath>${run}</m:oMath>`));
  const linear = `■(${Array.from({ length: 6 }, () => Array(40).fill('a').join('&')).join('@')})`;
  const result = applyTreeOp(part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    linear,
  });
  expect(result).toEqual({ ok: false, reason: 'invalid-property-value', detail: 'node-limit' });
});

describe('formatted runs', () => {
  // One bold run and one plain run, so the runs share no default and each text has a format.
  const source = parse(
    documentOf(
      '<m:oMath><m:m><m:mr>' +
        '<m:e><m:r><w:rPr><w:b/></w:rPr><m:t>a</m:t></m:r></m:e>' +
        '<m:e><m:r><m:t>b</m:t></m:r></m:e>' +
        '</m:mr></m:m></m:oMath>'
    )
  );
  const read = expressionOf(source) as Extract<EquationExpression, { kind: 'matrix' }>;
  const [bold, plain] = read.rows[0]! as Extract<EquationExpression, { kind: 'text' }>[];

  test('keep the run properties of a format that the equation already has', () => {
    expect(bold!.format?.bold).toBe(true);
    const changed = {
      ...read,
      rows: [
        [
          { ...bold!, value: 'x' },
          { ...plain!, value: 'y' },
        ],
      ],
    };
    const result = applyTreeOp(source, {
      op: 'setMathEquation',
      equationId: equationOf(source).id,
      expression: changed,
    });
    if (!result.ok) throw new Error(result.reason);
    const saved = serializeOoxmlPart(result.part);
    expect(saved).toContain('<m:r><w:rPr><w:b/></w:rPr><m:t>x</m:t></m:r>');
    expect(saved).toContain('<m:r><m:t>y</m:t></m:r>');
    expect(expressionOf(result.part)).toEqual(changed);
  });

  test('refuse a format that no run of the equation has', () => {
    const italic = { ...bold!, format: { ...bold!.format, bold: false, italic: true } };
    let next = 0;
    expect(
      equationExpressionReplacementOmml(
        { ...read, rows: [[italic, plain!]] },
        () => `f${++next}`,
        equationOf(source)
      )
    ).toEqual({ ok: false, reason: 'run-format' });
  });
});

test('a format whose runs differ in other markup is not copied to another run', () => {
  // Both plain runs mean the same format but name different languages (`w:lang`), so a
  // write cannot tell which run's markup a text keeps, and it is refused.
  const part = parse(
    documentOf(
      '<m:oMath><m:r><w:rPr><w:b/></w:rPr><m:t>a</m:t></m:r>' +
        '<m:r><w:rPr><w:lang w:val="en-US"/></w:rPr><m:t>b</m:t></m:r>' +
        '<m:r><w:rPr><w:lang w:val="pl-PL"/></w:rPr><m:t>c</m:t></m:r></m:oMath>'
    )
  );
  const read = expressionOf(part) as Extract<EquationExpression, { kind: 'row' }>;
  const items = read.items as Extract<EquationExpression, { kind: 'text' }>[];
  expect(items[1]!.format).toEqual(items[2]!.format);
  let next = 0;
  const changed = { ...read, items: [items[0]!, items[1]!, { ...items[2]!, value: 'z' }] };
  expect(equationExpressionReplacementOmml(changed, () => `g${++next}`, equationOf(part))).toEqual({
    ok: false,
    reason: 'run-format',
  });
});

describe('markup that a run format does not hold', () => {
  const runs = (first: string, second: string) =>
    parse(
      documentOf(
        `<m:oMath><m:r><w:rPr>${first}</w:rPr><m:t>a</m:t></m:r>` +
          `<m:r><w:rPr>${second}</w:rPr><m:t>b</m:t></m:r></m:oMath>`
      )
    );
  const swapped = (part: OoxmlPart) => {
    const read = expressionOf(part) as Extract<EquationExpression, { kind: 'row' }>;
    const [a, b] = read.items as Extract<EquationExpression, { kind: 'text' }>[];
    return {
      ...read,
      items: [
        { ...a!, format: b!.format },
        { ...b!, format: a!.format },
      ],
    };
  };

  test('never moves with a format change', () => {
    // Swapping the formats would move each run's language to the other text.
    const part = runs('<w:b/><w:lang w:val="fr-FR"/>', '<w:i/><w:lang w:val="de-DE"/>');
    let next = 0;
    expect(
      equationExpressionReplacementOmml(swapped(part), () => `h${++next}`, equationOf(part))
    ).toEqual({ ok: false, reason: 'run-format' });
  });

  test('stays when every run holds the same such markup', () => {
    const part = runs('<w:b/><w:lang w:val="fr-FR"/>', '<w:i/><w:lang w:val="fr-FR"/>');
    const result = write(part, swapped(part));
    if (!result.ok) throw new Error(result.reason);
    const saved = serializeOoxmlPart(result.part);
    expect(saved).toContain('<w:i/><w:lang w:val="fr-FR"/></w:rPr><m:t>a</m:t>');
    expect(saved).toContain('<w:b/><w:lang w:val="fr-FR"/></w:rPr><m:t>b</m:t>');
  });
});
