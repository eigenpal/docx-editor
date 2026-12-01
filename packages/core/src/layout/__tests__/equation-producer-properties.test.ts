// Run properties and n-ary properties that common OMML producers write. Each one draws as
// math, never as the bounded text fallback, and the stored OMML stays unchanged.
//
// ISO/IEC 29500-1: w:color (17.3.2.6), w:highlight (17.3.2.15), w:noProof (17.3.2.21),
// w:rFonts (17.3.2.26), m:ctrlPr (22.1.2.23), m:grow (22.1.2.43), m:naryPr (22.1.2.72),
// m:subHide (22.1.2.113), m:supHide (22.1.2.115).
import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  applyTreeOp,
  canonicalOoxmlFingerprint,
  equationExpressionToLinearMath,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
  type OoxmlGenericElementNode,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import { layoutEquation, type EquationGeometry } from '../equation-layout.ts';
import { shownNaryParts } from '../equation-nary.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { resolveRunStyle } from '../run-style.ts';

const FONT = '<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>';
const run = (properties: string, text = 'x') =>
  `<m:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<m:t>${text}</m:t></m:r>`;
const fraction = (control: string) =>
  `<m:f><m:fPr><m:ctrlPr><w:rPr>${control}</w:rPr></m:ctrlPr></m:fPr>` +
  `<m:num>${run(FONT)}</m:num><m:den>${run(FONT, '2')}</m:den></m:f>`;
const integral = (properties: string, lower = '', upper = '') =>
  `<m:nary><m:naryPr><m:chr m:val="∫"/>${properties}</m:naryPr>` +
  `<m:sub>${lower}</m:sub><m:sup>${upper}</m:sup><m:e>${run(FONT)}</m:e></m:nary>`;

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

const hasFallback = (expression: EquationExpression): boolean =>
  JSON.stringify(expression).includes('"kind":"fallback"');

function texts(expression: EquationExpression): Extract<EquationExpression, { kind: 'text' }>[] {
  switch (expression.kind) {
    case 'text':
      return [expression];
    case 'row':
      return expression.items.flatMap(texts);
    default:
      return [];
  }
}

const measurer = createFixedMeasurer(6, 14);
const style = Object.freeze({ ...resolveRunStyle([]), fontSizePt: 24 });
const layout = (body: string): EquationGeometry =>
  layoutEquation(project(body), measurer, style).geometry;

describe('math run properties', () => {
  test.each([
    ['a color', run(`${FONT}<w:color w:val="ff0000"/>`)],
    ['an automatic color', run(`${FONT}<w:color w:val="auto"/>`)],
    [
      'a theme color',
      run(`${FONT}<w:color w:val="4472C4" w:themeColor="accent1" w:themeShade="BF"/>`),
    ],
    ['a highlight', run(`${FONT}<w:highlight w:val="yellow"/>`)],
    [
      'a font hint',
      run('<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math" w:hint="eastAsia"/>'),
    ],
    [
      'a theme font for a slot the text does not use',
      run(
        '<w:rFonts w:ascii="Cambria Math" w:eastAsiaTheme="minorEastAsia" w:hAnsi="Cambria Math"/>'
      ),
    ],
    ['proofing off', run(`${FONT}<w:noProof/>`)],
    ['complex-script italic beside a color', run(`${FONT}<w:i/><w:iCs/><w:color w:val="00B050"/>`)],
    ['a control color', fraction(`${FONT}<w:i/><w:color w:val="FF0000"/>`)],
    [
      'a control font hint',
      fraction('<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math" w:hint="eastAsia"/>'),
    ],
  ])('%s draws as math', (_name, body) => {
    expect(hasFallback(project(body).expression)).toBe(false);
  });

  test.each([
    ['a named color', run('<w:color w:val="red"/>')],
    ['a color without a value', run('<w:color w:themeColor="accent1"/>')],
    ['an unknown highlight', run('<w:highlight w:val="pink"/>')],
    ['an unknown font hint', run('<w:rFonts w:hint="latin"/>')],
    ['an unknown theme font', run('<w:rFonts w:asciiTheme="minorLatin"/>')],
    // The lane does not read the theme part, so text drawn through a theme slot has no face.
    ['a theme font for the slot of its text', run('<w:rFonts w:asciiTheme="minorHAnsi"/>')],
    ['a control color named by word', fraction('<w:color w:val="red"/>')],
  ])('%s keeps the bounded fallback', (_name, body) => {
    expect(hasFallback(project(body).expression)).toBe(true);
  });

  test('a theme font falls back only for the run whose text uses it', () => {
    const projection = project(
      run('<w:rFonts w:ascii="Cambria Math" w:eastAsiaTheme="minorEastAsia"/>', '数') +
        run(FONT, 'y')
    );
    const row = projection.expression;
    if (row.kind !== 'row') throw new Error(`expected a row, got ${row.kind}`);
    expect(row.items.map((item) => item.kind)).toEqual(['fallback', 'text']);
  });

  test('the run color and highlight reach the face that paint uses', () => {
    const colored = layout(
      run(`${FONT}<w:color w:val="c00000"/><w:highlight w:val="yellow"/>`) +
        run(`${FONT}<w:color w:val="auto"/>`, 'y') +
        run(`${FONT}<w:highlight w:val="none"/>`, 'z')
    );
    if (colored.kind !== 'row') throw new Error(`expected a row, got ${colored.kind}`);
    const faces = colored.items.map((item) => (item.kind === 'text' ? item.runStyle : undefined));
    expect(faces.map((face) => face?.color)).toEqual(['C00000', null, null]);
    expect(faces.map((face) => face?.highlight)).toEqual(['yellow', null, null]);
  });

  test('a run without its own color keeps the color of the text around the equation', () => {
    const colored = layoutEquation(project(run(FONT)), measurer, { ...style, color: '0070C0' });
    expect(colored.geometry.kind === 'text' && colored.geometry.runStyle?.color).toBe('0070C0');
  });

  test('formatting keeps compact replacement refused', () => {
    const [text] = texts(project(run(`${FONT}<w:color w:val="FF0000"/>`)).expression);
    expect(text?.format?.color).toBe('FF0000');
    expect(project(fraction(`${FONT}<w:color w:val="FF0000"/>`)).expression).toMatchObject({
      kind: 'fraction',
      controlProperties: true,
    });
  });
});

describe('n-ary properties', () => {
  const limit = run(FONT, 'a');

  const zero = run(FONT, '0');
  const one = run(FONT, '1');
  const values = (expression: EquationExpression | undefined) =>
    expression ? texts(expression).map((text) => text.value) : [];

  test.each([
    ['a bare element', '<m:subHide/>', true],
    ['1', '<m:subHide m:val="1"/>', true],
    ['true', '<m:subHide m:val="true"/>', true],
    ['on', '<m:subHide m:val="on"/>', true],
    ['0', '<m:subHide m:val="0"/>', false],
    ['false', '<m:subHide m:val="false"/>', false],
    ['off', '<m:subHide m:val="off"/>', false],
  ])('m:subHide spelled %s hides the lower limit place: %p', (_name, property, hidden) => {
    const expression = project(integral(property, zero, one)).expression;
    expect(expression.kind).toBe('nary');
    if (expression.kind !== 'nary') return;
    expect(expression.lowerLimitHidden).toBe(hidden ? true : undefined);
    // The projection keeps the source limits.
    expect(values(expression.lowerLimit)).toEqual(['0']);
    expect(values(expression.upperLimit)).toEqual(['1']);
    // Content in the hidden lower limit draws before the upper limit.
    const shown = shownNaryParts(expression);
    expect(values(shown.lower)).toEqual(hidden ? [] : ['0']);
    expect(values(shown.upper)).toEqual(hidden ? ['0', '1'] : ['1']);
    expect(values(shown.body)).toEqual(['x']);
  });

  test('content in a hidden upper limit draws before the body', () => {
    const upper = project(integral('<m:supHide m:val="1"/>', zero, one)).expression;
    expect(upper).toMatchObject({ kind: 'nary', upperLimitHidden: true });
    if (upper.kind !== 'nary') return;
    expect(values(upper.upperLimit)).toEqual(['1']);
    const shown = shownNaryParts(upper);
    expect(shown.upper).toBeUndefined();
    expect(values(shown.lower)).toEqual(['0']);
    expect(values(shown.body)).toEqual(['1', 'x']);
  });

  test('with both places hidden, the content of both limits draws before the body', () => {
    const both = project(integral('<m:subHide/><m:supHide/>', zero, one));
    expect(both.expression).toMatchObject({ lowerLimitHidden: true, upperLimitHidden: true });
    if (both.expression.kind !== 'nary') return;
    const shown = shownNaryParts(both.expression);
    expect(shown.lower).toBeUndefined();
    expect(shown.upper).toBeUndefined();
    expect(values(shown.body)).toEqual(['0', '1', 'x']);
    // The equation text keeps every drawn character, in source order.
    expect(both.fallbackText).toBe('∫01x');
  });

  test('a hidden empty limit takes no space', () => {
    const hidden = layout(integral('<m:subHide/><m:supHide/>'));
    const bare = layout(integral('', '', ''));
    const operatorOnly = layout(
      `<m:nary><m:naryPr><m:chr m:val="∫"/></m:naryPr><m:e>${run(FONT)}</m:e></m:nary>`
    );
    expect(hidden.kind).toBe('nary');
    if (hidden.kind !== 'nary') return;
    expect(hidden.lowerLimit).toBeUndefined();
    expect(hidden.upperLimit).toBeUndefined();
    expect(hidden.box).toEqual(bare.box);
    expect(hidden.box).toEqual(operatorOnly.box);
    expect(hidden.baseline).toBe(operatorOnly.baseline);
    expect(project(integral('<m:subHide/><m:supHide/>')).fallbackText).toBe('∫x');
  });

  test('a hidden limit with content takes the space of the place it moves to', () => {
    const moved = layout(integral('<m:subHide/>', zero, one));
    const written = layout(integral('', '', zero + one));
    expect(moved.box).toEqual(written.box);
    expect(moved.baseline).toBe(written.baseline);
  });

  test('m:grow is accepted, and the operator keeps its size', () => {
    const grown = project(integral('<m:grow/>')).expression;
    expect(grown).toMatchObject({ kind: 'nary', grow: true });
    const off = project(integral('<m:grow m:val="0"/>')).expression;
    expect(off.kind === 'nary' && off.grow).toBeUndefined();
    expect(layout(integral('<m:grow/>')).box).toEqual(layout(integral('')).box);
  });

  test('a limit location beside hidden limits draws as math', () => {
    expect(
      project(integral('<m:limLoc m:val="subSup"/><m:subHide m:val="on"/>', limit, limit))
        .expression
    ).toMatchObject({ kind: 'nary', limitLocation: 'subSup', lowerLimitHidden: true });
  });

  test.each([
    ['an unknown on/off value', '<m:subHide m:val="maybe"/>'],
    ['a child element', '<m:grow><m:chr/></m:grow>'],
    ['a repeated property', '<m:supHide/><m:supHide/>'],
  ])('%s keeps the bounded fallback', (_name, property) => {
    expect(project(integral(property)).expression.kind).toBe('fallback');
  });

  test('compact text cannot spell hidden limits or a growing operator', () => {
    const sum = (properties: string) =>
      `<m:nary><m:naryPr><m:chr m:val="∑"/>${properties}</m:naryPr><m:sub>${limit}</m:sub>` +
      `<m:sup>${limit}</m:sup><m:e>${run(FONT)}</m:e></m:nary>`;
    expect(equationExpressionToLinearMath(project(sum('')).expression)).toBe('∑[a]^[a]{x}');
    for (const properties of ['<m:subHide/>', '<m:supHide/>', '<m:grow/>'])
      expect(equationExpressionToLinearMath(project(sum(properties)).expression)).toBe('');
  });
});

test('the stored OMML stays unchanged after a read and save', () => {
  const body =
    run(`${FONT}<w:color w:val="FF0000"/><w:highlight w:val="yellow"/>`) +
    fraction(`${FONT}<w:color w:val="FF0000"/>`) +
    integral('<m:grow m:val="1"/><m:subHide m:val="1"/><m:supHide/>', run(FONT, 'a'));
  const part = read(body);
  const saved = serializeOoxmlPart(part);
  for (const fragment of [
    '<w:color w:val="FF0000"/>',
    '<w:highlight w:val="yellow"/>',
    '<m:grow m:val="1"/>',
    '<m:subHide m:val="1"/>',
    '<m:supHide/>',
    '<m:t>a</m:t>',
  ])
    expect(saved).toContain(fragment);
  const reopened = read(
    saved.slice(saved.indexOf('>', saved.indexOf('<m:oMath')) + 1, saved.lastIndexOf('</m:oMath>'))
  );
  expect(canonicalOoxmlFingerprint(reopened)).toBe(canonicalOoxmlFingerprint(part));
});

describe('compact replacement keeps run properties that no format field carries', () => {
  const W = WML_NAMESPACE_URI;
  const M = OFFICE_MATH_NAMESPACE_URI;
  test.each([
    ['proofing off', '<w:noProof/>'],
    ['proofing off beside complex-script italic', '<w:iCs/><w:noProof/>'],
    ['a font hint', '<w:rFonts w:hint="eastAsia"/>'],
    ['an East Asian theme font', '<w:rFonts w:eastAsiaTheme="minorEastAsia"/>'],
    ['a complex-script theme font', '<w:rFonts w:cstheme="minorBidi"/>'],
  ])('%s is written back or refuses replacement', (_name, properties) => {
    const body = `<m:f><m:num>${run(properties, 'a')}</m:num><m:den>${run(properties, 'b')}</m:den></m:f>`;
    const parsed = readOoxmlPart(
      `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body><w:p><m:oMath>${body}</m:oMath></w:p></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const find = (node: OoxmlNode): OoxmlNode | undefined =>
      node.kind !== 'textValue' && node.namespaceUri === M && node.localName === 'oMath'
        ? node
        : node.kind === 'textValue'
          ? undefined
          : node.children.map(find).find(Boolean);
    const equation = find(parsed.part.root)!;
    const linear = equationExpressionToLinearMath(projectOmmlEquation(equation)!.expression);
    if (linear === '') return;
    const replaced = applyTreeOp(parsed.part, {
      op: 'setMathEquation',
      equationId: equation.id,
      linear: '{a}/{c}',
    });
    if (!replaced.ok) throw new Error(replaced.reason);
    const saved = serializeOoxmlPart(replaced.part);
    expect(saved.split(properties).length - 1).toBe(2);
  });
});
