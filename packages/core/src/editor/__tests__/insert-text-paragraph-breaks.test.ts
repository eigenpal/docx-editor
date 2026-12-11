// `exec({ type: 'insertText' })` with paragraph breaks and other control characters.
//
// Run text (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31) holds no paragraph mark: each paragraph
// is a `w:p` (CT_P, §17.3.1.22). `\n`, `\r`, `\r\n`, and a form feed start a paragraph, as in
// `replaceText` and a plain-text paste. `\v` stays a manual line break (`w:br`, CT_Br,
// §17.3.3.1). A character that XML 1.0 does not allow is refused, and nothing changes.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { STALE_CARET_REFUSAL } from '../surface-committed-caret.ts';
import { boxTableDocx, drawingBoxRun } from './textbox-table-fixture.ts';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import {
  INSERT_TEXT_CHARACTER_REFUSAL,
  INSERT_TEXT_ELEMENT_LIMIT_REFUSAL,
  INSERT_TEXT_MIXED_BREAKS_REFUSAL,
  INSERT_TEXT_REQUIRES_TEXT,
} from '../insert-text-command.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const HDR_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';

/** A document with `body`; with `header`, a default header that holds it. */
function docx(body: string, header?: string): Uint8Array {
  const sectPr = header
    ? `<w:sectPr><w:headerReference xmlns:r="${R}" w:type="default" r:id="rId7"/></w:sectPr>`
    : '';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (header ? `<Override PartName="/word/header1.xml" ContentType="${HDR_CT}"/>` : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    ...(header
      ? {
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/></Relationships>`
          ),
          'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`),
        }
      : {}),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}${sectPr}</w:body></w:document>`
    ),
  });
}

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
const TABLE = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell('ce')}</w:tr></w:tbl>`;

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  containers.splice(0).forEach((container) => container.remove());
});

function mount(body: string | Uint8Array = paragraph('xy'), mode: 'edit' | 'suggest' = 'edit') {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const bytes = typeof body === 'string' ? docx(body) : body;
  const editor = createDocxEditor({ container, document: bytes, fonts: [] });
  editors.push(editor);
  const surface = editor.surface!;
  surface.setAuthor('Ada');
  surface.setEditingMode(mode);
  const select = (start: number, end = start, index = 0) => {
    const paragraphId = surface.session.paragraphIds()[index]!;
    surface.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
  };
  const markup = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return { editor, surface, select, markup };
}

/** The text of every `w:t`, so a raw line feed or carriage return shows. */
const runTexts = (xml: string) =>
  [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]);

for (const text of ['A\nB', 'A\r\nB', 'A\rB', 'A\fB']) {
  test(`${JSON.stringify(text)} starts a paragraph, in one undo step`, async () => {
    const { editor, surface, select, markup } = mount();
    select(1);
    expect(editor.exec({ type: 'insertText', text })).toEqual({ ok: true, changed: true });
    expect(surface.session.bodyText()).toBe('xA\nBy');
    const xml = await markup();
    expect(xml.split('<w:p ')).toHaveLength(3);
    for (const value of runTexts(xml)) expect(value).not.toMatch(/[\r\n\f]|&#xD;/);
    expect(xml).not.toContain('&#xD;');

    // The caret ends after the inserted text, as a paste leaves it.
    expect(editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('xA\nBZy');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('xy');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('xA\nBy');
  });
}

test('text with paragraph breaks replaces the selection and survives save and reopen', async () => {
  const { editor, select } = mount(paragraph('one two three'));
  select(4, 7);
  expect(editor.exec({ type: 'insertText', text: 'A\n\nB\tC' })).toEqual({
    ok: true,
    changed: true,
  });
  const reopened = mount(new Uint8Array(await editor.save()));
  expect(reopened.surface.session.bodyText()).toBe('one A\n\nB\tC three');
});

test('a single-line text keeps its manual line break and hyphen characters', async () => {
  const { editor, surface, select, markup } = mount();
  select(1);
  expect(editor.exec({ type: 'insertText', text: 'A\vB\u001eC' })).toEqual({
    ok: true,
    changed: true,
  });
  expect(surface.session.paragraphIds()).toHaveLength(1);
  const xml = await markup();
  expect(xml).toContain('<w:br/>');
  expect(xml).toContain('<w:noBreakHyphen/>');
});

test('paragraph breaks in a table cell add paragraphs to that cell', () => {
  const { editor, surface, select } = mount(`${TABLE}${paragraph('end')}`);
  select(1);
  expect(editor.exec({ type: 'insertText', text: 'A\nB' })).toEqual({ ok: true, changed: true });
  expect(surface.session.bodyText()).toBe('cA\nBe\nend');
  expect(surface.session.paragraphIds()).toHaveLength(3);
});

test('suggesting mode proposes the text and the paragraph mark', async () => {
  const { editor, surface, select, markup } = mount(paragraph('xy'), 'suggest');
  select(1);
  expect(editor.exec({ type: 'insertText', text: 'A\nB' })).toEqual({ ok: true, changed: true });
  expect(surface.session.paragraphIds()).toHaveLength(2);
  const xml = await markup();
  // The inserted runs and the new paragraph mark (`w:rPr/w:ins` in `w:pPr`) are tracked.
  expect(xml.match(/<w:ins /g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  for (const value of runTexts(xml)) expect(value).not.toMatch(/[\r\n]/);
});

for (const [text, reason] of [
  ['A\u0001B', INSERT_TEXT_CHARACTER_REFUSAL],
  ['A\u0000B', INSERT_TEXT_CHARACTER_REFUSAL],
  ['A\uD800B', INSERT_TEXT_CHARACTER_REFUSAL],
  ['A\uDC00B', INSERT_TEXT_CHARACTER_REFUSAL],
  ['A￾B', INSERT_TEXT_CHARACTER_REFUSAL],
  ['A\n\u0007B', INSERT_TEXT_CHARACTER_REFUSAL],
  ['A\uD800\vB', INSERT_TEXT_CHARACTER_REFUSAL],
  ['\uD83D\n\uDE00', INSERT_TEXT_CHARACTER_REFUSAL],
  ['\v'.repeat(4097), INSERT_TEXT_ELEMENT_LIMIT_REFUSAL],
  ['A\vB\nC', INSERT_TEXT_MIXED_BREAKS_REFUSAL],
  ['A\nB\u001fC', INSERT_TEXT_MIXED_BREAKS_REFUSAL],
] as const) {
  test(`${JSON.stringify(text.slice(0, 12))} is refused and changes nothing`, async () => {
    const { editor, surface, select, markup } = mount();
    select(1);
    const before = await markup();
    const revision = surface.session.packageRevision();
    const refusal = { ok: false, code: 'invalidArgs', reason };
    expect(editor.can({ type: 'insertText', text })).toEqual(refusal);
    expect(editor.exec({ type: 'insertText', text })).toEqual(refusal);
    expect(surface.session.packageRevision()).toBe(revision);
    expect(await markup()).toBe(before);
  });
}

test('text that is not a string is refused', () => {
  const { editor } = mount();
  const command = { type: 'insertText', text: undefined } as unknown as Parameters<
    typeof editor.exec
  >[0];
  expect(editor.exec(command)).toEqual({
    ok: false,
    code: 'invalidArgs',
    reason: INSERT_TEXT_REQUIRES_TEXT,
  });
});

test('a caret whose paragraph is gone refuses text with paragraph breaks', () => {
  const { editor, surface } = mount(paragraph('Kept'));
  const gone = { paragraphId: '/word/document.xml#new:41', offset: 0 };
  surface.setSelection({ anchor: gone, head: gone });
  expect(editor.exec({ type: 'insertText', text: 'A\nB' })).toEqual({
    ok: false,
    code: 'notFound',
    reason: STALE_CARET_REFUSAL,
  });
  expect(surface.session.bodyText()).toBe('Kept');
});

test('paragraph breaks in an open header add header paragraphs', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: docx(paragraph('body'), paragraph('HEAD')),
    fonts: [],
  });
  editors.push(editor);
  expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
  expect(editor.exec({ type: 'insertText', text: 'A\r\nB' })).toEqual({ ok: true, changed: true });
  const header = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/header1.xml']!);
  expect(header.split('<w:p ')).toHaveLength(3);
  for (const value of runTexts(header)) expect(value).not.toMatch(/[\r\n]/);
  expect(editor.surface!.session.bodyText()).toBe('body');
});

test('paragraph breaks at the trailing edge of an inline control land after the control', async () => {
  const control =
    '<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>' +
    '<w:r><w:t>value</w:t></w:r></w:sdtContent></w:sdt>';
  const { editor, surface, select, markup } = mount(
    `<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r>${control}</w:p>`
  );
  select(7);
  expect(editor.exec({ type: 'insertText', text: 'M\nN' })).toEqual({ ok: true, changed: true });
  expect(surface.session.bodyText()).toBe('A valueM\nN');
  const xml = await markup();
  expect(xml.split('<w:sdt>')).toHaveLength(2);
  expect(xml).toMatch(/<w:t>value<\/w:t><\/w:r><\/w:sdtContent><\/w:sdt><w:r><w:t>M<\/w:t>/);
});

test('paragraph breaks in a text box add paragraphs to the box story', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: boxTableDocx(drawingBoxRun()),
    fonts: [],
  });
  editors.push(editor);
  const surface = editor.surface!;
  surface.layout();
  const [after] = editor.findMatches('XAfter');
  expect(surface.setActiveScope(after!.scope!)).toBe(true);
  const end = { paragraphId: after!.blockId, offset: 6 };
  surface.setSelection({ anchor: end, head: end });
  expect(editor.exec({ type: 'insertText', text: 'P\nQ' })).toEqual({ ok: true, changed: true });
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect(xml).toMatch(/<w:txbxContent>.*XAfterP<\/w:t>.*<\/w:p><w:p[ >].*Q.*<\/w:txbxContent>/s);
  for (const value of runTexts(xml)) expect(value).not.toMatch(/[\r\n]/);
});

test('right-to-left letters with a paragraph break take w:rtl, as typed text does', async () => {
  const { editor, surface, select, markup } = mount();
  select(1);
  expect(editor.exec({ type: 'insertText', text: 'שלום\nעולם' })).toEqual({
    ok: true,
    changed: true,
  });
  expect(surface.session.bodyText()).toBe('xשלום\nעולםy');
  const xml = await markup();
  // Both new paragraphs hold the typed letters in a `w:rtl` run; `x` and `y` keep theirs.
  expect(xml).toMatch(/<w:rPr><w:rtl\/><\/w:rPr><w:t>שלום<\/w:t>/);
  expect(xml).toMatch(/<w:rPr><w:rtl\/><\/w:rPr><w:t>עולם<\/w:t>/);
  expect(xml).toMatch(/<w:r><w:t>x<\/w:t><\/w:r>/);
});

test('a plain-text paste keeps the run direction', async () => {
  const { editor, select, markup } = mount();
  select(1);
  expect(editor.exec({ type: 'pasteWithoutFormatting', text: 'שלום\nעולם' }).ok).toBe(true);
  expect(await markup()).not.toContain('<w:rtl/>');
});

test('over a cell selection, text with a paragraph break lands in the first cell, as typing does', () => {
  const row = (a: string, b: string) => `<w:tr>${cell(a)}${cell(b)}</w:tr>`;
  const grid =
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `${row('C11', 'C12')}${row('C21', 'C22')}</w:tbl>${paragraph('end')}`;
  const typed = (text: string) => {
    const { editor, surface } = mount(grid);
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(editor.exec({ type: 'insertText', text })).toEqual({ ok: true, changed: true });
    return surface.session.bodyText();
  };
  // A single line replaces the first cell's text; a break adds a paragraph in that cell only.
  expect(typed('AB')).toBe('AB\nC12\nC21\nC22\nend');
  expect(typed('A\nB')).toBe('A\nB\nC12\nC21\nC22\nend');
});
