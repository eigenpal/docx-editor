// Copying text that holds `w:sym` symbols (CT_Sym, ECMA-376 Part 1 §17.3.3.30).
//
// A check box ticked in the editor is one, and so is a character from a symbol font. Other
// applications read the HTML flavour first, so it must show the same characters as the plain text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { isSymbolEncodedFamily, SYMBOL_ENCODED_FAMILIES } from '../../layout/symbol-encoding.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

let mounted: { editor: DocxEditorInstance; container: HTMLElement } | null = null;
afterEach(() => {
  mounted?.editor.destroy();
  mounted?.container.remove();
  mounted = null;
});

function open(body: string): { editor: DocxEditorInstance; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const document_ = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${body}</w:body></w:document>`
    ),
  });
  mounted = { editor: createDocxEditor({ container, document: document_ }), container };
  return mounted;
}

/** Both flavours of a whole-document copy, the HTML as the text another application shows. */
function copyAll(editor: DocxEditorInstance): { text: string; shown: string } {
  editor.surface!.selectAll();
  const { text, html } = editor.surface!.copyFlavours();
  const pasted = document.createElement('div');
  pasted.innerHTML = html ?? '';
  return { text, shown: pasted.textContent ?? '' };
}

/** The copied HTML as [text, font-family] pairs, one for each text node. */
function copiedFaces(editor: DocxEditorInstance): [string, string][] {
  editor.surface!.selectAll();
  const pasted = document.createElement('div');
  pasted.innerHTML = editor.surface!.copyFlavours().html ?? '';
  const faces: [string, string][] = [];
  const walk = (node: Node, face: string): void => {
    if (node.nodeType === Node.TEXT_NODE) faces.push([node.textContent ?? '', face]);
    const own = node instanceof HTMLElement ? node.style.fontFamily.replaceAll('"', '') : '';
    for (const child of node.childNodes) walk(child, own || face);
  };
  walk(pasted, '');
  return faces;
}

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const face = (font: string) => `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr>`;
/** `w:fldChar` (CT_FldChar, §17.16.18) and `w:instrText` (§17.16.23) runs of a complex field. */
const marker = (type: string, rPr = '', attributes = '') =>
  `<w:r>${rPr}<w:fldChar w:fldCharType="${type}"${attributes}/></w:r>`;
const instruction = (code: string) =>
  `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`;
const field = (code: string, result?: string, rPr = '') =>
  marker('begin', rPr) +
  instruction(code) +
  (result === undefined ? '' : marker('separate', rPr) + result) +
  marker('end', rPr);
const run = (value: string, rPr: string) => `<w:r><w:rPr>${rPr}</w:rPr><w:t>${value}</w:t></w:r>`;
const symbol = (font: string, char: string, rPr = '') =>
  `<w:r>${rPr}<w:sym w:font="${font}" w:char="${char}"/></w:r>`;

test('a check box ticked in the editor stays in the copied HTML', () => {
  const { editor, container } = open(
    '<w:p><w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="0"/>' +
      '<w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
      '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr>' +
      `<w:sdtContent>${text('☐')}</w:sdtContent></w:sdt>${text(' I accept')}</w:p>`
  );
  expect(copyAll(editor)).toEqual({ text: '☐ I accept', shown: '☐ I accept' });

  editor.surface!.contentControls.setShowAll(true);
  container.querySelector<HTMLElement>('[data-docx-cc-widget="checkbox"]')!.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
    })
  );

  expect(copyAll(editor)).toEqual({ text: '☒ I accept', shown: '☒ I accept' });
});

test('symbol font characters copy to HTML as the characters they show', () => {
  const { editor } = open(
    `<w:p>${symbol('Wingdings', 'F0FC')}${text(' at 5 ')}${symbol('Symbol', 'F0B0')}${text('C ')}` +
      `${symbol('Symbol', 'B1')}${text(' 1, x ')}${symbol('Symbol', 'F03C')}${text(' y')}</w:p>`
  );
  const shown = '✓ at 5 °C ± 1, x < y';
  expect(copyAll(editor)).toEqual({ text: shown, shown });
  expect(editor.surface!.copyFlavours().html).toContain('&lt;');
});

test('a hidden symbol stays out of the copied HTML', () => {
  const { editor } = open(
    `<w:p>${text('a')}${symbol('Wingdings', 'F0FC', '<w:rPr><w:vanish/></w:rPr>')}${text('b')}</w:p>`
  );
  expect(copyAll(editor)).toEqual({ text: 'ab', shown: 'ab' });
});

// A symbol font reads the bare character as one of its own bytes: Symbol draws U+00D7 (×) as a dot.
test.each([...SYMBOL_ENCODED_FAMILIES])(
  'no Unicode symbol copies in a symbol font when its run uses %s',
  (family) => {
    const bytes = Array.from({ length: 0xe0 }, (_, index) => (0xf020 + index).toString(16));
    const { editor } = open(
      `<w:p>${bytes.map((char) => symbol(family, char, face(family))).join('')}</w:p>`
    );
    const faces = copiedFaces(editor);
    expect(faces.length).toBeGreaterThan(0);
    const inSymbolFont = faces.filter(([, font]) => isSymbolEncodedFamily(font));
    expect(inSymbolFont.filter(([shown]) => !/^\p{Co}+$/u.test(shown))).toEqual([]);
  }
);

test('only the symbol leaves the symbol font of its run', () => {
  const { editor } = open(
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/><w:b/></w:rPr>' +
      '<w:t>\uf061</w:t><w:sym w:font="Symbol" w:char="F0B4"/><w:t>\uf062</w:t></w:r></w:p>'
  );
  expect(copiedFaces(editor)).toEqual([
    ['\uf061', 'Symbol'],
    ['×', ''],
    ['\uf062', 'Symbol'],
  ]);
  expect(editor.surface!.copyFlavours().html).toMatch(/<span[^>]*font-weight:bold[^>]*>×</);
});

test('a symbol keeps a run font that is not a symbol font', () => {
  const { editor } = open(`<w:p>${symbol('Symbol', 'F0B4', face('Arial'))}</w:p>`);
  expect(copiedFaces(editor)).toEqual([['×', 'Arial']]);
});

test('a symbol with no Unicode character copies to HTML in its own font', () => {
  const { editor } = open(
    `<w:p>${symbol('Wingdings', 'F04A', face('Arial'))}${symbol('Wingdings', 'F0E0')}</w:p>`
  );
  expect(copiedFaces(editor)).toEqual([
    ['\uf04a', 'Wingdings'],
    ['\uf0e0', 'Wingdings'],
  ]);
  expect(copyAll(editor).text).toBe('\uf04a\uf0e0');
});

test('a symbol font name cannot add CSS or markup to the copied HTML', () => {
  const { editor } = open(
    `<w:p>${symbol('x&quot;;color:red;y:&quot;&lt;img src=z&gt;', 'F0E0')}</w:p>`
  );
  editor.surface!.selectAll();
  expect(editor.surface!.copyFlavours().html).not.toContain('<img');
  const pasted = document.createElement('div');
  pasted.innerHTML = editor.surface!.copyFlavours().html ?? '';
  expect(pasted.querySelector('img')).toBeNull();
  for (const element of pasted.querySelectorAll<HTMLElement>('[style]'))
    expect(element.style.color).toBe('');
});

test('spaces around a font name do not keep a Unicode symbol in the symbol font', () => {
  const { editor } = open(
    `<w:p>${symbol('Symbol', 'F0B4', face(' Symbol '))}${symbol('Symbol', 'F0B1', face('Symbol ;'))}</w:p>`
  );
  expect(copiedFaces(editor)).toEqual([
    ['×', ''],
    ['±', ''],
  ]);
});

test('a symbol in an ordinary font copies in that font', () => {
  const { editor } = open(`<w:p>${symbol('Georgia', '00E9', face('Arial'))}</w:p>`);
  expect(copiedFaces(editor)).toEqual([['é', 'Georgia']]);
});

// `w:caps` (§17.3.2.5) and `w:smallCaps` (§17.3.2.33) change letters only.
test.each([
  ['caps', 'text-transform:uppercase'],
  ['smallCaps', 'font-variant:small-caps'],
])('w:%s does not change a character of a symbol font in copied HTML', (name, rule) => {
  const rPr = (font: string) =>
    `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:${name}/></w:rPr>`;
  const htmlOf = (body: string): string => {
    const { editor, container } = open(`<w:p>${body}</w:p>`);
    editor.surface!.selectAll();
    const html = editor.surface!.copyFlavours().html ?? '';
    editor.destroy();
    container.remove();
    mounted = null;
    return html;
  };
  expect(htmlOf(symbol('Symbol', 'F06D', rPr('Arial')))).not.toContain(rule);
  expect(htmlOf(symbol('Wingdings', 'F04A', rPr('Arial')))).not.toContain(rule);
  expect(htmlOf(field('SYMBOL 109 \\f "Symbol"', undefined, rPr('Arial')))).not.toContain(rule);
  expect(htmlOf(symbol('Georgia', '00E9', rPr('Arial')))).toContain(rule);
  expect(htmlOf(run('m', `<w:${name}/>`))).toContain(rule);
});

test('a symbol copies from a field result, a tracked change, and a superscript run', () => {
  const degree = symbol('Symbol', 'F0B0');
  const { editor } = open(
    `<w:p>${field('QUOTE x', text('5 ') + degree)}` +
      `<w:ins w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z">${symbol('Symbol', 'F0B1')}</w:ins>` +
      `<w:del w:id="2" w:author="A" w:date="2026-01-01T00:00:00Z">${symbol('Symbol', 'F03C')}</w:del>` +
      `${symbol('Symbol', 'F0B4', '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>')}</w:p>`
  );
  expect(copyAll(editor).shown).toBe('5 °±×');
  expect(editor.surface!.copyFlavours().html).toContain('<sup>×</sup>');
});

// §17.16.5.61: a SYMBOL field stores no value, so its character comes from the instruction.
test.each([
  ['a complex field with no result', field('SYMBOL 176 \\f "Symbol"')],
  ['a complex field with no separator or font', field('SYMBOL 176')],
  ['a complex field with a stale result', field('SYMBOL 176 \\f "Symbol"', text('old'))],
  [
    'a split instruction',
    marker('begin') + instruction('SYMBOL') + instruction('176 \\u') + marker('end'),
  ],
  ['a simple field', '<w:fldSimple w:instr="SYMBOL 176 \\f Symbol"/>'],
  [
    'a simple field with a stale result',
    `<w:fldSimple w:instr="SYMBOL 176 \\f Symbol">${text('old')}</w:fldSimple>`,
  ],
])('%s copies to HTML as its symbol', (_name, body) => {
  const { editor } = open(`<w:p>${text('5 ')}${body}${text('C')}</w:p>`);
  expect(copyAll(editor)).toEqual({ text: '5 °C', shown: '5 °C' });
});

test('a SYMBOL field takes the font and size of its switches', () => {
  const rPr = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:sz w:val="20"/></w:rPr>';
  const { editor } = open(`<w:p>${field('SYMBOL 74 \\f Wingdings \\s 14', undefined, rPr)}</w:p>`);
  expect(copiedFaces(editor)).toEqual([['\uf04a', 'Wingdings']]);
  const html = editor.surface!.copyFlavours().html ?? '';
  expect(html).toMatch(/font-size:14pt;font-weight:bold[^>]*>\uf04a</);
  expect(html).not.toContain('font-size:10pt');
});

test('a SYMBOL field takes the formatting of the first run in its result', () => {
  const { editor } = open(
    `<w:p>${field('SYMBOL 176 \\f Symbol', run('a', '<w:b/>') + run('b', '<w:i/>'))}` +
      `<w:fldSimple w:instr="SYMBOL 177 \\f Symbol">${run('a', '<w:i/>')}</w:fldSimple></w:p>`
  );
  editor.surface!.selectAll();
  const html = editor.surface!.copyFlavours().html ?? '';
  expect(html).toMatch(/font-weight:bold">°</);
  expect(html).toMatch(/font-style:italic">±</);
});

test('a locked, hidden, or deleted SYMBOL field shows no symbol in copied HTML', () => {
  const locked = ' w:fldLock="1"';
  const code = 'SYMBOL 176 \\f Symbol';
  const { editor } = open(
    `<w:p>${text('a')}` +
      marker('begin', '', locked) +
      instruction(code) +
      marker('separate') +
      text('kept') +
      marker('end') +
      marker('begin', '', locked) +
      instruction(code) +
      marker('end') +
      `<w:fldSimple w:instr="${code}"${locked}>${text('too')}</w:fldSimple>` +
      field(code, undefined, '<w:rPr><w:vanish/></w:rPr>') +
      `<w:del w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z">${field(code).replaceAll('w:instrText', 'w:delInstrText')}</w:del>` +
      `${text('b')}</w:p>`
  );
  expect(copyAll(editor).shown).toBe('akepttoob');
});

test('a SYMBOL field shows inside the result of another field, not inside its instruction', () => {
  const degree = field('SYMBOL 176 \\f Symbol');
  const { editor } = open(
    `<w:p>${field('QUOTE x', text('5 ') + degree + text('C'))}` +
      `${marker('begin')}${instruction('QUOTE')}${degree}${marker('separate')}${text(' ok')}${marker('end')}` +
      `${text(' end')}</w:p>`
  );
  expect(copyAll(editor).shown).toBe('5 °C ok end');
});

test('formatting copied from a symbol keeps the letter case of its run', () => {
  // The symbol shows no case change, but its run still states w:caps.
  const { editor } = open(
    `<w:p>${symbol('Symbol', 'F06D', '<w:rPr><w:caps/></w:rPr>')}</w:p><w:p>${text('plain')}</w:p>`
  );
  const [first, second] = editor.surface!.session.paragraphIds();
  const select = (paragraphId: string, end: number) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: end },
    });
  select(first!, 1);
  expect(editor.exec({ type: 'copyFormatting' })).toMatchObject({ ok: true });
  select(second!, 5);
  expect(editor.exec({ type: 'pasteFormatting' })).toMatchObject({ ok: true });
  expect(editor.surface!.copyFlavours().html).toMatch(/text-transform:uppercase[^>]*>plain</);
});

test('a locked simple field keeps the saved result of a SYMBOL field inside it', () => {
  const code = 'SYMBOL 176 \\f Symbol';
  const { editor } = open(
    '<w:p><w:fldSimple w:instr="QUOTE x" w:fldLock="1">' +
      `<w:fldSimple w:instr="${code}">${text('a')}</w:fldSimple>${field(code, text('b'))}` +
      `</w:fldSimple>${field(code, text('c'))}</w:p>`
  );
  expect(copyAll(editor)).toEqual({ text: 'ab°', shown: 'ab°' });
});

test('a SYMBOL field takes its formatting from result runs that show text', () => {
  const code = 'SYMBOL 176 \\f Symbol';
  const hint = '<w:r><w:rPr><w:i/></w:rPr><w:lastRenderedPageBreak/></w:r>';
  const bold = run('old', '<w:b/>');
  const { editor } = open(
    [
      field(code, hint + bold),
      field(code, field('QUOTE x', bold)),
      `<w:fldSimple w:instr="${code}">${hint}${bold}</w:fldSimple>`,
    ]
      .map((content) => `<w:p>${content}</w:p>`)
      .join('')
  );
  editor.surface!.selectAll();
  const html = editor.surface!.copyFlavours().html ?? '';
  expect(html.match(/font-weight:bold">°</g)).toHaveLength(3);
  expect(html).not.toContain('font-style:italic');
});
