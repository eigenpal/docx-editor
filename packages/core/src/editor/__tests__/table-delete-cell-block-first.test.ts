// Deleting a row or a column moves the caret into a neighbouring cell. That cell can start with
// a block that is not a paragraph, so the caret goes to its first paragraph in document order
// (issue #2414).
//
// `tc` (Table Cell), ECMA-376 Part 1 §17.4.65, `CT_Tc`, holds block-level content: a
// block-level content control (`sdt`, §17.5.2.29, `CT_SdtBlock`) or a nested table (`tbl`,
// §17.4.37) can come first.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function docx(body: string): Uint8Array {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${main}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (blocks: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${blocks}</w:tc>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const nested = (text: string) =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${tc(p(text))}</w:tr></w:tbl>${p('')}`;
const table = (a1: string) =>
  p('Before') +
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc(a1)}${tc(p('B1'))}</w:tr><w:tr>${tc(p('A2'))}${tc(p('B2'))}</w:tr></w:tbl>` +
  p('After');

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mount(body: string, paragraph: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  editors.push(editor);
  const session = editor.surface!.session;
  const id = session
    .paragraphIds()
    .find((candidate) => editorText(editor, candidate) === paragraph)!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 1 },
    head: { paragraphId: id, offset: 1 },
  });
  return editor;
}

function editorText(editor: DocxEditorInstance, paragraphId: string): string {
  const ids = editor.surface!.session.paragraphIds();
  return editor.surface!.session.bodyText().split('\n')[ids.indexOf(paragraphId)] ?? '';
}

async function texts(editor: DocxEditorInstance): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]).join(',');
}

const OK = { ok: true, changed: true };

describe('a row or column delete beside a cell that starts with another block', () => {
  for (const [name, a1, first] of [
    ['a content control', control(p('Inside')), 'Inside'],
    ['a nested table', nested('Inner'), 'Inner'],
  ] as const) {
    test(`deleting the last row lands the caret in ${name}`, async () => {
      const editor = mount(table(a1), 'A2');
      expect(editor.can({ type: 'deleteRow' })).toEqual({ ok: true });
      expect(editor.exec({ type: 'deleteRow' })).toEqual(OK);
      expect(await texts(editor)).toBe(`Before,${first},B1,After`);
      const caret = editor.surface!.state().selection.head;
      expect(editorText(editor, caret.paragraphId)).toBe(first);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await texts(editor)).toBe(`Before,${first},B1,A2,B2,After`);
    });

    test(`deleting the last column lands the caret in ${name}`, async () => {
      const editor = mount(table(a1), 'B2');
      expect(editor.can({ type: 'deleteColumn' })).toEqual({ ok: true });
      expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
      expect(await texts(editor)).toBe(`Before,${first},A2,After`);
      expect(editorText(editor, editor.surface!.state().selection.head.paragraphId)).toBe(first);
    });
  }

  test('a merged-column table deletes its last column beside a control', async () => {
    const body =
      '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>${control(p('Wide'))}</w:tc>${tc(p('C1'))}</w:tr>` +
      `<w:tr>${tc(p('A2'))}${tc(p('B2'))}${tc(p('C2'))}</w:tr></w:tbl>` +
      p('After');
    const editor = mount(body, 'C2');
    expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
    expect(await texts(editor)).toBe('Wide,A2,B2,After');
    expect(editorText(editor, editor.surface!.state().selection.head.paragraphId)).toBe('Wide');
  });

  test('splitting a cell that starts with a control keeps the caret in its first paragraph', async () => {
    const editor = mount(table(control(p('Inside'))), 'Inside');
    expect(editor.exec({ type: 'splitCell', rows: 1, cols: 2 })).toEqual(OK);
    expect(editorText(editor, editor.surface!.state().selection.head.paragraphId)).toBe('Inside');
  });
});
