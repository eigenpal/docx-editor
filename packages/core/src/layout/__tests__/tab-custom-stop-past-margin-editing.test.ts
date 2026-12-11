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

/** "Text" and a tab that ends the paragraph. The text column is 468pt (9360 twips) wide. */
const tabParagraph = (stop: number, indent = '') =>
  `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="${stop}"/></w:tabs>${indent}</w:pPr>` +
  '<w:r><w:t>Text</w:t></w:r><w:r><w:tab/></w:r></w:p>';
/** The stop is at 500pt, past the margin. */
const TAB_PARAGRAPH = tabParagraph(10000);
const SECTION =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/>';

/** A document with the tab paragraph in its body, or with `header` as its header. */
function docx(mode: number, header?: string): Uint8Array {
  const inHeader = header !== undefined;
  const after = '<w:p><w:r><w:t>After</w:t></w:r></w:p>';
  const body = inHeader
    ? `${after}<w:sectPr><w:headerReference w:type="default" r:id="rH"/>${SECTION}</w:sectPr>`
    : `${TAB_PARAGRAPH}${after}<w:sectPr>${SECTION}</w:sectPr>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${ML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${ML}.header+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${ML}.settings+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rS" Type="${OD}/settings" Target="settings.xml"/>` +
        `<Relationship Id="rH" Type="${OD}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header ?? TAB_PARAGRAPH}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${OD}"><w:body>${body}</w:body></w:document>`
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
    expect(texts(mount(docx(15)))).toEqual(['Text', '\t', 'After']);
    expect(texts(mount(docx(14)))).toEqual(['Text\t', 'After']);
  });

  test('a header follows the same rule', () => {
    const headerLines = (mode: number, xml = TAB_PARAGRAPH) => {
      const header = mount(docx(mode, xml)).surface!.layout().pages[0]!.header!;
      return header.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph'
          ? fragment.lines.map((line) => line.spans.map((span) => span.text).join(''))
          : []
      );
    };
    expect(headerLines(15)).toEqual(['Text', '\t']);
    expect(headerLines(14)).toEqual(['Text\t']);
    // A stop between a positive right indent and the margin keeps the tab, as in the body.
    const indent = '<w:ind w:right="720"/>';
    expect(headerLines(15, tabParagraph(9000, indent))).toEqual(['Text\t']);
    expect(headerLines(15, tabParagraph(9600, indent))).toEqual(['Text', '\t']);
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
    // position before the tab starts the tab's line, and the position after the tab ends it.
    const [beforeTab, afterTab] = [caretOf(editor, 4), caretOf(editor, 5)];
    expect(beforeTab.y).toBeGreaterThan(inText[0]!.y);
    expect(beforeTab.x).toBe(inText[0]!.x);
    expect(afterTab.lineId).toBe(beforeTab.lineId);
    expect(afterTab.x).toBeGreaterThan(beforeTab.x);
  });

  for (const [name, offset, text, expected] of [
    ['text before the tab', 4, 'xy', ['Textxy', '\t', 'After']],
    ['text after the tab', 5, 'xy', ['Text', '\t', 'xy', 'After']],
    ['text at the start of the paragraph', 0, 'xy', ['xyText', '\t', 'After']],
    ['a second tab after the tab', 5, '\t', ['Text', '\t', '\t', 'After']],
  ] as const) {
    test(`typing ${name} equals the same bytes opened again, and undo restores it`, async () => {
      const editor = mount(docx(15));
      const original = placed(editor);
      typeAt(editor, offset, text);
      const incremental = placed(editor);
      expect(texts(editor)).toEqual([...expected]);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(incremental).toEqual(placed(reopened));
      expect(caretOf(editor, offset + text.length)).toEqual(
        caretOf(reopened, offset + text.length)
      );
      editor.surface!.undo();
      expect(placed(editor)).toEqual(original);
    });
  }

  test('with the text before the tab removed, the tab returns to the first line', async () => {
    const editor = mount(docx(15));
    const original = placed(editor);
    const start = { paragraphId: first(editor), offset: 0 };
    editor.surface!.setSelection({ anchor: start, head: { ...start, offset: 4 } });
    editor.surface!.deleteSelection();
    expect(texts(editor)).toEqual(['\t', 'After']);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
    editor.surface!.undo();
    expect(placed(editor)).toEqual(original);
  });

  test('typing more text before the tab keeps the tab on its own line', async () => {
    const editor = mount(docx(15));
    typeAt(editor, 4, ' more words here');
    expect(texts(editor).slice(0, 2)).toEqual(['Text more words here', '\t']);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
  });
});
