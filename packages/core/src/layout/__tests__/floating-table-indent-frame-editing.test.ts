// A floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57) with a table indent
// (`w:tblInd`, CT_TblWidth, 17.4.50), edited in a live session. The document declares no
// compatibility mode, so the indent is part of the table's positioning frame
// (`table-float-frame.ts`): text on the left of the right-aligned table ends the indent sooner.
//
// An edit beside the table or inside it must leave the incremental layout equal to the layout
// of the same bytes opened again, the caret must follow the wrapped text, and undo must give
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
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const WORDS = Array.from({ length: 80 }, (_, index) => `word${index % 10}`).join(' ');
/** A 100pt table at the right margin, 9pt from text, with the given indent in twips. */
const body = (indent: number) =>
  '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
  'w:horzAnchor="margin" w:tblpXSpec="right" w:tblpY="1"/><w:tblW w:w="2000" w:type="dxa"/>' +
  `<w:tblInd w:w="${indent}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  '<w:tr><w:trPr><w:trHeight w:val="1200"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>' +
  '<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
  `<w:p><w:r><w:t xml:space="preserve">${WORDS}</w:t></w:r></w:p>` +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

function docx(bodyXml: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${bodyXml}</w:body></w:document>`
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

/** Every line of the document as `[text, x, y, width]`, rounded to a thousandth of a point. */
const placed = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).map(
    (line) =>
      [
        line.spans.map((span) => span.text).join(''),
        Math.round(line.box.x * 1000),
        Math.round(line.box.y * 1000),
        Math.round(line.box.width * 1000),
      ] as const
  );

/** The paragraph ids in document order: the cell paragraph, then the wrapped paragraph. */
const ids = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds();

/** Where the visible text of the first line of the wrapped paragraph ends, in page points. */
function firstWrappedLineEnd(editor: DocxEditorInstance): number {
  const layout = editor.surface!.layout();
  const line = linesOf(layout).find((candidate) => candidate.spans[0]?.text.startsWith('word0'))!;
  const last = line.spans.filter((span) => span.text.trim() !== '').at(-1)!;
  const caret = caretAt(layout, {
    paragraphId: ids(editor)[1]!,
    offset: last.range.start + last.text.trimEnd().length,
  })!;
  expect(caret.lineId).toBe(line.id);
  return caret.x;
}

function typeAt(editor: DocxEditorInstance, paragraph: number, offset: number, text: string) {
  const surface = editor.surface!;
  const position = { paragraphId: ids(editor)[paragraph]!, offset };
  surface.setSelection({ anchor: position, head: position });
  surface.type(text);
}

describe('a floating table with a table indent in a live session', () => {
  test('the caret at the end of a wrapped line stops the indent sooner', () => {
    const plain = firstWrappedLineEnd(mount(docx(body(0))));
    const indented = firstWrappedLineEnd(mount(docx(body(400))));
    // The band starts 9pt before the 100pt table, and 20pt sooner with the indent.
    expect(plain).toBeLessThanOrEqual(72 + 359 + 0.001);
    expect(indented).toBeLessThanOrEqual(72 + 339 + 0.001);
    expect(plain - indented).toBeGreaterThan(0);
  });

  for (const [name, paragraph, offset] of [
    ['beside the table', 1, 6],
    ['inside the table', 0, 2],
  ] as const) {
    test(`typing ${name} equals the same bytes opened again, and undo restores it`, async () => {
      const editor = mount(docx(body(400)));
      const original = placed(editor);
      typeAt(editor, paragraph, offset, 'xy ');
      const incremental = placed(editor);
      expect(incremental).not.toEqual(original);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(incremental).toEqual(placed(reopened));
      expect(firstWrappedLineEnd(editor)).toBeLessThanOrEqual(72 + 339 + 0.001);
      // The caret after the typed text sits on its line.
      const caret = caretAt(editor.surface!.layout(), {
        paragraphId: ids(editor)[paragraph]!,
        offset: offset + 3,
      })!;
      expect(Number.isFinite(caret.x)).toBe(true);
      editor.surface!.undo();
      expect(placed(editor)).toEqual(original);
    });
  }
});
