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
    expect(faces.filter(([, font]) => isSymbolEncodedFamily(font))).toEqual([]);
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
