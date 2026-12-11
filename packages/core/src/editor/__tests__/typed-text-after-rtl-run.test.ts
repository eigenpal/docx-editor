// Left-to-right letters typed beside right-to-left text leave `w:rtl` (ECMA-376 Part 1
// §17.3.2.30) and `w:cs` (§17.3.2.7) behind: the typed text goes in a run of its own that keeps
// every other property. Text without letters (digits, spaces) stays in the right-to-left run.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const HEBREW = 'שלום';
const paragraph = (marks: string) =>
  `<w:p><w:r><w:rPr>${marks}</w:rPr><w:t>${HEBREW}</w:t></w:r>` +
  '<w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>';
const RTL = paragraph('<w:rtl/>');
const RTL_CS = paragraph('<w:rFonts w:cs="Arial"/><w:b/><w:rtl/><w:cs/>');

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string, mode: 'edit' | 'suggesting' = 'edit'): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body),
    mode,
    author: 'Ada',
    ...(mode === 'suggesting' ? { modules: [stubReviewModule()] } : {}),
  });
  editors.push(editor);
  return editor;
}

function select(editor: DocxEditorInstance, from: number, to = from): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

const runs = (editor: DocxEditorInstance): string =>
  serializeOoxmlPart(editor.surface!.session.part())
    .replace(/[\s\S]*?<w:p[ >][^>]*>|<w:p>/, '')
    .replace(/<\/w:p>[\s\S]*/, '')
    .replace(/ w14:\w+="[^"]*"/g, '');

describe('typing after a right-to-left run', () => {
  test('Latin text goes in a run without w:rtl', () => {
    const editor = mount(RTL);
    select(editor, 4);
    editor.surface!.type('X');
    expect(runs(editor)).toBe(
      `<w:r><w:rPr><w:rtl/></w:rPr><w:t>${HEBREW}</w:t></w:r><w:r><w:t>X</w:t></w:r>` +
        '<w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> end</w:t></w:r>'
    );
  });

  test('Latin text drops w:rtl and w:cs and keeps the other properties', () => {
    const editor = mount(RTL_CS);
    select(editor, 4);
    editor.surface!.type('Xy');
    expect(runs(editor)).toContain(
      '<w:r><w:rPr><w:rFonts w:cs="Arial"/><w:b/></w:rPr><w:t>Xy</w:t></w:r>'
    );
  });

  test('the next letters join the left-to-right run', () => {
    const editor = mount(RTL);
    select(editor, 4);
    editor.surface!.type('X');
    editor.surface!.type('Y');
    expect(runs(editor)).toContain('<w:r><w:t>XY</w:t></w:r>');
  });

  test('typing over text that starts right after the run', () => {
    const editor = mount(RTL);
    select(editor, 4, 9);
    editor.surface!.type('X');
    expect(runs(editor)).toBe(
      `<w:r><w:rPr><w:rtl/></w:rPr><w:t>${HEBREW}</w:t></w:r><w:r><w:t>X</w:t></w:r>` +
        '<w:r><w:t xml:space="preserve"> end</w:t></w:r>'
    );
  });

  test('Latin text inside a right-to-left word splits it', () => {
    const editor = mount(RTL);
    select(editor, 2);
    editor.surface!.type('X');
    expect(runs(editor)).toContain(
      `<w:t>${HEBREW.slice(0, 2)}</w:t></w:r><w:r><w:t>X</w:t></w:r><w:r><w:rPr><w:rtl/></w:rPr><w:t>${HEBREW.slice(2)}</w:t>`
    );
  });

  test('Hebrew, digits, and spaces stay in the right-to-left run', () => {
    for (const text of ['א', '12', ' ', 'א a']) {
      const editor = mount(RTL);
      select(editor, 4);
      editor.surface!.type(text);
      expect(runs(editor)).toMatch(
        new RegExp(`^<w:r><w:rPr><w:rtl/></w:rPr><w:t[^>]*>${HEBREW}${text}</w:t></w:r>`)
      );
    }
  });

  test('undo takes the typed run away, and redo brings it back', () => {
    const editor = mount(RTL);
    const before = runs(editor);
    select(editor, 4);
    editor.surface!.type('X');
    const after = runs(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(runs(editor)).toBe(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(runs(editor)).toBe(after);
  });

  test('suggesting mode writes the tracked insertion without w:rtl', () => {
    const editor = mount(RTL, 'suggesting');
    select(editor, 4);
    editor.surface!.type('X');
    const xml = runs(editor);
    expect(xml).toMatch(/<w:ins [^>]*><w:r><w:t>X<\/w:t><\/w:r><\/w:ins>/);
  });
});
