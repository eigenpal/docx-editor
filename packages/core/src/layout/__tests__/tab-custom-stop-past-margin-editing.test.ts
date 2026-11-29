// A tab (`w:tab`, CT_Empty, ECMA-376 Part 1, 17.3.3.32) after text whose next stop is a
// custom left stop (CT_TabStop, 17.3.1.37) past the margin, edited in a live session of a
// document in compatibility mode 15 (`w:compatSetting`, 17.15.3.4). The tab opens the next
// line.
//
// An edit before or after the tab must leave the incremental layout equal to the layout of
// the same bytes opened again, the caret must follow the tab to its line, and undo must give
// the first layout back.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../../editor/docx-editor.ts';
import { caretAt } from '../semantic-interaction.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** "Text", a tab, and "End". The text column is 468pt wide; the stop is at 500pt. */
const BODY =
  '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="10000"/></w:tabs></w:pPr>' +
  '<w:r><w:t>Text</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>End</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>After</w:t></w:r></w:p>' +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

function docx(mode: number): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${ML}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${ML}.settings+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rS" Type="${OD}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${BODY}</w:body></w:document>`
    ),
  });
}

const open: DocxEditorInstance[] = [];

afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({ container, document: bytes });
  open.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

/** Every line of the document as `[text, x, y]`, rounded to a thousandth of a point. */
const placed = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).map(
    (line) =>
      [
        line.spans.map((span) => span.text).join(''),
        Math.round(line.box.x * 1000),
        Math.round(line.box.y * 1000),
      ] as const
  );

const texts = (editor: DocxEditorInstance) => placed(editor).map((line) => line[0]);
const first = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds()[0]!;

function caretOf(editor: DocxEditorInstance, offset: number) {
  const caret = caretAt(editor.surface!.layout(), { paragraphId: first(editor), offset })!;
  return { x: caret.x, y: caret.y, lineId: caret.lineId };
}

function typeAt(editor: DocxEditorInstance, offset: number, text: string) {
  const position = { paragraphId: first(editor), offset };
  editor.surface!.setSelection({ anchor: position, head: position });
  editor.surface!.type(text);
}

describe('a tab at a custom stop past the margin in a live session', () => {
  test('mode 15 opens the next line at the tab, and mode 14 does not', () => {
    // The tab reaches the margin on its line, so the text after it takes the line below.
    expect(texts(mount(docx(15))).slice(0, 3)).toEqual(['Text', '\t', 'End']);
    expect(texts(mount(docx(14)))[0]).toBe('Text\tEnd');
  });

  test('the caret follows the tab to its line', () => {
    const editor = mount(docx(15));
    // Each position inside the text of the first line has its own caret, left to right.
    const inText = [0, 1, 2, 3].map((offset) => caretOf(editor, offset));
    expect(new Set(inText.map((caret) => caret.lineId)).size).toBe(1);
    const xs = inText.map((caret) => caret.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(4);
    // A position at a line boundary without a space is where the next line starts. So the
    // position before the tab starts the tab's line, and the position after it starts the
    // line of the text that follows.
    const [beforeTab, afterTab, inEnd] = [4, 5, 6].map((offset) => caretOf(editor, offset));
    expect(beforeTab!.y).toBeGreaterThan(inText[0]!.y);
    expect(beforeTab!.x).toBe(inText[0]!.x);
    expect(afterTab!.y).toBeGreaterThan(beforeTab!.y);
    expect(afterTab!.x).toBe(inText[0]!.x);
    expect(inEnd!.lineId).toBe(afterTab!.lineId);
    expect(inEnd!.x).toBeGreaterThan(afterTab!.x);
  });

  for (const [name, offset] of [
    ['before the tab', 4],
    ['after the tab', 5],
    ['at the start of the paragraph', 0],
  ] as const) {
    test(`typing ${name} equals the same bytes opened again, and undo restores it`, async () => {
      const editor = mount(docx(15));
      const original = placed(editor);
      typeAt(editor, offset, 'xy');
      const incremental = placed(editor);
      expect(incremental).not.toEqual(original);
      expect(texts(editor)[1]!.startsWith('\t')).toBe(true);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(incremental).toEqual(placed(reopened));
      expect(caretOf(editor, offset + 2)).toEqual(caretOf(reopened, offset + 2));
      editor.surface!.undo();
      expect(placed(editor)).toEqual(original);
    });
  }

  test('with the text before the tab removed, the tab stays on the first line', async () => {
    const editor = mount(docx(15));
    const original = placed(editor);
    const start = { paragraphId: first(editor), offset: 0 };
    editor.surface!.setSelection({ anchor: start, head: { ...start, offset: 4 } });
    editor.surface!.deleteSelection();
    expect(texts(editor)[0]!.startsWith('\t')).toBe(true);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
    editor.surface!.undo();
    expect(placed(editor)).toEqual(original);
  });
});
