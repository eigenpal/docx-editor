// Geometry of equation arrays (ECMA-376 Part 1, 22.1.2.34), fraction types (22.1.2.118),
// functions (22.1.2.39), limits (22.1.2.54, 22.1.2.56), accents (22.1.2.1), group characters
// (22.1.2.41), and phantoms (22.1.2.81).

import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import type { EquationGeometry, EquationTextGeometry } from '../equation-layout.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">` +
      `<w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const measurer = createFixedMeasurer(6, 14);

function geometryOf(math: string): EquationGeometry {
  const pages = layoutSemanticDocument(load(`<w:p><m:oMath>${math}</m:oMath></w:p>`), 1, {
    measurer,
  });
  const span = linesOf(pages)
    .flatMap((line) => line.spans)
    .find((candidate) => candidate.equation);
  if (!span?.equation) throw new Error('missing equation span');
  return span.equation.geometry;
}

interface PlacedText {
  readonly node: EquationTextGeometry;
  readonly x: number;
  readonly y: number;
}

/** Every text node with its place in the equation box. */
function texts(node: EquationGeometry, x = 0, y = 0, into: PlacedText[] = []): PlacedText[] {
  const left = x + node.box.x;
  const top = y + node.box.y;
  if (node.kind === 'text' || node.kind === 'fallback') {
    into.push({ node, x: left, y: top });
    return into;
  }
  const children: readonly EquationGeometry[] =
    node.kind === 'row'
      ? node.items
      : node.kind === 'fraction'
        ? [node.numerator, node.denominator]
        : [];
  for (const child of children) texts(child, left, top, into);
  return into;
}

const find = (all: readonly PlacedText[], value: string) => {
  const found = all.find((item) => item.node.text === value);
  if (!found) throw new Error(`missing ${value}: ${all.map((item) => item.node.text).join('|')}`);
  return found;
};

// Plain style keeps the letters as typed, so tests can find them.
const run = (value: string) => `<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>${value}</m:t></m:r>`;
const e = (value: string) => `<m:e>${run(value)}</m:e>`;

describe('equation structures without a rule of their own', () => {
  test('an equation array stacks its rows, aligns them at each odd ampersand, and draws no ampersand', () => {
    const geometry = geometryOf(`<m:eqArr>${e('x&amp;=1')}${e('yyy&amp;=22')}</m:eqArr>`);
    const all = texts(geometry);
    expect(all.some((item) => item.node.text.includes('&'))).toBe(false);
    const equals = all.filter((item) => item.node.text.startsWith('='));
    expect(equals).toHaveLength(2);
    // Both alignment points sit in one column. The space before the relation stays, as in
    // the same text without an ampersand.
    expect(equals[0]!.x).toBeCloseTo(equals[1]!.x, 6);
    const plain = texts(geometryOf(run('x=1')));
    const plainGap = find(plain, '=').x - find(plain, 'x').x - find(plain, 'x').node.box.width;
    expect(plainGap).toBeGreaterThan(0);
    const x = find(all, 'x');
    expect(equals[0]!.x - x.x - x.node.box.width).toBeCloseTo(plainGap, 6);
    // The second row is below the first.
    expect(equals[1]!.y).toBeGreaterThan(equals[0]!.y);
  });

  test('column pairs add no gap, so equal rows keep the spacing of plain text', () => {
    const all = texts(geometryOf(`<m:eqArr>${e('a+&amp;&amp;b')}${e('a+&amp;&amp;b')}</m:eqArr>`));
    const plain = texts(geometryOf(run('a+b')));
    const span = (items: readonly PlacedText[]) => find(items, 'b').x - find(items, 'a').x;
    expect(span(all)).toBeCloseTo(span(plain), 6);
  });

  test('rows without an ampersand are centred', () => {
    const all = texts(geometryOf(`<m:eqArr>${e('a')}${e('bbb')}</m:eqArr>`));
    const a = find(all, 'a');
    const b = find(all, 'bbb');
    expect(a.x + a.node.box.width / 2).toBeCloseTo(b.x + b.node.box.width / 2, 6);
  });

  test('a noBar fraction stacks its parts without a rule', () => {
    const geometry = geometryOf(
      `<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`
    );
    if (geometry.kind !== 'fraction') throw new Error(geometry.kind);
    expect(geometry.bar.width).toBe(0);
    expect(geometry.bar.height).toBe(0);
    expect(geometry.denominator.box.y).toBeGreaterThan(geometry.numerator.box.y);
  });

  test.each(['lin', 'skw'])('a %s fraction sets its parts around a slash', (type) => {
    const all = texts(
      geometryOf(
        `<m:f><m:fPr><m:type m:val="${type}"/></m:fPr><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`
      )
    );
    const a = find(all, 'a');
    const slash = find(all, '/');
    const b = find(all, 'b');
    expect(a.x).toBeLessThan(slash.x);
    expect(slash.x).toBeLessThan(b.x);
    const baseline = (item: PlacedText) => item.y + item.node.baseline;
    if (type === 'lin') expect(baseline(a)).toBeCloseTo(baseline(b), 6);
    else expect(baseline(a)).toBeLessThan(baseline(b));
  });

  test('a function sets a thin space between its name and argument', () => {
    const all = texts(geometryOf(`<m:func><m:fName>${run('sin')}</m:fName>${e('x')}</m:func>`));
    const name = find(all, 'sin');
    expect(find(all, 'x').x).toBeGreaterThan(name.x + name.node.box.width);
  });

  test('a lower limit sits centred below its base, and an upper limit above', () => {
    const lower = texts(geometryOf(`<m:limLow>${e('lim')}<m:lim>${run('n')}</m:lim></m:limLow>`));
    const base = find(lower, 'lim');
    const limit = find(lower, 'n');
    expect(limit.y).toBeGreaterThan(base.y);
    expect(limit.x + limit.node.box.width / 2).toBeCloseTo(base.x + base.node.box.width / 2, 6);
    expect(limit.node.fontSizePt).toBeLessThan(base.node.fontSizePt);
    const upper = texts(geometryOf(`<m:limUpp>${e('x')}<m:lim>${run('d')}</m:lim></m:limUpp>`));
    expect(find(upper, 'd').y).toBeLessThan(find(upper, 'x').y);
  });

  test('an accent draws the spacing form of its mark above its base', () => {
    const all = texts(geometryOf(`<m:acc>${e('a')}</m:acc>`));
    expect(find(all, '\u02c6').y).toBeLessThan(find(all, 'a').y);
  });

  test('an arrow accent spans its base', () => {
    const all = texts(
      geometryOf(`<m:acc><m:accPr><m:chr m:val="\u20d7"/></m:accPr>${e('abcd')}</m:acc>`)
    );
    const arrow = find(all, '\u2192');
    expect(arrow.node.box.width).toBeCloseTo(find(all, 'abcd').node.box.width, 6);
    expect(arrow.node.stretch?.horizontalScale).toBeGreaterThan(1);
  });

  test('a group character widens below its base by default and keeps the base on the baseline', () => {
    const geometry = geometryOf(`<m:groupChr>${e('a+b')}</m:groupChr>`);
    const all = texts(geometry);
    const brace = find(all, '\u23df');
    const base = all.find((item) => item.node.text !== '\u23df')!;
    expect(brace.y).toBeGreaterThan(base.y);
    expect(brace.node.stretch?.scale).toBe(1);
    expect(brace.node.box.width).toBeGreaterThan(6);
    expect(base.y + base.node.baseline).toBeCloseTo(geometry.baseline, 6);
  });

  test('a phantom keeps the space of its body and draws it only when shown', () => {
    const shown = geometryOf(`<m:phant>${e('xyz')}</m:phant>`);
    const hidden = geometryOf(
      `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr>${e('xyz')}</m:phant>`
    );
    expect(texts(hidden)).toHaveLength(0);
    expect(hidden.box.width).toBeCloseTo(shown.box.width, 6);
    const zero = geometryOf(`<m:phant><m:phantPr><m:zeroWid/></m:phantPr>${e('xyz')}</m:phant>`);
    expect(
      texts(zero)
        .map((item) => item.node.text)
        .join('')
    ).toBe('xyz');
    expect(zero.box.width).toBe(0);
  });

  test('a radical grows around a hidden phantom as around its shown body (22.1.2.96)', () => {
    const fraction = `<m:f><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`;
    const root = (inside: string) =>
      geometryOf(
        `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run('x')}${inside}</m:e></m:rad>`
      ).box.height;
    const plain = root('');
    const shown = root(fraction);
    const hidden = root(
      `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr><m:e>${fraction}</m:e></m:phant>`
    );
    expect(shown).toBeGreaterThan(plain);
    expect(hidden).toBeCloseTo(shown, 6);
    // A zeroed descent takes the space below the baseline away, though the body still draws.
    const zeroDescent = root(
      `<m:phant><m:phantPr><m:zeroDesc m:val="1"/></m:phantPr><m:e>${fraction}</m:e></m:phant>`
    );
    expect(zeroDescent).toBeLessThan(shown);
  });

  test('a delimiter grows around a hidden phantom as around its shown body', () => {
    const fraction = `<m:f><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`;
    const fence = (inside: string) =>
      geometryOf(`<m:d><m:e>${run('x')}${inside}</m:e></m:d>`).box.height;
    const shown = fence(fraction);
    const hidden = fence(
      `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr><m:e>${fraction}</m:e></m:phant>`
    );
    expect(shown).toBeGreaterThan(fence(''));
    expect(hidden).toBeCloseTo(shown, 6);
  });
});
