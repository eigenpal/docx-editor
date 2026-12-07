// `setPageNumbering` writes `w:pgNumType` (ECMA-376 §17.6.12) on the selection's section: the
// format of its PAGE fields (`ST_NumberFormat`, §17.18.59) and the number of its first page.
// One undo step, and the values survive save and reopen.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const PAGE = (label: string) =>
  `<w:p><w:r><w:t xml:space="preserve">${label} </w:t></w:r><w:fldSimple w:instr=" PAGE "/></w:p>`;
const SECT =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';

function docx(secondSection = `<w:sectPr>${SECT}</w:sectPr>`): Uint8Array {
  const body =
    PAGE('Cover') +
    `<w:p><w:pPr><w:sectPr>${SECT}</w:sectPr></w:pPr><w:r><w:t>End of cover</w:t></w:r></w:p>` +
    PAGE('Body') +
    secondSection;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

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

function caretIn(editor: DocxEditorInstance, index: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 0 },
  });
}

// The painted spans, not the model text: a page number wider than its reserved unit paints in
// full but reads back clamped to that unit.
const bodyPage = (editor: DocxEditorInstance) => {
  const paragraphId = editor.surface!.session.paragraphIds()[2]!;
  return editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .filter((fragment) => fragment.kind === 'paragraph' && fragment.paragraphId === paragraphId)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    .flatMap((line) => line.spans.map((span) => span.text))
    .join('');
};

const documentXml = async (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);

test('restarts the second section at i, and undo restores it', async () => {
  const editor = mount(docx());
  expect(bodyPage(editor)).toBe('Body 2');
  caretIn(editor, 2);
  expect(editor.exec({ type: 'setPageNumbering', format: 'lowerRoman', start: 1 }).ok).toBe(true);
  expect(bodyPage(editor)).toBe('Body i');
  expect(editor.snapshot().pageSetup).toMatchObject({
    pageNumberFormat: 'lowerRoman',
    pageNumberStart: 1,
  });
  const xml = await documentXml(editor);
  expect(xml).toContain('<w:pgNumType w:fmt="lowerRoman" w:start="1"/>');
  // The cover section keeps its numbering.
  expect(xml.match(/<w:pgNumType/g)?.length).toBe(1);
  const reopened = mount(new Uint8Array(await editor.save()));
  expect(bodyPage(reopened)).toBe('Body i');
  editor.exec({ type: 'undo' });
  expect(bodyPage(editor)).toBe('Body 2');
});

test('continue removes the start, decimal removes the format, and other attributes stay', async () => {
  const editor = mount(
    docx(
      `<w:sectPr>${SECT}<w:pgNumType w:fmt="upperRoman" w:start="5" w:chapSep="colon"/></w:sectPr>`
    )
  );
  expect(bodyPage(editor)).toBe('Body V');
  caretIn(editor, 2);
  expect(editor.exec({ type: 'setPageNumbering', start: null }).ok).toBe(true);
  expect(bodyPage(editor)).toBe('Body II');
  expect(editor.exec({ type: 'setPageNumbering', format: 'decimal' }).ok).toBe(true);
  expect(bodyPage(editor)).toBe('Body 2');
  expect(await documentXml(editor)).toContain('<w:pgNumType w:chapSep="colon"/>');
});

test('refuses an empty write, an unknown format, and a start out of range', () => {
  const editor = mount(docx());
  caretIn(editor, 2);
  expect(editor.can({ type: 'setPageNumbering' }).ok).toBe(false);
  expect(editor.can({ type: 'setPageNumbering', format: 'chineseCounting' as 'decimal' }).ok).toBe(
    false
  );
  expect(editor.can({ type: 'setPageNumbering', start: -1 }).ok).toBe(false);
  expect(editor.can({ type: 'setPageNumbering', start: 10000 }).ok).toBe(false);
  expect(editor.can({ type: 'setPageNumbering', start: 2.5 }).ok).toBe(false);
  expect(editor.can({ type: 'setPageNumbering', start: 0 }).ok).toBe(true);
});

test('the document scope writes every section', async () => {
  const editor = mount(docx());
  caretIn(editor, 0);
  expect(
    editor.exec({ type: 'setPageNumbering', format: 'upperLetter', scope: 'document' }).ok
  ).toBe(true);
  expect((await documentXml(editor)).match(/<w:pgNumType w:fmt="upperLetter"\/>/g)?.length).toBe(2);
});

test('a write the section already holds changes nothing and makes no undo step', async () => {
  const editor = mount(docx());
  caretIn(editor, 2);
  expect(editor.exec({ type: 'setPageNumbering', format: 'decimal', start: null })).toEqual({
    ok: true,
    changed: false,
  });
  expect(editor.can({ type: 'undo' }).ok).toBe(false);
  expect(await documentXml(editor)).not.toContain('pgNumType');
  expect(editor.exec({ type: 'setPageNumbering', start: 3 }).changed).toBe(true);
  expect(editor.exec({ type: 'setPageNumbering', start: 3, format: 'decimal' }).changed).toBe(
    false
  );
});
