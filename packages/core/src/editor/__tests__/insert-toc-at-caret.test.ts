// Insert › Table of Contents places the table of contents where the caret is, as Insert ›
// Table does (issue #2229 follow-up).
//
// A table of contents is a building block inserted in its own paragraphs (`w:behavior` `p`,
// ECMA-376 Part 1, 17.12.1): before the caret's paragraph at its start, after it at its end,
// and between its halves inside its text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
  '</w:styles>';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(STYLES),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => (text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>');
const h1 = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

const opened: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of opened.splice(0)) editor.destroy();
});

function mount(body: string, options: { author?: string } = {}): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body),
    ...(options.author ? { author: options.author, modules: [stubReviewModule()] } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  opened.push(editor);
  return editor;
}

function caret(editor: DocxEditorInstance, index: number, offset: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

/** Body blocks in reading order after save and reopen: paragraph text, or `[toc]`. */
async function blocks(editor: DocxEditorInstance): Promise<string[]> {
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: new Uint8Array(await editor.save()),
  });
  opened.push(reopened);
  const part = reopened.surface!.session.part();
  const body = part.root.children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'body'
  ) as OoxmlElement;
  return body.children.flatMap((child) => {
    if (child.kind === 'textValue') return [];
    if (child.localName === 'sdt') return ['[toc]'];
    if (child.kind === 'paragraph') return [paragraphTextOf(part, child.id) ?? ''];
    return [];
  });
}

const insert = (editor: DocxEditorInstance) =>
  expect(editor.exec({ type: 'insertToc' })).toMatchObject({ ok: true });

/** The saved main part. */
async function documentXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The text of each TOC row, in order. */
function rows(xml: string): string[] {
  const content = xml.slice(xml.indexOf('<w:sdtContent>'), xml.indexOf('</w:sdtContent>'));
  return [...content.matchAll(/<w:hyperlink [^>]*>([\s\S]*?)<\/w:hyperlink>/g)].map(
    (match) => [...match[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)][0]?.[1] ?? ''
  );
}

describe('insertToc at the caret', () => {
  test('at the start of a paragraph, the TOC goes before it', async () => {
    const editor = mount(h1('Alpha') + p('Hello world'));
    caret(editor, 1, 0);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', '[toc]', 'Hello world']);
  });

  test('at the end of a paragraph, the TOC goes after it', async () => {
    const editor = mount(h1('Alpha') + p('Hello world') + h1('Beta'));
    caret(editor, 1, 11);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello world', '[toc]', 'Beta']);
  });

  test('at the end of the last paragraph, an empty paragraph follows the TOC', async () => {
    const editor = mount(h1('Alpha') + p('Hello world'));
    caret(editor, 1, 11);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello world', '[toc]', '']);
  });

  test('inside the text, the paragraph splits around the TOC', async () => {
    const editor = mount(h1('Alpha') + p('Hello world'));
    caret(editor, 1, 5);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello', '[toc]', ' world']);
    expect(rows(await documentXml(editor))).toEqual(['Alpha']);
  });

  test('in an empty paragraph, the TOC goes before it', async () => {
    const editor = mount(h1('Alpha') + p(''));
    caret(editor, 1, 0);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', '[toc]', '']);
  });

  test('at the end of a section, the TOC stays in that section', async () => {
    const sectionEnd =
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>Hello</w:t></w:r></w:p>';
    const editor = mount(h1('Alpha') + sectionEnd + p('Next section'));
    caret(editor, 1, 5);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello', '[toc]', '', 'Next section']);
    const xml = await documentXml(editor);
    // The section mark moves to the empty paragraph after the TOC.
    expect(xml.indexOf('</w:sdt>')).toBeLessThan(xml.indexOf('<w:sectPr>'));
    expect(xml.indexOf('<w:sectPr>')).toBeLessThan(xml.indexOf('Next section'));
  });

  test('one undo restores the paragraph, and redo inserts the TOC again', async () => {
    const editor = mount(h1('Alpha') + p('Hello world'));
    caret(editor, 1, 5);
    insert(editor);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello world']);
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello', '[toc]', ' world']);
  });
});

describe('insertToc inside a heading', () => {
  test('both halves of the heading get a row and a bookmark around their own text', async () => {
    const editor = mount(h1('Alpha') + p('Hello world') + h1('Beta') + p('Tail'));
    caret(editor, 2, 2);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello world', 'Be', '[toc]', 'ta', 'Tail']);
    const xml = await documentXml(editor);
    expect(rows(xml)).toEqual(['Alpha', 'Be', 'ta']);
    // Each row links to a bookmark that wraps exactly the text of its heading half.
    const anchors = [...xml.matchAll(/<w:hyperlink w:anchor="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(anchors).size).toBe(3);
    for (const [name, text] of [
      [anchors[1]!, 'Be'],
      [anchors[2]!, 'ta'],
    ] as const) {
      const id = new RegExp(`<w:bookmarkStart w:id="(\\d+)" w:name="${name}"/>`).exec(xml)?.[1];
      expect(id).toBeDefined();
      const start = xml.indexOf(`w:name="${name}"`);
      const end = xml.indexOf(`<w:bookmarkEnd w:id="${id}"/>`, start);
      const wrapped = [...xml.slice(start, end).matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)];
      expect(wrapped.map((m) => m[1]).join('')).toBe(text);
    }
  });

  test('the split, the TOC, and its planned rows are one undo step', async () => {
    const editor = mount(h1('Alpha') + h1('Beta'));
    caret(editor, 1, 2);
    insert(editor);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(await blocks(editor)).toEqual(['Alpha', 'Beta']);
    expect(await documentXml(editor)).not.toContain('w:bookmarkStart');
  });
});

describe('insertToc in suggesting mode', () => {
  test('inside the text, the TOC goes before the paragraph and splits nothing', async () => {
    const editor = mount(h1('Alpha') + p('Hello world'), { author: 'Reviewer' });
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' } as never).ok).toBe(true);
    caret(editor, 1, 5);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', '[toc]', 'Hello world']);
  });

  test('at the end of a paragraph, the TOC goes after it', async () => {
    const editor = mount(h1('Alpha') + p('Hello world') + h1('Beta'), { author: 'Reviewer' });
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' } as never).ok).toBe(true);
    caret(editor, 1, 11);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', 'Hello world', '[toc]', 'Beta']);
  });
});

describe('insertToc in suggesting mode at the end of the last paragraph', () => {
  test('the TOC goes before the paragraph, since the split it needs is not tracked', async () => {
    const editor = mount(h1('Alpha') + p('Hello world'), { author: 'Reviewer' });
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' } as never).ok).toBe(true);
    caret(editor, 1, 11);
    insert(editor);
    expect(await blocks(editor)).toEqual(['Alpha', '[toc]', 'Hello world']);
  });
});

describe('insertToc outside the body', () => {
  test('a caret in a table cell refuses the TOC', () => {
    const editor = mount(
      h1('Alpha') +
        '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
        `<w:tr><w:tc>${p('cell text')}</w:tc></w:tr></w:tbl>${p('')}`
    );
    caret(editor, 1, 4);
    expect(editor.can({ type: 'insertToc' }).ok).toBe(false);
  });
});
