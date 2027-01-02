import { expect, test } from 'bun:test';
import {
  canonicalOoxmlFingerprint,
  equationExpressionReplacementOmml,
  equationExpressionToLinearMath,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlNode,
} from '../index.ts';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const m = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const font = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';
const run = (text: string, properties = '') =>
  `<m:r>${properties}<m:t xml:space="preserve">${text}</m:t></m:r>`;

function source(body: string) {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${w}" xmlns:m="${m}"><w:body><w:p><m:oMath>${body}</m:oMath></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  const find = (node: OoxmlNode): OoxmlNode | undefined =>
    node.kind !== 'textValue' && node.namespaceUri === m && node.localName === 'oMath'
      ? node
      : node.kind === 'textValue'
        ? undefined
        : node.children.map(find).find(Boolean);
  const equation = find(parsed.part.root);
  if (!equation) throw new Error('missing equation');
  return { equation, part: parsed.part };
}

function project(body: string) {
  const { equation, part } = source(body);
  const before = canonicalOoxmlFingerprint(part);
  const beforeSerialized = serializeOoxmlPart(part);
  const projection = projectOmmlEquation(equation);
  expect(canonicalOoxmlFingerprint(part)).toBe(before);
  expect(serializeOoxmlPart(part)).toEqual(beforeSerialized);
  if (!projection) throw new Error('missing projection');
  return projection;
}

test('keeps both script roles with legal run fonts and normal/literal math properties', () => {
  const projection = project(
    `<m:sSubSup><m:e>${run('Q', font)}</m:e><m:sub>${run('4', font)}</m:sub><m:sup>${run('al', '<m:rPr><m:lit/><m:nor/></m:rPr>' + font)}</m:sup></m:sSubSup>`
  );
  expect(projection.expression).toEqual({
    kind: 'script',
    base: { kind: 'text', value: 'Q', format: { fontFamily: 'Cambria Math' } },
    subscript: { kind: 'text', value: '4', format: { fontFamily: 'Cambria Math' } },
    superscript: {
      kind: 'text',
      value: 'al',
      format: { fontFamily: 'Cambria Math', literal: true, normalText: true },
    },
  });
  expect(projection.fallbackText).toBe('Q4al');
  // Compact linear syntax cannot represent these run properties. Declining it preserves source.
  expect(equationExpressionToLinearMath(projection.expression)).toBe('');
});

test.each(['top', 'bot'])(
  'keeps a %s bar structurally and preserves its authored OMML',
  (position) => {
    const projection = project(
      `<m:bar><m:barPr><m:pos m:val="${position}"/></m:barPr><m:e>${run('N', font)}</m:e></m:bar>`
    );
    expect(projection.expression.kind).toBe('bar');
    if (projection.expression.kind !== 'bar') throw new Error('missing bar');
    expect(projection.expression.position).toBe(position === 'top' ? 'top' : 'bottom');
    expect(equationExpressionToLinearMath(projection.expression)).toBe('');
  }
);

test.each(['', '<m:barPr/>'])('places a bar without a position below its body: %s', (pr) => {
  const projection = project(`<m:bar>${pr}<m:e>${run('N', font)}</m:e></m:bar>`);
  // The only run carries default run properties, so it projects without format.
  expect(projection.expression).toEqual({
    kind: 'bar',
    body: { kind: 'text', value: 'N' },
    position: 'bottom',
  });
});

test.each([
  `<m:bar><m:barPr><m:pos m:val="top"/><m:constructor/></m:barPr><m:e>${run('N')}</m:e></m:bar>`,
  `<m:bar><m:toString>${run('H')}</m:toString><m:e>${run('N')}</m:e></m:bar>`,
  `<m:f><m:__proto__>${run('H')}</m:__proto__><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`,
  `<m:sSup><m:valueOf/><m:e>${run('x')}</m:e><m:sup>${run('2')}</m:sup></m:sSup>`,
])('keeps structures with unknown child names in the bounded fallback %s', (body) => {
  expect(project(body).expression.kind).toBe('fallback');
});

test.each([
  '<w:rPr><w:rFonts w:ascii="Font A" w:hint="latin"/></w:rPr>',
  '<m:rPr><m:unknown/></m:rPr>',
  '<w:rPr><w:constructor/></w:rPr>',
  '<m:rPr><m:__proto__/></m:rPr>',
])('keeps unsupported source typography in the bounded fallback', (properties) => {
  const projection = project(
    `<m:sSup><m:e>${run('Q', properties)}</m:e><m:sup>${run('2')}</m:sup></m:sSup>`
  );
  expect(projection.expression).toEqual({ kind: 'fallback', text: 'Q2' });
});

test('keeps conflicting sizes on complex-script text in the bounded fallback', () => {
  // `w:szCs` sizes the Hebrew letter, and the lane draws one size per run.
  const projection = project(
    `<m:sSup><m:e>${run('Qש', '<w:rPr><w:sz w:val="28"/><w:szCs w:val="24"/></w:rPr>')}</m:e>` +
      `<m:sup>${run('2')}</m:sup></m:sSup>`
  );
  expect(projection.expression).toEqual({ kind: 'fallback', text: 'Qש2' });
});

const marker =
  '<w:contentPart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="ratio"/>';
const notice = { kind: 'fallback', text: '[XML]' };

test('keeps content parts in order without changing the math style of adjacent text', () => {
  const projection = project(
    `<m:r><m:rPr><m:sty m:val="bi"/></m:rPr>${marker}<m:t>x</m:t>${marker}${marker}<m:t>y</m:t>${marker}</m:r>`
  );
  expect(projection.fallbackText).toBe('[XML]x[XML][XML]y[XML]');
  expect(projection.expression).toEqual({
    kind: 'row',
    items: [
      notice,
      { kind: 'text', value: 'x', format: { mathStyle: 'bi' } },
      notice,
      notice,
      { kind: 'text', value: 'y', format: { mathStyle: 'bi' } },
      notice,
    ],
  });
  expect(equationExpressionToLinearMath(projection.expression)).toBe('');
});

test('keeps a fraction when a run contains only an XML notice', () => {
  const projection = project(
    `<m:f><m:num><m:r>${marker}</m:r></m:num><m:den>${run('z')}</m:den></m:f>`
  );
  expect(projection.expression).toMatchObject({
    kind: 'fraction',
    numerator: notice,
    denominator: { kind: 'text', value: 'z' },
  });
});

test('leaves other unsupported run children and properties outside the math model', () => {
  for (const extra of [
    '<other:contentPart xmlns:other="urn:other"/>',
    '<w:br/>',
    '<m:rPr><m:brk/></m:rPr>',
  ]) {
    const { expression } = project(`<m:r>${extra}<m:t>a</m:t>${marker}<m:t>b</m:t></m:r>`);
    expect(expression).toEqual({ kind: 'fallback', text: 'a[XML]b' });
  }
});

test('never copies an embedded part as formatting onto replacement text', () => {
  const { equation } = source(
    `<m:r><m:rPr><m:sty m:val="bi"/></m:rPr><m:t>x</m:t>${marker}<m:t>y</m:t></m:r>`
  );
  let id = 0;
  expect(
    equationExpressionReplacementOmml(
      { kind: 'text', value: 'z', format: { mathStyle: 'bi' } },
      () => `new-${++id}`,
      equation
    )
  ).toEqual({ ok: false, reason: 'run-format' });
});

test('counts XML notices against the equation text limit', () => {
  const projection = project(`<m:r><m:t>${'a'.repeat(510)}</m:t>${marker}<m:t>b</m:t></m:r>`);
  expect(projection.truncated).toBe(true);
  expect(projection.expression).toEqual({ kind: 'fallback', text: 'a'.repeat(510) + '[X…' });
});
