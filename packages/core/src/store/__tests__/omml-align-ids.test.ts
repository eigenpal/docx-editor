// The id alignment of `setMathEquation` (`omml-align-ids.ts`): an equation that declares its own
// math namespace, root declarations, an attribute change on an aligned node, row moves, and two
// fuzzes that compare the aligned output with the replacement (ECMA-376 Part 1, 22.1.2.77 and
// 22.1.2.60).

import { describe, expect, test } from 'bun:test';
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
import { alignEquationIds, outerNamespaceScope } from '../package/omml-align-ids.ts';
import { replaceNode } from '../package/ooxml-edit.ts';
import { equationExpressionReplacementOmml } from '../package/omml-equation.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const metadata = {
  name: '/word/document.xml',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
};

function parse(paragraph: string, declareMath = true): OoxmlPart {
  const loaded = readOoxmlPart(
    `<w:document xmlns:w="${W}"${declareMath ? ` xmlns:m="${M}"` : ''}><w:body>` +
      `<w:p>${paragraph}</w:p></w:body></w:document>`,
    metadata
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.part;
}

function equationOf(part: OoxmlPart): OoxmlElement {
  const find = (node: OoxmlNode): OoxmlElement | null => {
    if (node.kind === 'textValue') return null;
    if (node.kind === 'generic' && node.namespaceUri === M && node.localName === 'oMath') {
      return node;
    }
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  return find(part.root)!;
}

const expressionOf = (part: OoxmlPart) => projectOmmlEquation(equationOf(part))!.expression;

function ids(node: OoxmlNode, into = new Set<string>()): Set<string> {
  into.add(node.id);
  if (node.kind !== 'textValue') for (const child of node.children) ids(child, into);
  return into;
}

/** Content by namespace URI, local name, attributes, and text: no ids, no prefixes. */
function content(node: OoxmlNode): unknown {
  if (node.kind === 'textValue') return { text: node.value };
  return {
    name: `${node.namespaceUri} ${node.localName}`,
    attributes: node.attributes.map((a) => `${a.namespaceUri} ${a.localName}=${a.value}`),
    children: node.children.map(content),
  };
}

describe('an equation that declares its own math namespace', () => {
  const fraction = (prefix: string) =>
    `<${prefix}f><${prefix}num><${prefix}r><${prefix}t>a</${prefix}t></${prefix}r></${prefix}num>` +
    `<${prefix}den><${prefix}r><${prefix}t>b</${prefix}t></${prefix}r></${prefix}den></${prefix}f>`;
  const cases = [
    ['a prefix of its own', `<mm:oMath xmlns:mm="${M}">${fraction('mm:')}</mm:oMath>`],
    ['a default namespace', `<oMath xmlns="${M}">${fraction('')}</oMath>`],
  ] as const;
  for (const [name, math] of cases) {
    test(`with ${name} takes compact and expression edits, and saves valid markup`, () => {
      const part = parse(math, false);
      const equationId = equationOf(part).id;
      const before = ids(equationOf(part));
      const compact = applyTreeOp(part, { op: 'setMathEquation', equationId, linear: '{a}/{c}' });
      if (!compact.ok) throw new Error(compact.reason);
      // The rebuilt root keeps the source declaration, so the unchanged numerator (with its
      // run, text element, and text) and the fraction elements keep their ids.
      const after = ids(equationOf(compact.part));
      expect([...after].filter((id) => before.has(id)).length).toBeGreaterThanOrEqual(8);
      const saved = readOoxmlPart(serializeOoxmlPart(compact.part), metadata);
      if (!saved.ok) throw new Error(saved.reason);
      expect(serializeOoxmlPart(compact.part)).toContain('<m:t>c</m:t>');
      expect(expressionOf(saved.part)).toEqual(expressionOf(compact.part));
      const fractionExpression = expressionOf(compact.part);
      const changed = JSON.parse(JSON.stringify(fractionExpression).replace('"c"', '"d"'));
      const written = applyTreeOp(compact.part, {
        op: 'setMathEquation',
        equationId,
        expression: changed as EquationExpression,
      });
      if (!written.ok) throw new Error(written.reason);
      const reopened = readOoxmlPart(serializeOoxmlPart(written.part), metadata);
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(expressionOf(reopened.part)).toEqual(changed);
    });
  }
});

describe('root declarations', () => {
  const fraction =
    '<mm:f><mm:num><mm:r><mm:t>a</mm:t></mm:r></mm:num>' +
    '<mm:den><mm:r><mm:t>b</mm:t></mm:r></mm:den></mm:f>';
  /** `linear` written for the first equation of `part`, without the root's own declaration. */
  const replacementFor = (part: OoxmlPart, linear: string) => {
    const written = applyTreeOp(part, {
      op: 'setMathEquation',
      equationId: equationOf(part).id,
      linear,
    });
    if (!written.ok) throw new Error(written.reason);
    return equationOf(written.part);
  };

  test('an old root declaration that a kept node needs stays, and only that one', () => {
    const part = parse(
      `<mm:oMath xmlns:mm="${M}" xmlns:unused="urn:unused">${fraction}</mm:oMath>`,
      false
    );
    const equation = replacementFor(part, '{a}/{c}');
    const declared = equation.namespaceBindings.map((b) => `${b.prefix}=${b.namespaceUri}`);
    // `mm` resolves the kept numerator; `m` resolves the new nodes; `unused` goes.
    expect(declared.sort()).toEqual([`m=${M}`, `mm=${M}`]);
  });

  test('an old root declaration does not rebind a prefix that new content uses from outside', () => {
    // The old root binds `m` to another URI. New content that uses `m` from the paragraph must
    // keep resolving to the math namespace, so the old declaration goes, and the old nodes
    // that need it are new.
    const part = parse(
      `<mm:oMath xmlns:mm="${M}" xmlns:m="urn:a">${fraction}<m:x/></mm:oMath>`,
      true
    );
    const previous = equationOf(part);
    let next = 0;
    const text = (value: string): EquationExpression => ({ kind: 'text', value });
    const generated = equationExpressionReplacementOmml(
      { kind: 'fraction', numerator: text('a'), denominator: text('b') },
      () => `new-${++next}`,
      null
    );
    if (!generated.ok) throw new Error(generated.reason);
    // A replacement that uses `m` from the outer scope, as a writer may.
    const replacement = { ...generated.equation, namespaceBindings: [] } as OoxmlElement;
    const scope = outerNamespaceScope(part, previous.id);
    const aligned = alignEquationIds(previous, replacement, scope) as OoxmlElement;
    expect(aligned.namespaceBindings.some((b) => b.prefix === 'm')).toBe(false);
    expect(content(aligned)).toEqual(content(replacement));
    const saved = replaceNode(part, previous.id, aligned);
    if (!saved.ok) throw new Error(saved.issues[0]!.code);
    const reopened = readOoxmlPart(serializeOoxmlPart(saved.part), metadata);
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(content(equationOf(reopened.part))).toEqual(content(replacement));
  });

  test('a declaration that the outer scope already makes is not written again', () => {
    const part = parse(`<m:oMath xmlns:m="${M}"><m:r><m:t>a</m:t></m:r></m:oMath>`);
    expect(replacementFor(part, 'b').namespaceBindings).toEqual([]);
  });
});

test('a removed property element does not cost the content its ids', () => {
  // A compact write drops the default `m:dPr` and `m:mPr`. The one `m:e` and the one `m:mr`
  // on each side keep their ids, so the edit replaces only the changed text.
  const part = parse(
    '<m:oMath><m:d><m:dPr><m:begChr m:val="("/></m:dPr><m:e><m:m><m:mPr><m:mcs><m:mc>' +
      '<m:mcPr><m:count m:val="1"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr>' +
      '<m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:mr></m:m></m:e></m:d></m:oMath>'
  );
  const before = ids(equationOf(part));
  const written = applyTreeOp(part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    linear: '(■(b))',
  });
  if (!written.ok) throw new Error(written.reason);
  const added = [...ids(equationOf(written.part))].filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  expect(serializeOoxmlPart(written.part)).toContain('<m:t>b</m:t>');
});

test('an attribute change on an aligned node keeps its id and writes the new value', () => {
  const part = parse(
    '<m:oMath><m:m><m:mPr><m:baseJc m:val="top"/></m:mPr>' +
      '<m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:mr></m:m></m:oMath>'
  );
  const read = expressionOf(part) as Extract<EquationExpression, { kind: 'matrix' }>;
  const first = applyTreeOp(part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    expression: read,
  });
  if (!first.ok) throw new Error(first.reason);
  const before = ids(equationOf(first.part));
  const second = applyTreeOp(first.part, {
    op: 'setMathEquation',
    equationId: equationOf(part).id,
    expression: { ...read, baseJustification: 'bottom' },
  });
  if (!second.ok) throw new Error(second.reason);
  const xml = serializeOoxmlPart(second.part);
  expect(xml).toContain('<m:baseJc m:val="bottom"/>');
  expect(xml).not.toContain('m:val="top"');
  // The property element keeps its id: the change is an attribute change, not a new node.
  expect([...ids(equationOf(second.part))].filter((id) => !before.has(id))).toEqual([]);
  expect(expressionOf(second.part)).toMatchObject({ baseJustification: 'bottom' });
});

describe('row gaps', () => {
  const text = (value: string): EquationExpression => ({ kind: 'text', value });
  const matrix = (rows: string[][]): EquationExpression => ({
    kind: 'matrix',
    rows: rows.map((row) => row.map(text)),
    columns: [],
    baseJustification: 'center',
    hidePlaceholders: false,
    rowSpacing: { rule: 0, value: 0 },
    columnGap: { rule: 0, value: 0 },
    minColumnWidth: 0,
  });
  const rowsOf = (equation: OoxmlNode): OoxmlNode[] => {
    const m = (equation as OoxmlElement).children[0] as OoxmlElement;
    return m.children.filter((child) => child.kind !== 'textValue' && child.localName === 'mr');
  };
  const align = (before: string[][], after: string[][]) => {
    let next = 0;
    const write = (value: EquationExpression, prefix: string) => {
      const result = equationExpressionReplacementOmml(value, () => `${prefix}${++next}`, null);
      if (!result.ok) throw new Error(result.reason);
      return result.equation;
    };
    const previous = write(matrix(before), 'old-');
    const aligned = alignEquationIds(previous, write(matrix(after), 'new-'), new Map([['m', M]]));
    return { previous: rowsOf(previous), aligned: rowsOf(aligned) };
  };

  test('rows changed in one write keep their ids place by place', () => {
    // Two and three neighbor rows change: each keeps its id, so a concurrent edit stays.
    const two = align(
      [
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
      ],
      [
        ['P', 'b'],
        ['Q', 'd'],
        ['e', 'f'],
      ]
    );
    expect(two.aligned.map((row) => row.id)).toEqual(two.previous.map((row) => row.id));
    const three = align(
      [
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
      ],
      [
        ['P', 'b'],
        ['Q', 'd'],
        ['R', 'f'],
      ]
    );
    expect(three.aligned.map((row) => row.id)).toEqual(three.previous.map((row) => row.id));
  });

  test('rows that hold no identical cell at the same index keep no id', () => {
    // `b` and `c` move to other indexes: the rows changed and moved, so neither keeps its id,
    // and a concurrent edit in them is lost instead of moved.
    const { previous, aligned } = align(
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
      [
        ['b', 'X'],
        ['Y', 'c'],
      ]
    );
    const old = new Set(previous.map((row) => row.id));
    expect(aligned.filter((row) => old.has(row.id))).toEqual([]);
  });

  test('rows of one cell pair by place, because the write carries no move', () => {
    const { previous, aligned } = align([['a'], ['b'], ['c']], [['X'], ['b'], ['Y']]);
    expect(aligned.map((row) => row.id)).toEqual(previous.map((row) => row.id));
  });

  test('a gap whose sizes differ keeps no row id', () => {
    // Row 0 deleted and row 1 changed in one write: matching by place would give the changed
    // row the id of the deleted one, and move another participant's edit into it.
    const { previous, aligned } = align(
      [
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
      ],
      [
        ['C', 'd'],
        ['e', 'f'],
      ]
    );
    const old = new Set(previous.map((row) => row.id));
    expect(old.has(aligned[0]!.id)).toBe(false);
    expect(aligned[1]).toBe(previous[2]);
  });

  test('rows in a new order keep the row that did not move', () => {
    // Every row matches once: the chain in order with the least movement is the middle row.
    const { previous, aligned } = align(
      [
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
      ],
      [
        ['e', 'f'],
        ['c', 'd'],
        ['a', 'b'],
      ]
    );
    const old = new Set(previous.map((row) => row.id));
    expect(aligned[1]).toBe(previous[1]);
    expect(old.has(aligned[0]!.id)).toBe(false);
    expect(old.has(aligned[2]!.id)).toBe(false);
  });

  test('in a list with a move, a changed row keeps no id by place', () => {
    // Rows 0 and 3 swap and row 1 changes. Without the move rule, the changed row (and the
    // moved rows) would take old ids by place, although the rows around them moved.
    const { previous, aligned } = align(
      [
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
        ['g', 'h'],
      ],
      [
        ['g', 'h'],
        ['C', 'd'],
        ['e', 'f'],
        ['a', 'b'],
      ]
    );
    const old = new Set(previous.map((row) => row.id));
    expect(aligned[2]).toBe(previous[2]);
    expect(aligned.filter((row) => old.has(row.id))).toEqual([previous[2]]);
  });

  test('many unique rows in reverse order keep one row', () => {
    const size = 50;
    const rows = Array.from({ length: size }, (_, at) => [`r${at}`]);
    const { previous, aligned } = align(rows, [...rows].reverse());
    const old = new Set(previous.map((row) => row.id));
    expect(aligned.filter((row) => old.has(row.id))).toHaveLength(1);
  });
});

describe('alignment fuzz', () => {
  // A small deterministic generator: rows, fractions, scripts, delimiters, and matrices.
  let seed = 2248;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed % limit;
  };
  const letters = 'abcxyz';
  const leaf = (): EquationExpression => ({
    kind: 'text',
    value: letters[random(letters.length)]!,
  });
  const expression = (depth: number): EquationExpression => {
    if (depth === 0) return leaf();
    switch (random(5)) {
      case 0:
        return { kind: 'row', items: [expression(depth - 1), expression(depth - 1)] };
      case 1:
        return {
          kind: 'fraction',
          numerator: expression(depth - 1),
          denominator: expression(depth - 1),
        };
      case 2:
        return { kind: 'script', base: leaf(), superscript: expression(depth - 1) };
      case 3: {
        const size = 1 + random(3);
        return {
          kind: 'matrix',
          rows: Array.from({ length: size }, () =>
            Array.from({ length: size }, () => expression(depth - 2 < 0 ? 0 : depth - 2))
          ),
          columns: [],
          baseJustification: (['top', 'center', 'bottom'] as const)[random(3)]!,
          hidePlaceholders: false,
          rowSpacing: { rule: 0, value: 0 },
          columnGap: { rule: 0, value: 0 },
          minColumnWidth: 0,
        };
      }
      default:
        return {
          kind: 'delimiter',
          opening: '(',
          closing: ')',
          separator: '|',
          items: [expression(depth - 1)],
          grow: true,
          shape: 'centered',
        };
    }
  };

  /** The first list of items or rows that `change` accepts, changed; other nodes as they are. */
  const changeFirstList = (
    value: EquationExpression,
    change: (list: readonly unknown[], rows: boolean) => unknown[] | null
  ): EquationExpression => {
    let done = false;
    const walk = (node: unknown): unknown => {
      if (done || node === null || typeof node !== 'object') return node;
      if (Array.isArray(node)) return node.map(walk);
      const record = node as Record<string, unknown>;
      for (const key of ['items', 'rows'] as const) {
        const list = record[key];
        if (!done && Array.isArray(list)) {
          const changed = change(list, key === 'rows');
          if (changed) {
            done = true;
            return { ...record, [key]: changed };
          }
        }
      }
      return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, walk(entry)]));
    };
    return walk(value) as EquationExpression;
  };

  /** A small change of `value`: one text, a move, a repeated sibling, a row removed. */
  const mutate = (value: EquationExpression): EquationExpression => {
    switch (random(5)) {
      case 0:
        return JSON.parse(
          JSON.stringify(value).replace(/"value":"[a-z]"/, `"value":"${letters[random(6)]}"`)
        );
      case 1:
        // A move: the first list of two or more in reverse order.
        return changeFirstList(value, (list) => (list.length > 1 ? [...list].reverse() : null));
      case 2:
        return { kind: 'row', items: [value, value] };
      case 3:
        return changeFirstList(value, (list, rows) =>
          rows && list.length > 1 ? list.slice(1) : null
        );
      default:
        return expression(3);
    }
  };

  /** The old tree written with another prefix, or with the default namespace, on its root. */
  const reprefix = (node: OoxmlNode, variant: number, root = true): OoxmlNode => {
    if (node.kind === 'textValue' || variant === 0) return node;
    const element = variant === 1 ? 'mm' : undefined;
    const attribute = variant === 1 ? 'mm' : 'ma';
    return {
      ...node,
      prefix: node.namespaceUri === M ? element : node.prefix,
      attributes: node.attributes.map((a) =>
        a.namespaceUri === M ? { ...a, prefix: attribute } : a
      ),
      namespaceBindings: root
        ? variant === 1
          ? [{ prefix: 'mm', namespaceUri: M }]
          : [
              { prefix: '', namespaceUri: M },
              { prefix: 'ma', namespaceUri: M },
            ]
        : node.namespaceBindings,
      children: node.children.map((child) => reprefix(child, variant, false)),
    } as OoxmlNode;
  };

  /** Every element and attribute prefix of `node` resolves to its namespace URI. */
  const resolves = (node: OoxmlNode, scope: ReadonlyMap<string, string>): boolean => {
    if (node.kind === 'textValue') return true;
    const inner = new Map(scope);
    for (const binding of node.namespaceBindings) inner.set(binding.prefix, binding.namespaceUri);
    if (inner.get(node.prefix ?? '') !== node.namespaceUri) return false;
    for (const a of node.attributes) {
      if (a.prefix !== undefined && a.prefix !== 'xml' && inner.get(a.prefix) !== a.namespaceUri) {
        return false;
      }
    }
    return node.children.every((child) => resolves(child, inner));
  };

  test('keeps the content, unique old ids in their old order, and resolvable prefixes', () => {
    for (let round = 0; round < 600; round += 1) {
      const scope = new Map([
        ['m', M],
        ['w', W],
      ]);
      let next = 0;
      const write = (value: EquationExpression, prefix: string) => {
        const result = equationExpressionReplacementOmml(value, () => `${prefix}${++next}`, null);
        if (!result.ok) return null;
        return result.equation;
      };
      const left = expression(3);
      const written = write(left, 'old-');
      const replacement = write(mutate(left), 'new-');
      if (!written || !replacement) continue;
      const previous = reprefix(written, round % 3) as OoxmlElement;
      const aligned = alignEquationIds(previous, replacement, scope);
      expect(content(aligned)).toEqual(content(replacement));
      expect(resolves(aligned, scope)).toBe(true);
      expect(aligned.id).toBe(previous.id);
      const oldIds = ids(previous);
      const all: string[] = [];
      const oldIndex = new Map<string, number>();
      const indexOld = (node: OoxmlNode) => {
        if (node.kind === 'textValue') return;
        node.children.forEach((child, index) => {
          oldIndex.set(child.id, index);
          indexOld(child);
        });
      };
      indexOld(previous);
      const collect = (node: OoxmlNode) => {
        all.push(node.id);
        if (node.kind === 'textValue') return;
        // Kept children stay in their old relative order: no move.
        const kept = node.children.filter((child) => oldIds.has(child.id));
        const order = kept.map((child) => oldIndex.get(child.id)!);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        node.children.forEach(collect);
      };
      collect(aligned);
      expect(new Set(all).size).toBe(all.length);
      for (const id of all) {
        expect(id.startsWith('old-') ? oldIds.has(id) : id.startsWith('new-')).toBe(true);
      }
    }
  });
});
