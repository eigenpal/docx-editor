// Insert › Table places the table where the caret is in its paragraph (issue #2229).
//
// A table (`w:tbl`, ECMA-376 Part 1, 17.4.37) goes between paragraphs: before the caret's
// paragraph at its start, after it at its end, and between its halves inside its text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';
import { STORY_KINDS } from './story-parity-contract.ts';
import { PROBE } from './story-parity-fixture.ts';
import { caretIn, openStory, PART_OF_STORY, savedParts } from './story-parity-harness.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => (text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>');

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

function caret(editor: DocxEditorInstance, paragraphId: string, offset: number): void {
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

/** Body blocks in reading order, from the saved and reopened bytes: paragraph text, or `[table]`. */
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
    if (child.localName === 'tbl') return ['[table]'];
    if (child.kind === 'paragraph') return [paragraphTextOf(part, child.id) ?? ''];
    return [];
  });
}

const insert = (editor: DocxEditorInstance) =>
  expect(editor.exec({ type: 'insertTable', rows: 1, cols: 2 })).toMatchObject({ ok: true });

describe('insertTable at the caret', () => {
  test('at the start of a paragraph, the table goes before it', async () => {
    const editor = mount(p('abc'));
    caret(editor, editor.surface!.session.paragraphIds()[0]!, 0);
    insert(editor);
    expect(await blocks(editor)).toEqual(['[table]', 'abc']);
  });

  test('at the end of the last paragraph, the table goes after it', async () => {
    const editor = mount(p('abc'));
    caret(editor, editor.surface!.session.paragraphIds()[0]!, 3);
    insert(editor);
    // A body must not end with a table, so an empty paragraph follows it.
    expect(await blocks(editor)).toEqual(['abc', '[table]', '']);
  });

  test('at the end of a paragraph with a following paragraph, no empty paragraph is added', async () => {
    const editor = mount(p('abc') + p('def'));
    caret(editor, editor.surface!.session.paragraphIds()[0]!, 3);
    insert(editor);
    expect(await blocks(editor)).toEqual(['abc', '[table]', 'def']);
  });

  test('inside the text, the paragraph splits and the table goes between the halves', async () => {
    const editor = mount(p('abcdef'));
    caret(editor, editor.surface!.session.paragraphIds()[0]!, 3);
    insert(editor);
    expect(await blocks(editor)).toEqual(['abc', '[table]', 'def']);
  });

  test('in an empty paragraph, the table goes before it', async () => {
    const editor = mount(p('abc') + p(''));
    caret(editor, editor.surface!.session.paragraphIds()[1]!, 0);
    insert(editor);
    expect(await blocks(editor)).toEqual(['abc', '[table]', '']);
  });

  test('the caret lands in the first cell, and one undo restores the paragraph', async () => {
    const editor = mount(p('abcdef'));
    const id = editor.surface!.session.paragraphIds()[0]!;
    caret(editor, id, 3);
    insert(editor);
    expect(editor.query({ type: 'tableContext' })).not.toBeNull();
    expect(editor.query({ type: 'selectedText' })).toBe('');
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(await blocks(editor)).toEqual(['abcdef']);
    expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(await blocks(editor)).toEqual(['abc', '[table]', 'def']);
  });

  test('inside a table cell, the split and the nested table stay in the cell', async () => {
    const editor = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
        `<w:tr><w:tc>${p('abcdef')}</w:tc></w:tr></w:tbl>${p('')}`
    );
    caret(editor, editor.surface!.session.paragraphIds()[0]!, 3);
    insert(editor);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    const cell = xml.slice(xml.indexOf('<w:tc>'), xml.lastIndexOf('</w:tc>'));
    expect(cell.indexOf('abc')).toBeLessThan(cell.indexOf('<w:tbl>'));
    expect(cell.indexOf('<w:tbl>')).toBeLessThan(cell.indexOf('def'));
  });

  test('in suggesting mode, the split and the table are tracked insertions', async () => {
    const editor = mount(p('abcdef'), { author: 'Reviewer' });
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' } as never).ok).toBe(true);
    caret(editor, editor.surface!.session.paragraphIds()[0]!, 3);
    insert(editor);
    expect(await blocks(editor)).toEqual(['abc', '[table]', 'def']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    // The new paragraph mark after "abc" and the table rows are both proposed.
    expect(xml).toMatch(
      /<w:pPr><w:rPr><w:ins [^>]*w:author="Reviewer"[^>]*\/><\/w:rPr><\/w:pPr><w:r><w:t>abc/
    );
    expect(xml).toMatch(/<w:trPr><w:ins [^>]*w:author="Reviewer"/);
  });
});

describe('insertTable inside the text of every story', () => {
  for (const story of STORY_KINDS) {
    test(`splits the paragraph around the table in the ${story}`, async () => {
      const open = openStory(story);
      try {
        // One character into "Beta": the table goes between "B" and "eta".
        caretIn(open, PROBE.plain);
        expect(open.surface.insertTable(1, 1)).toBe(true);
        const xml = (await savedParts(open)).get(PART_OF_STORY[story])!;
        const head = xml.indexOf('>B</w:t>');
        const table = xml.indexOf('<w:tbl>');
        const tail = xml.indexOf('>eta</w:t>');
        expect(head).toBeGreaterThan(-1);
        expect(table).toBeGreaterThan(head);
        expect(tail).toBeGreaterThan(table);
      } finally {
        open.destroy();
      }
    });
  }
});
