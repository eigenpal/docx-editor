// Control character color, run shading, and the n-ary operator that grows to its operand.
//
// ISO/IEC 29500-1: w:color (17.3.2.6), w:shd (17.3.2.32, CT_Shd 17.3.5), w:noProof (17.3.2.21),
// w:rFonts (17.3.2.26), m:ctrlPr (22.1.2.23), m:grow (22.1.2.43), m:nary (22.1.2.70).
import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  canonicalOoxmlFingerprint,
  equationExpressionToLinearMath,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
  type OoxmlGenericElementNode,
} from '@docx-editor.dev/core/store';
import {
  createEquationLayouter,
  layoutEquation,
  type EquationGeometry,
  type EquationNaryGeometry,
  type EquationTextGeometry,
} from '../equation-layout.ts';
import { equationInk } from '../equation-ink.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { resolveRunStyle } from '../run-style.ts';
import type { TextMeasurer } from '../semantic-records.ts';

const FONT = '<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>';
const RED = '<w:color w:val="FF0000"/>';
const run = (text: string, properties = FONT) =>
  `<m:r><w:rPr>${properties}</w:rPr><m:t>${text}</m:t></m:r>`;
const control = (properties = '') => `<m:ctrlPr><w:rPr>${FONT}${properties}</w:rPr></m:ctrlPr>`;
const fraction = (numerator: string, denominator: string, properties = '') =>
  `<m:f><m:fPr>${control(properties)}</m:fPr><m:num>${numerator}</m:num>` +
  `<m:den>${denominator}</m:den></m:f>`;
const nary = (operator: string, properties: string, body: string, controlProperties = '') =>
  `<m:nary><m:naryPr><m:chr m:val="${operator}"/>${properties}${control(controlProperties)}` +
  `</m:naryPr><m:sub>${run('0')}</m:sub><m:sup>${run('1')}</m:sup><m:e>${body}</m:e></m:nary>`;
const tall = fraction(
  fraction(run('a'), run('b')),
  fraction(fraction(run('c'), run('d')), fraction(run('e'), run('f')))
);

function read(body: string) {
  const parsed = readOoxmlPart(
    `<m:oMath xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">${body}</m:oMath>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

function project(body: string) {
  const projection = projectOmmlEquation(read(body).root as OoxmlGenericElementNode);
  if (!projection) throw new Error('missing projection');
  return projection;
}

const fixed = createFixedMeasurer(6, 14);
/** Glyph ink: letters at lowercase height, operators that reach below the baseline. */
const measurer: TextMeasurer = {
  ...fixed,
  textOutline: (text, style) => {
    const operator = /^[∑∫∬⋃√()]$/u.test(text);
    return {
      path: null,
      ink: {
        left: 0,
        top: -style.fontSizePt * (operator ? 0.7 : 0.48),
        right: fixed.measure(text, style),
        bottom: style.fontSizePt * (operator ? 0.2 : 0),
      },
    };
  },
};
const style = Object.freeze({ ...resolveRunStyle([]), fontSizePt: 20 });
const layout = (body: string): EquationGeometry =>
  layoutEquation(project(body), measurer, style).geometry;

function find<K extends EquationGeometry['kind']>(
  node: EquationGeometry,
  kind: K
): Extract<EquationGeometry, { kind: K }>[] {
  const found: EquationGeometry[] = node.kind === kind ? [node] : [];
  const children: (EquationGeometry | undefined)[] =
    node.kind === 'row'
      ? [...node.items]
      : node.kind === 'fraction'
        ? [node.numerator, node.denominator]
        : node.kind === 'radical'
          ? [node.sign, node.radicand, node.degree]
          : node.kind === 'bar' || node.kind === 'borderBox'
            ? [node.body]
            : node.kind === 'delimiter'
              ? [...node.fences, ...node.items]
              : node.kind === 'script'
                ? [node.base, node.subscript, node.superscript]
                : node.kind === 'nary'
                  ? [node.operator, node.body, node.lowerLimit, node.upperLimit]
                  : [];
  for (const child of children) if (child) found.push(...find(child, kind));
  return found as Extract<EquationGeometry, { kind: K }>[];
}

const colorsOf = (node: EquationGeometry) =>
  find(node, 'text').map((text) => [text.text, text.runStyle?.color ?? null]);

describe('m:ctrlPr color', () => {
  test('the projection reads the control color, and auto names none', () => {
    const colored = project(fraction(run('a'), run('b'), '<w:color w:val="ff0000"/>'));
    expect(colored.expression).toMatchObject({ kind: 'fraction', controlColor: 'FF0000' });
    const automatic = project(fraction(run('a'), run('b'), '<w:color w:val="auto"/>'));
    expect(automatic.expression).not.toHaveProperty('controlColor');
  });

  test('rules draw in the control color; arguments keep their own color', () => {
    const geometry = layout(
      fraction(run('a'), run('b', `${FONT}${'<w:color w:val="0000FF"/>'}`), RED)
    );
    expect(find(geometry, 'fraction')[0]!.ruleColor).toBe('FF0000');
    expect(colorsOf(geometry)).toEqual([
      ['𝑎', null],
      ['𝑏', '0000FF'],
    ]);
    const bar = layout(
      `<m:bar><m:barPr><m:pos m:val="top"/>${control(RED)}</m:barPr><m:e>${run('x')}</m:e></m:bar>`
    );
    expect(find(bar, 'bar')[0]!.ruleColor).toBe('FF0000');
    const boxed = layout(
      `<m:borderBox><m:borderBoxPr><m:strikeBLTR/>${control(RED)}</m:borderBoxPr>` +
        `<m:e>${run('x')}</m:e></m:borderBox>`
    );
    expect(find(boxed, 'borderBox')[0]!.ruleColor).toBe('FF0000');
  });

  test('the radical sign and rule take the color, the degree does not', () => {
    const geometry = layout(
      `<m:rad><m:radPr>${control(RED)}</m:radPr><m:deg>${run('3')}</m:deg>` +
        `<m:e>${run('x')}</m:e></m:rad>`
    );
    const radical = find(geometry, 'radical')[0]!;
    expect(radical.ruleColor).toBe('FF0000');
    expect(radical.sign.runStyle?.color).toBe('FF0000');
    expect(colorsOf(radical.degree!)).toEqual([['3', null]]);
  });

  test('delimiter characters and the n-ary operator take the color, limits do not', () => {
    const delimited = layout(
      `<m:d><m:dPr><m:sepChr m:val="|"/>${control(RED)}</m:dPr>` +
        `<m:e>${run('a')}</m:e><m:e>${run('b')}</m:e></m:d>`
    );
    expect(colorsOf(delimited)).toEqual([
      ['(', 'FF0000'],
      ['|', 'FF0000'],
      [')', 'FF0000'],
      ['𝑎', null],
      ['𝑏', null],
    ]);
    const operator = layout(nary('∑', '', run('k'), RED)) as EquationNaryGeometry;
    expect(operator.operator.runStyle?.color).toBe('FF0000');
    expect(colorsOf(operator.lowerLimit!)).toEqual([['0', null]]);
    expect(colorsOf(operator.body)).toEqual([['𝑘', null]]);
  });

  test('a structure inside a colored one keeps its own control color', () => {
    const geometry = layout(
      fraction(
        `<m:rad><m:radPr>${control()}</m:radPr><m:deg/><m:e>${run('x')}</m:e></m:rad>`,
        run('2'),
        RED
      )
    );
    expect(find(geometry, 'fraction')[0]!.ruleColor).toBe('FF0000');
    const radical = find(geometry, 'radical')[0]!;
    expect(radical.ruleColor).toBeUndefined();
    expect(radical.sign.runStyle?.color ?? null).toBeNull();
  });
});

describe('w:shd in math runs', () => {
  test.each([
    ['a clear fill', '<w:shd w:val="clear" w:color="auto" w:fill="ffff00"/>', 'FFFF00'],
    ['a pattern', '<w:shd w:val="pct25" w:color="FF0000" w:fill="FFFFFF"/>', 'FFBFBF'],
    [
      'a theme fill beside its hex value',
      '<w:shd w:val="clear" w:color="auto" w:fill="D9E2F3" w:themeFill="accent1" w:themeFillTint="33"/>',
      'D9E2F3',
    ],
    ['no shading', '<w:shd w:val="nil"/>', null],
  ])('%s draws as body text shading', (_name, shading, fill) => {
    const projection = project(run('x', `${FONT}${shading}`));
    expect(JSON.stringify(projection.expression)).not.toContain('"fallback"');
    const [text] = find(layout(run('x', `${FONT}${shading}`)), 'text');
    expect(text!.runStyle?.shading ?? null).toBe(fill);
  });

  test.each([
    ['a missing pattern', '<w:shd w:fill="FFFF00"/>'],
    ['an unknown pattern', '<w:shd w:val="dots" w:fill="FFFF00"/>'],
    ['a named fill', '<w:shd w:val="clear" w:fill="yellow"/>'],
    ['an unknown attribute', '<w:shd w:val="clear" w:fill="FFFF00" w:style="x"/>'],
  ])('%s keeps the bounded fallback', (_name, shading) => {
    expect(JSON.stringify(project(run('x', `${FONT}${shading}`)).expression)).toContain(
      '"fallback"'
    );
  });

  test('a shaded run refuses compact replacement and keeps its source', () => {
    const body = run('x', `${FONT}<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>`);
    expect(equationExpressionToLinearMath(project(body).expression)).toBe('');
    const part = read(body);
    const reread = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!reread.ok) throw new Error(reread.reason);
    expect(canonicalOoxmlFingerprint(reread.part.root)).toBe(canonicalOoxmlFingerprint(part.root));
  });
});

describe('source-only run properties', () => {
  const texts = (expression: EquationExpression): EquationExpression[] =>
    expression.kind === 'row' ? expression.items.flatMap(texts) : [expression];

  test.each([
    ['proofing turned off', '<w:noProof w:val="0"/>'],
    ['proofing turned off beside a font', `${FONT}<w:noProof w:val="false"/>`],
    [
      'a theme font for a slot the text does not use',
      '<w:rFonts w:eastAsiaTheme="minorEastAsia"/>',
    ],
    [
      'theme fonts for two unused slots',
      '<w:rFonts w:eastAsiaTheme="minorEastAsia" w:cstheme="minorBidi"/>',
    ],
  ])('%s draws as math and keeps the source', (_name, properties) => {
    const projection = project(run('x', properties) + run('=1'));
    const [first] = texts(projection.expression);
    expect(first).toMatchObject({ kind: 'text', format: { fontFamily: 'Cambria Math' } });
    // A format refuses compact replacement, so the properties are never written away.
    expect(equationExpressionToLinearMath(projection.expression)).toBe('');
  });
});

describe('m:grow', () => {
  const operatorOf = (geometry: EquationGeometry) => find(geometry, 'nary')[0]!;
  const inkHeight = (node: EquationTextGeometry) => {
    const ink = equationInk(node, measurer);
    return ink.ascent + ink.descent;
  };

  test('an operator keeps its size beside an operand no taller than itself', () => {
    const off = layout(nary('∑', '', run('x')));
    const on = layout(nary('∑', '<m:grow/>', run('x')));
    expect(on).toEqual(off);
  });

  test('a sum grows to a larger size that covers the operand, centred on the axis', () => {
    const off = operatorOf(layout(nary('∑', '', tall)));
    const on = operatorOf(layout(nary('∑', '<m:grow/>', tall)));
    const body = equationInk(on.body, measurer);
    expect(inkHeight(on.operator)).toBeGreaterThan(inkHeight(off.operator) * 2);
    expect(inkHeight(on.operator)).toBeGreaterThanOrEqual(
      0.91 * (body.ascent + body.descent) - 1e-6
    );
    // A sum grows evenly, so it widens with its height and needs no vertical stretch.
    expect(on.operator.stretch).toBeUndefined();
    expect(on.operator.box.width).toBeGreaterThan(off.operator.box.width * 2);
    const ink = equationInk(on.operator, measurer);
    const rise = on.baseline - (on.operator.box.y + on.operator.baseline);
    const centre = rise + (ink.ascent - ink.descent) / 2;
    expect(centre).toBeCloseTo((585 / 2048) * 20, 6);
  });

  test('a grown integral stays narrow and stretches vertically', () => {
    const sum = operatorOf(layout(nary('∑', '<m:grow/>', tall)));
    const integral = operatorOf(layout(nary('∫', '<m:grow/>', tall)));
    expect(integral.operator.stretch?.scale).toBeGreaterThan(1);
    expect(integral.operator.box.width / inkHeight(integral.operator)).toBeLessThan(
      sum.operator.box.width / inkHeight(sum.operator)
    );
  });

  test('limits beside a grown operator attach to the top and bottom of its ink', () => {
    const geometry = operatorOf(layout(nary('∑', '<m:grow/>', tall)));
    const ink = equationInk(geometry.operator, measurer);
    const operatorBaseline = geometry.operator.box.y + geometry.operator.baseline;
    const inkTop = operatorBaseline - ink.ascent;
    const inkBottom = operatorBaseline + ink.descent;
    const upperBaseline = geometry.upperLimit!.box.y + geometry.upperLimit!.baseline;
    const lowerBaseline = geometry.lowerLimit!.box.y + geometry.lowerLimit!.baseline;
    expect(upperBaseline - inkTop).toBeCloseTo((460 / 2048) * 20, 6);
    expect(lowerBaseline - inkBottom).toBeCloseTo((320 / 2048) * 20, 6);
    expect(geometry.upperLimit!.box.x).toBeGreaterThanOrEqual(geometry.operator.box.width);
  });

  test('limits below and above a grown operator keep their clearances from its ink', () => {
    const display = createEquationLayouter(measurer)(project(nary('∑', '<m:grow/>', tall)), style, {
      display: true,
    });
    const geometry = operatorOf(display.geometry);
    const ink = equationInk(geometry.operator, measurer);
    const operatorBaseline = geometry.operator.box.y + geometry.operator.baseline;
    const upperBaseline = geometry.upperLimit!.box.y + geometry.upperLimit!.baseline;
    const lowerBaseline = geometry.lowerLimit!.box.y + geometry.lowerLimit!.baseline;
    // The upper limit baseline rises at least 500 units above the ink, and the lower one
    // drops at least 1240 units below it.
    expect(operatorBaseline - ink.ascent - upperBaseline).toBeCloseTo((500 / 2048) * 20, 6);
    expect(lowerBaseline - (operatorBaseline + ink.descent)).toBeCloseTo((1240 / 2048) * 20, 6);
  });

  test('a grown operator sets the structure extent by its ink, not its font box', () => {
    const on = operatorOf(layout(nary('∑', '<m:grow/>', tall)));
    expect(on.grown).toBe(true);
    const ink = equationInk(on.operator, measurer);
    const operatorBaseline = on.operator.box.y + on.operator.baseline;
    expect(operatorBaseline - ink.ascent).toBeGreaterThanOrEqual(-1e-6);
    // The font box of the large glyph reaches past the structure.
    expect(
      on.operator.box.y < 0 || on.operator.box.y + on.operator.box.height > on.box.height
    ).toBe(true);
  });

  test('an operator without larger sizes keeps its size', () => {
    const off = layout(nary('Π', '', tall));
    expect(layout(nary('Π', '<m:grow/>', tall))).toEqual(off);
  });

  test('the stored OMML stays unchanged', () => {
    const part = read(nary('∑', '<m:grow/>', tall, RED));
    const reread = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!reread.ok) throw new Error(reread.reason);
    expect(canonicalOoxmlFingerprint(reread.part.root)).toBe(canonicalOoxmlFingerprint(part.root));
  });
});

test('shared geometry follows a change of paint around the equation', () => {
  const layouter = createEquationLayouter(measurer);
  const projection = project(run('x'));
  const plain = layouter(projection, style, {});
  const highlighted = layouter(projection, Object.freeze({ ...style, highlight: 'yellow' }), {});
  expect(find(plain.geometry, 'text')[0]!.runStyle?.highlight ?? null).toBeNull();
  expect(find(highlighted.geometry, 'text')[0]!.runStyle?.highlight).toBe('yellow');
});
