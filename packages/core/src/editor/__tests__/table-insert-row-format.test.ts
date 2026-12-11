// A new table row or column takes the face of the cells it comes from.
//
// Each new cell copies its source cell's first-paragraph properties (`w:tr`, ECMA-376 Part 1
// §17.4.78; `w:tc`, §17.4.65). Its paragraph mark (§17.3.1.29) takes the run properties
// (`w:rPr`, §17.3.2.28) of the source cell's first character, so text typed into the new row
// matches the row above it. Generated tables format the runs directly and leave the mark empty,
// so copying the mark alone gave new rows the style default. A source cell with no text keeps
// its own mark, and a first character in a link gives no face.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { moveByTabInTable } from '../surface-table-tab.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const STYLES =
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>' +
  '<w:rPr><w:sz w:val="22"/></w:rPr></w:style></w:styles>';

const GARAMOND_10 =
  '<w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr>';
const BOLD = '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>';
const ITALIC = '<w:rPr><w:i/><w:sz w:val="28"/></w:rPr>';

const run = (rPr: string, text: string) =>
  `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (...content: string[]) => `<w:p>${content.join('')}</w:p>`;
const tc = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (rows: readonly (readonly string[])[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  rows.map((row) => `<w:tr>${row.map(tc).join('')}</w:tr>`).join('') +
  '</w:tbl><w:p/>';

/** One cell for each rule: the run formatting each new cell must copy. */
const PROBE = table([
  [
    p(run(BOLD, 'Ab'), run(ITALIC, 'Cd')),
    `<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:sz w:val="40"/></w:rPr></w:pPr>${run(GARAMOND_10, 'B1')}</w:p>`,
  ],
  [
    p(run(BOLD, 'P1')) + p(run(ITALIC, 'P2')),
    '<w:p><w:pPr><w:rPr><w:sz w:val="36"/></w:rPr></w:pPr></w:p>',
  ],
]);

function docx(body: string, header?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rIdHdr" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rIdLink" Type="${R}/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>`
    ),
    'word/styles.xml': strToU8(STYLES),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header ?? p(run('', 'header'))}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr></w:body></w:document>'
    ),
  });
}

const editors: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of editors.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function mount(body: string, header?: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body, header), author: 'Author' });
  editors.push({ editor, container });
  return editor;
}

function caret(editor: DocxEditorInstance, paragraph: number, offset = 0, ids?: readonly string[]) {
  const paragraphId = (ids ?? editor.surface!.session.paragraphIds())[paragraph]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

const bodyXml = (editor: DocxEditorInstance) => serializeOoxmlPart(editor.surface!.session.part());
/** The `w:tr` elements of the first table, in order. */
const rowsOf = (xml: string) => xml.match(/<w:tr\b.*?<\/w:tr>/g) ?? [];
/** The `w:p` elements of a row, without identity attributes. */
const paragraphsOf = (row: string) =>
  (row.match(/<w:p\b.*?<\/w:p>|<w:p\b[^>]*\/>/g) ?? []).map((xml) =>
    xml.replace(/<w:p [^>]*?(\/?)>/, '<w:p$1>')
  );

describe('a new row takes the face of the source cell’s first character', () => {
  test('below the first row: first run over mark, paragraph properties kept, mark only', () => {
    const editor = mount(PROBE);
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    // A cell nobody typed in holds only its paragraph mark: no empty run.
    const [a, b] = paragraphsOf(rowsOf(bodyXml(editor))[1]!);
    expect(a).toBe('<w:p><w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:pPr></w:p>');
    expect(b).toBe(
      '<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr></w:pPr></w:p>'
    );
  });

  test('typed text in the new row takes the face', () => {
    const editor = mount(PROBE);
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    const ids = editor.surface!.session.paragraphIds();
    caret(editor, 2, 0, ids);
    editor.surface!.type('New');
    expect(rowsOf(bodyXml(editor))[1]).toContain(
      '<w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>New</w:t></w:r>'
    );
    expect(editor.getSelectionFormatting()?.fontSizeHalfPoints).toBe(32);
  });

  test('above the second row: the first paragraph of a two-paragraph cell, and an empty cell’s own mark', () => {
    const editor = mount(PROBE);
    caret(editor, 3, 1);
    expect(editor.exec({ type: 'insertRow', where: 'above' }).ok).toBe(true);
    const [a, b] = paragraphsOf(rowsOf(bodyXml(editor))[1]!);
    expect(a).toContain('<w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:pPr>');
    expect(b).toContain('<w:pPr><w:rPr><w:sz w:val="36"/></w:rPr></w:pPr>');
  });

  test('a first character in a link gives no face, and a bold label does', () => {
    const link = `<w:p><w:hyperlink r:id="rIdLink">${run('<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>', 'link')}</w:hyperlink>${run('<w:rPr><w:b/></w:rPr>', ' Name')}</w:p>`;
    const editor = mount(
      table([[p(run('<w:rPr><w:b/><w:sz w:val="19"/></w:rPr>', 'Name: '), run('', 'value')), link]])
    );
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    const [a, b] = paragraphsOf(rowsOf(bodyXml(editor))[1]!);
    expect(a).toContain('<w:pPr><w:rPr><w:b/><w:sz w:val="19"/></w:rPr></w:pPr>');
    expect(b).toBe('<w:p/>');
  });

  test('Tab in the last cell adds a row with the face', () => {
    const editor = mount(table([[p(run(GARAMOND_10, 'A1')), p(run(GARAMOND_10, 'B1'))]]));
    caret(editor, 1, 2);
    expect(moveByTabInTable(editor.surface!, 'next')).toBe(true);
    editor.surface!.type('New');
    const [a, b] = paragraphsOf(rowsOf(bodyXml(editor))[1]!);
    expect(a).toBe(
      '<w:p><w:pPr><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr></w:pPr>' +
        '<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr><w:t>New</w:t></w:r></w:p>'
    );
    // The cell nobody typed in keeps only its mark.
    expect(b).toBe(
      '<w:p><w:pPr><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr></w:pPr></w:p>'
    );
  });

  test('a face turned off at the caret wins over the mark in a new cell', () => {
    const editor = mount(PROBE);
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    caret(editor, 2, 0);
    expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    editor.surface!.type('Plain');
    const typed = paragraphsOf(rowsOf(bodyXml(editor))[1]!)[0]!;
    expect(typed).toContain('<w:t>Plain</w:t>');
    expect(typed.slice(typed.indexOf('<w:r>'))).not.toContain('<w:b/>');
    expect(typed).toContain('<w:sz w:val="32"/></w:rPr><w:t>Plain');
  });

  test('a new column takes the face of the cell beside it', () => {
    const editor = mount(table([[p(run(GARAMOND_10, 'A1')), p(run(BOLD, 'B1'))]]));
    caret(editor, 1, 1);
    expect(editor.exec({ type: 'insertColumn', where: 'right' }).ok).toBe(true);
    const cells = paragraphsOf(rowsOf(bodyXml(editor))[0]!);
    expect(cells).toHaveLength(3);
    expect(cells[2]).toContain('<w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:pPr>');
  });

  test('in suggesting mode the proposed row has the face', () => {
    const editor = mount(PROBE);
    editor.surface!.setEditingMode('suggest');
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    const row = rowsOf(bodyXml(editor))[1]!;
    expect(row).toContain('<w:ins ');
    expect(row).toContain('<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>');
  });

  test('in suggesting mode typed text takes the face, and no empty run stays beside it', () => {
    const editor = mount(PROBE);
    editor.surface!.setEditingMode('suggest');
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    caret(editor, 2, 0);
    editor.surface!.type('New');
    const [a, b] = paragraphsOf(rowsOf(bodyXml(editor))[1]!);
    expect(a).toMatch(
      /<w:ins [^>]*><w:r><w:rPr><w:b\/><w:sz w:val="32"\/><\/w:rPr><w:t>New<\/w:t><\/w:r><\/w:ins>/
    );
    expect(a!.match(/<w:r>/g)).toHaveLength(1);
    expect(b).not.toContain('<w:r>');
  });

  test('undo removes the row in one step', () => {
    const editor = mount(PROBE);
    const before = bodyXml(editor);
    caret(editor, 0, 1);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(rowsOf(bodyXml(editor))).toHaveLength(rowsOf(before).length);
  });

  test('in a header table', () => {
    const editor = mount(
      p(run('', 'body')),
      table([[p(run(GARAMOND_10, 'A1')), p(run(GARAMOND_10, 'B1'))]])
    );
    expect(editor.surface!.enterHeaderFooter({ rId: 'rIdHdr' })).toBe(true);
    const ids = editor.surface!.session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rIdHdr' });
    caret(editor, 0, 1, ids);
    expect(editor.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    const header = serializeOoxmlPart(
      editor.surface!.session.currentPackage().parts.get('/word/header1.xml')!
    );
    expect(rowsOf(header)[1]).toContain(
      '<w:pPr><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr></w:pPr>'
    );
  });
});
