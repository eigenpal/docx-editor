// Restart and continue on lists that are not plain: a list instance that overrides its level
// format (`w:lvlOverride`/`w:lvl`, ECMA-376 §17.9.8), a delegating definition
// (`w:numStyleLink`, §17.9.21), a list numbered through a paragraph style, a selection inside
// one item, and a bullet sub-list between two numbered lists.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const NUMREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';
const STYREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

const level = (ilvl: number, format: string, text: string, extra = '') =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${extra}` +
  `<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
  `<w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;

const NUMBERING =
  `<w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'bullet', '•')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1"><w:styleLink w:val="MyList"/>${level(0, 'decimal', '%1)')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="2"><w:numStyleLink w:val="MyList"/></w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="3">${level(0, 'decimal', '%1.', '<w:pStyle w:val="ListNumber"/>')}</w:abstractNum>` +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>' +
  '<w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num>' +
  '<w:num w:numId="6"><w:abstractNumId w:val="2"/></w:num>' +
  '<w:num w:numId="7"><w:abstractNumId w:val="3"/></w:num>' +
  '<w:num w:numId="8"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/></w:lvl></w:lvlOverride></w:num>';

const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="numbering" w:styleId="MyList"><w:name w:val="My List"/><w:pPr><w:numPr><w:numId w:val="5"/></w:numPr></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:pPr><w:numPr><w:numId w:val="7"/></w:numPr></w:pPr></w:style>' +
  '</w:styles>';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${NUMREL}" Target="numbering.xml"/><Relationship Id="rId8" Type="${STYREL}" Target="styles.xml"/></Relationships>`
    ),
    'word/numbering.xml': strToU8(`<w:numbering xmlns:w="${W}">${NUMBERING}</w:numbering>`),
    'word/styles.xml': strToU8(STYLES),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}
const item = (text: string, numId?: string, ilvl = 0, style?: string): string =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${numId ? `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>` : ''}</w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

const open: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes });
  open.push(editor);
  return editor;
}

function select(editor: DocxEditorInstance, index: number, from = 0, to = from): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

test('a restart keeps the level format the list instance overrides', async () => {
  const editor = mount(docx(item('a', '8') + item('b', '8') + item('c', '8')));
  expect(markers(editor)).toEqual(['I.', 'II.', 'III.']);
  select(editor, 1);
  expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(markers(editor)).toEqual(['I.', 'I.', 'II.']);
  const reopened = mount(new Uint8Array(await editor.save()));
  expect(markers(reopened)).toEqual(['I.', 'I.', 'II.']);
});

test('a list over a delegating definition restarts', async () => {
  const editor = mount(docx(item('a', '6') + item('b', '6') + item('c', '6')));
  expect(markers(editor)).toEqual(['1)', '2)', '3)']);
  select(editor, 1);
  expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(markers(editor)).toEqual(['1)', '1)', '2)']);
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
  expect(xml).toContain('<w:abstractNumId w:val="2"/>');
});

test('a list numbered through a paragraph style restarts', () => {
  const editor = mount(
    docx(
      item('a', undefined, 0, 'ListNumber') +
        item('b', undefined, 0, 'ListNumber') +
        item('c', undefined, 0, 'ListNumber')
    )
  );
  expect(markers(editor)).toEqual(['1.', '2.', '3.']);
  select(editor, 1);
  expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(markers(editor)).toEqual(['1.', '1.', '2.']);
});

test('a selection inside one item restarts its list', () => {
  const editor = mount(docx(item('alpha', '1') + item('beta', '1') + item('gamma', '1')));
  select(editor, 1, 0, 3);
  expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(true);
  select(editor, 0, 0);
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 1 },
    head: { paragraphId: ids[1]!, offset: 1 },
  });
  expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
});

test('a bullet sub-list between two numbered lists does not block continue', () => {
  const editor = mount(
    docx(item('a', '1') + item('sub', '1', 1) + item('gap') + item('c', '2') + item('d', '2'))
  );
  expect(markers(editor)).toEqual(['1.', '•', null, '1.', '2.']);
  select(editor, 3);
  expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
  expect(markers(editor)).toEqual(['1.', '•', null, '2.', '3.']);
});

test('a restart refused at a later locked item adds no list instance', async () => {
  const locked =
    '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
    item('c', '1') +
    '</w:sdtContent></w:sdt>';
  const editor = mount(docx(item('a', '1') + item('b', '1') + locked));
  select(editor, 1);
  const gate = editor.can({ type: 'restartListNumbering' });
  expect(gate.ok).toBe(false);
  if (!gate.ok) expect(gate.reason).toBe('a later item of the list is locked');
  const result = editor.exec({ type: 'restartListNumbering' });
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
  const instances = xml.match(/<w:num /g)?.length;
  // The locked item refuses the whole restart: no instance, no moved item.
  expect(result.ok).toBe(false);
  expect(instances).toBe(6);
  expect(markers(editor)).toEqual(['1.', '2.', '3.']);
});
