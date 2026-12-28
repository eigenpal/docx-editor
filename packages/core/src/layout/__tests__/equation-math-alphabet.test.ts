// Math alphabets (`m:scr`, ECMA-376 Part 1, 22.1.2.94; `ST_Script`, 22.1.3.9) draw their
// letters and digits as Mathematical Alphanumeric Symbols. Only the display text changes:
// the source letters, the saved part, and the model offsets stay as authored.

import { expect, test } from 'bun:test';
import {
  canonicalOoxmlFingerprint,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
  type OoxmlGenericElementNode,
} from '@docx-editor.dev/core/store';
import { equationDisplayText, equationScriptText } from '../equation-display-text.ts';
import {
  layoutEquation,
  type EquationGeometry,
  type EquationTextGeometry,
} from '../equation-layout.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { resolveRunStyle } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const m = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const fixed = createFixedMeasurer(6, 14);
const run = (text: string, properties: string) =>
  `<m:r><m:rPr>${properties}</m:rPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><m:t>${text}</m:t></m:r>`;

function read(xml: string) {
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function texts(node: EquationGeometry): EquationTextGeometry[] {
  if (node.kind === 'text' || node.kind === 'fallback') return [node];
  if (node.kind === 'row') return node.items.flatMap(texts);
  throw new Error('Unexpected test geometry');
}

const LATIN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

test.each([
  ['script', 'p', '𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵𝒶𝒷𝒸𝒹ℯ𝒻ℊ𝒽𝒾𝒿𝓀𝓁𝓂𝓃ℴ𝓅𝓆𝓇𝓈𝓉𝓊𝓋𝓌𝓍𝓎𝓏'],
  ['script', 'b', '𝓐𝓑𝓒𝓓𝓔𝓕𝓖𝓗𝓘𝓙𝓚𝓛𝓜𝓝𝓞𝓟𝓠𝓡𝓢𝓣𝓤𝓥𝓦𝓧𝓨𝓩𝓪𝓫𝓬𝓭𝓮𝓯𝓰𝓱𝓲𝓳𝓴𝓵𝓶𝓷𝓸𝓹𝓺𝓻𝓼𝓽𝓾𝓿𝔀𝔁𝔂𝔃'],
  ['fraktur', 'p', '𝔄𝔅ℭ𝔇𝔈𝔉𝔊ℌℑ𝔍𝔎𝔏𝔐𝔑𝔒𝔓𝔔ℜ𝔖𝔗𝔘𝔙𝔚𝔛𝔜ℨ𝔞𝔟𝔠𝔡𝔢𝔣𝔤𝔥𝔦𝔧𝔨𝔩𝔪𝔫𝔬𝔭𝔮𝔯𝔰𝔱𝔲𝔳𝔴𝔵𝔶𝔷'],
  ['fraktur', 'bi', '𝕬𝕭𝕮𝕯𝕰𝕱𝕲𝕳𝕴𝕵𝕶𝕷𝕸𝕹𝕺𝕻𝕼𝕽𝕾𝕿𝖀𝖁𝖂𝖃𝖄𝖅𝖆𝖇𝖈𝖉𝖊𝖋𝖌𝖍𝖎𝖏𝖐𝖑𝖒𝖓𝖔𝖕𝖖𝖗𝖘𝖙𝖚𝖛𝖜𝖝𝖞𝖟'],
  ['double-struck', 'i', '𝔸𝔹ℂ𝔻𝔼𝔽𝔾ℍ𝕀𝕁𝕂𝕃𝕄ℕ𝕆ℙℚℝ𝕊𝕋𝕌𝕍𝕎𝕏𝕐ℤ𝕒𝕓𝕔𝕕𝕖𝕗𝕘𝕙𝕚𝕛𝕜𝕝𝕞𝕟𝕠𝕡𝕢𝕣𝕤𝕥𝕦𝕧𝕨𝕩𝕪𝕫'],
  ['sans-serif', 'p', '𝖠𝖡𝖢𝖣𝖤𝖥𝖦𝖧𝖨𝖩𝖪𝖫𝖬𝖭𝖮𝖯𝖰𝖱𝖲𝖳𝖴𝖵𝖶𝖷𝖸𝖹𝖺𝖻𝖼𝖽𝖾𝖿𝗀𝗁𝗂𝗃𝗄𝗅𝗆𝗇𝗈𝗉𝗊𝗋𝗌𝗍𝗎𝗏𝗐𝗑𝗒𝗓'],
  ['sans-serif', 'b', '𝗔𝗕𝗖𝗗𝗘𝗙𝗚𝗛𝗜𝗝𝗞𝗟𝗠𝗡𝗢𝗣𝗤𝗥𝗦𝗧𝗨𝗩𝗪𝗫𝗬𝗭𝗮𝗯𝗰𝗱𝗲𝗳𝗴𝗵𝗶𝗷𝗸𝗹𝗺𝗻𝗼𝗽𝗾𝗿𝘀𝘁𝘂𝘃𝘄𝘅𝘆𝘇'],
  ['sans-serif', 'i', '𝘈𝘉𝘊𝘋𝘌𝘍𝘎𝘏𝘐𝘑𝘒𝘓𝘔𝘕𝘖𝘗𝘘𝘙𝘚𝘛𝘜𝘝𝘞𝘟𝘠𝘡𝘢𝘣𝘤𝘥𝘦𝘧𝘨𝘩𝘪𝘫𝘬𝘭𝘮𝘯𝘰𝘱𝘲𝘳𝘴𝘵𝘶𝘷𝘸𝘹𝘺𝘻'],
  ['sans-serif', 'bi', '𝘼𝘽𝘾𝘿𝙀𝙁𝙂𝙃𝙄𝙅𝙆𝙇𝙈𝙉𝙊𝙋𝙌𝙍𝙎𝙏𝙐𝙑𝙒𝙓𝙔𝙕𝙖𝙗𝙘𝙙𝙚𝙛𝙜𝙝𝙞𝙟𝙠𝙡𝙢𝙣𝙤𝙥𝙦𝙧𝙨𝙩𝙪𝙫𝙬𝙭𝙮𝙯'],
  ['monospace', 'b', '𝙰𝙱𝙲𝙳𝙴𝙵𝙶𝙷𝙸𝙹𝙺𝙻𝙼𝙽𝙾𝙿𝚀𝚁𝚂𝚃𝚄𝚅𝚆𝚇𝚈𝚉𝚊𝚋𝚌𝚍𝚎𝚏𝚐𝚑𝚒𝚓𝚔𝚕𝚖𝚗𝚘𝚙𝚚𝚛𝚜𝚝𝚞𝚟𝚠𝚡𝚢𝚣'],
] as const)(
  'maps the %s alphabet in style %s, with the letterlike forms',
  (script, style, expected) => {
    expect(equationScriptText(LATIN, script, style)).toBe(expected);
  }
);

test.each([
  ['double-struck', 'p', '𝟘𝟙𝟚𝟛𝟜𝟝𝟞𝟟𝟠𝟡'],
  ['sans-serif', 'i', '𝟢𝟣𝟤𝟥𝟦𝟧𝟨𝟩𝟪𝟫'],
  ['sans-serif', 'b', '𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵'],
  ['monospace', 'p', '𝟶𝟷𝟸𝟹𝟺𝟻𝟼𝟽𝟾𝟿'],
  // Script and fraktur have no digits, so their digits keep the plain glyph.
  ['script', 'p', '0123456789'],
  ['fraktur', 'b', '0123456789'],
] as const)('maps the %s digits in style %s', (script, style, expected) => {
  expect(equationScriptText('0123456789', script, style)).toBe(expected);
});

test('keeps characters that an alphabet has no form for', () => {
  expect(equationScriptText('é(+)α=-', 'double-struck', 'p')).toBe('é(+)α=−');
  expect(equationScriptText('αΩ', 'sans-serif', 'b')).toBe('\u{1d770}\u{1d76e}');
  expect(equationScriptText('αΩ', 'sans-serif', 'bi')).toBe('\u{1d7aa}\u{1d7a8}');
  expect(equationScriptText('αΩ', 'sans-serif', 'p')).toBe('αΩ');
});

test('a roman alphabet keeps the math style mapping', () => {
  const text = (format: Extract<EquationExpression, { kind: 'text' }>['format']) =>
    equationDisplayText({ kind: 'text', value: 'Rh', format }, 'Cambria Math').text;
  expect(text({ script: 'roman' })).toBe(text(undefined));
  expect(text({ script: 'roman', mathStyle: 'b' })).toBe('𝐑𝐡');
  expect(text({ script: 'roman', mathStyle: 'p' })).toBe('Rh');
});

test('draws the alphabet in the math face and keeps the source letters', () => {
  const part = read(
    `<m:oMath xmlns:w="${w}" xmlns:m="${m}">` +
      run('R', '<m:scr m:val="double-struck"/><m:sty m:val="p"/>') +
      run('L', '<m:scr m:val="script"/><m:sty m:val="p"/>') +
      run('g1', '<m:scr m:val="fraktur"/>') +
      run('x2', '<m:scr m:val="monospace"/>') +
      '</m:oMath>'
  );
  const before = canonicalOoxmlFingerprint(part);
  const projection = projectOmmlEquation(part.root as OoxmlGenericElementNode);
  const measured: string[] = [];
  const geometry = layoutEquation(
    projection,
    { ...fixed, measure: (text, style) => (measured.push(text), fixed.measure(text, style)) },
    resolveRunStyle([])
  ).geometry;
  expect(texts(geometry).map((node) => [node.text, node.runStyle?.fontFamily])).toEqual([
    ['ℝ', 'Cambria Math'],
    ['ℒ', 'Cambria Math'],
    ['𝔤1', 'Cambria Math'],
    ['𝚡𝟸', 'Cambria Math'],
  ]);
  expect(texts(geometry).map((node) => [node.runStyle?.bold, node.runStyle?.italic])).toEqual(
    Array(4).fill([false, false])
  );
  expect(measured).toEqual(expect.arrayContaining(['ℝ', 'ℒ', '𝔤1', '𝚡𝟸']));
  expect(projection.fallbackText).toBe('RLg1x2');
  const saved = serializeOoxmlPart(part);
  expect(saved).toContain('<m:t>R</m:t>');
  expect(saved).not.toContain('ℝ');
  expect(canonicalOoxmlFingerprint(part)).toBe(before);
});

test('an equation with surrogate-pair display text stays one model unit in its paragraph', () => {
  const part = read(
    `<w:document xmlns:w="${w}" xmlns:m="${m}"><w:body><w:p>` +
      `<w:r><w:t>ab</w:t></w:r><m:oMath>` +
      run('gh', '<m:scr m:val="fraktur"/><m:sty m:val="p"/>') +
      `</m:oMath><w:r><w:t>cd</w:t></w:r></w:p></w:body></w:document>`
  );
  const spans = linesOf(layoutSemanticDocument(part, 1, { measurer: fixed })).flatMap(
    (line) => line.spans
  );
  const equation = spans.find((span) => span.equation);
  if (!equation?.equation) throw new Error('Missing equation span');
  expect(texts(equation.equation.geometry).map((node) => node.text)).toEqual(['𝔤𝔥']);
  expect([equation.range.start, equation.range.end]).toEqual([2, 3]);
  const after = spans.find((span) => !span.equation && span.range.start >= 3);
  expect(after?.range).toMatchObject({ start: 3, end: 5 });
});
