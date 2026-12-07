// Restart and continue list numbering at the caret (`restartListNumbering`,
// `continueListNumbering`). A restart moves the caret item and the later items of its list to
// a new `w:num` with a `w:startOverride` (ECMA-376 §17.9.26); a continue moves them to the
// earlier list's `w:numId` (§17.9.18). Both are one undo step and survive save and reopen.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const NUMREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';

const level = (ilvl: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>` +
  `<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
  `<w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;

const NUMBERING =
  `<w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%2.')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '•')}</w:abstractNum>` +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="0"/>' +
  '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>' +
  '<w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num>';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${NUMREL}" Target="numbering.xml"/></Relationships>`
    ),
    'word/numbering.xml': strToU8(`<w:numbering xmlns:w="${W}">${NUMBERING}</w:numbering>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const item = (text: string, numId?: string, ilvl = 0): string =>
  `<w:p>${numId ? `<w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>` : ''}` +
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
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

function caretIn(editor: DocxEditorInstance, index: number): void {
  const surface = editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset: 0 };
  surface.setSelection({ anchor: point, head: point });
}

const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

async function reopened(editor: DocxEditorInstance): Promise<DocxEditorInstance> {
  return mount(new Uint8Array(await editor.save()));
}

describe('restartListNumbering', () => {
  test('restarts the caret item and the later items of its list at 1', async () => {
    const editor = mount(
      docx(item('a', '1') + item('b', '1') + item('c', '1') + item('d', '1', 1) + item('e', '1'))
    );
    caretIn(editor, 2);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(true);
    expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', '1.', 'a.', '2.']);
    const again = await reopened(editor);
    expect(markers(again)).toEqual(['1.', '2.', '1.', 'a.', '2.']);
    // One undo step restores the single list.
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['1.', '2.', '3.', 'a.', '4.']);
  });

  test('sets the numbering value of the caret item', async () => {
    const editor = mount(docx(item('a', '1') + item('b', '1') + item('c', '1')));
    caretIn(editor, 1);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '7.', '8.']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
    expect(xml).toContain('<w:startOverride w:val="7"/>');
  });

  test('refuses a caret outside a numbered item, a no-op, and a bad value', () => {
    const editor = mount(docx(item('plain') + item('bullet', '3') + item('a', '1')));
    caretIn(editor, 0);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
    caretIn(editor, 1);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
    // The first item of its list, already at 1.
    caretIn(editor, 2);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
    expect(editor.can({ type: 'restartListNumbering', startAt: 3 }).ok).toBe(true);
    const bad = editor.exec({ type: 'restartListNumbering', startAt: 1.5 });
    expect(bad.ok).toBe(false);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 10000 }).ok).toBe(false);
    expect(markers(editor)).toEqual([null, '•', '1.']);
  });
});

describe('continueListNumbering', () => {
  test('moves a restarted list onto the list before it', async () => {
    const editor = mount(
      docx(item('a', '1') + item('b', '1') + item('gap') + item('c', '2') + item('d', '2'))
    );
    expect(markers(editor)).toEqual(['1.', '2.', null, '1.', '2.']);
    caretIn(editor, 3);
    expect(editor.can({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', null, '3.', '4.']);
    expect(markers(await reopened(editor))).toEqual(['1.', '2.', null, '3.', '4.']);
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['1.', '2.', null, '1.', '2.']);
  });

  test('refuses a later item, and a list with no earlier numbered list', () => {
    const editor = mount(docx(item('a', '2') + item('b', '2')));
    caretIn(editor, 0);
    expect(editor.can({ type: 'continueListNumbering' }).ok).toBe(false);
    caretIn(editor, 1);
    const refused = editor.exec({ type: 'continueListNumbering' });
    expect(refused.ok).toBe(false);
  });

  test('restart then continue round-trips the numbering', () => {
    const editor = mount(docx(item('a', '1') + item('b', '1') + item('c', '1')));
    caretIn(editor, 1);
    expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1.', '2.']);
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', '3.']);
  });
});
