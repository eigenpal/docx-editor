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
/** A 100pt table at a margin, 9pt from text, with the given indent in twips. */
const body = (indent: number, xSpec: 'left' | 'right' = 'right') => table(indent, xSpec) + TEXT;

const table = (indent: number, xSpec: 'left' | 'right') =>
  '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
  `w:horzAnchor="margin" w:tblpXSpec="${xSpec}" w:tblpY="1"/><w:tblW w:w="2000" w:type="dxa"/>` +
  `<w:tblInd w:w="${indent}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  '<w:tr><w:trPr><w:trHeight w:val="1200"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>' +
  '<w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';

const TEXT =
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

/** Where the visible text of the first line of the wrapped paragraph ends, from the text edge. */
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

/** The caret at an offset of the cell paragraph (0) or the wrapped paragraph (1). */
function caretOf(editor: DocxEditorInstance, paragraph: number, offset: number) {
  const caret = caretAt(editor.surface!.layout(), {
    paragraphId: ids(editor)[paragraph]!,
    offset,
  })!;
  return { x: caret.x, y: caret.y, lineId: caret.lineId };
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
    expect(plain).toBeLessThanOrEqual(359 + 0.001);
    expect(plain).toBeGreaterThan(339);
    expect(indented).toBeLessThanOrEqual(339 + 0.001);
  });

  for (const xSpec of ['right', 'left'] as const)
    for (const [name, paragraph, offset] of [
      ['beside the table', 1, 6],
      ['inside the table', 0, 2],
    ] as const) {
      test(`typing ${name} at the ${xSpec} margin equals the same bytes opened again, and undo restores it`, async () => {
        const editor = mount(docx(body(400, xSpec)));
        const original = placed(editor);
        const before = caretOf(editor, paragraph, offset);
        typeAt(editor, paragraph, offset, 'xy ');
        const incremental = placed(editor);
        expect(incremental).not.toEqual(original);
        const reopened = mount(new Uint8Array(await editor.save()));
        expect(incremental).toEqual(placed(reopened));
        // The caret after the typed text sits on the same line, after where it was typed, and
        // where the reopened document puts it.
        const caret = caretOf(editor, paragraph, offset + 3);
        expect(caret.y).toBe(before.y);
        expect(caret.x).toBeGreaterThan(before.x);
        expect([caret.x, caret.y]).toEqual(
          (({ x, y }) => [x, y])(caretOf(reopened, paragraph, offset + 3))
        );
        editor.surface!.undo();
        expect(placed(editor)).toEqual(original);
        expect(caretOf(editor, paragraph, offset)).toEqual(before);
      });
    }

  test('the caret in a left-aligned table, and in the text beside it, moves by the indent', () => {
    const plain = mount(docx(body(0, 'left')));
    const indented = mount(docx(body(400, 'left')));
    for (const paragraph of [0, 1]) {
      const from = caretOf(plain, paragraph, 2);
      const to = caretOf(indented, paragraph, 2);
      expect(to.x).toBeCloseTo(from.x + 20, 6);
      expect(to.y).toBe(from.y);
    }
  });

  test('typing in the first table of a stack keeps the later table in its frame', async () => {
    // Two tables in a row with the same position stack as one table, and the frame of the
    // stack holds the indent of the first table. An edit replaces the first table's node.
    const editor = mount(docx(table(400, 'left') + table(0, 'left') + TEXT));
    const lefts = () =>
      editor
        .surface!.layout()
        .pages[0]!.fragments.filter((block) => block.kind === 'table')
        .map((block) => Math.round(block.box.x * 1000) / 1000);
    expect(lefts()).toEqual([20, 20]);
    const original = placed(editor);
    for (const paragraph of [0, 1, 2]) {
      typeAt(editor, paragraph, 2, 'xy');
      expect(lefts()).toEqual([20, 20]);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(placed(editor)).toEqual(placed(reopened));
    }
    for (let count = 0; count < 3; count++) editor.surface!.undo();
    expect(placed(editor)).toEqual(original);
  });

  test('text that a negative indent lets into the table keeps one caret per position', async () => {
    // The frame is as narrow as it can be, so the wrapped line ends inside the 100pt grid.
    const editor = mount(docx(body(-2000)));
    const end = firstWrappedLineEnd(editor);
    // The table starts 368pt after the text edge.
    expect(end).toBeGreaterThan(368);
    const layout = editor.surface!.layout();
    const line = linesOf(layout).find((candidate) => candidate.spans[0]?.text.startsWith('word0'))!;
    const last = line.spans.filter((span) => span.text.trim() !== '').at(-1)!;
    // Each position of the last word, which lies under the table, has its own caret on the line.
    const xs = Array.from({ length: last.text.trimEnd().length + 1 }, (_, index) => {
      const caret = caretOf(editor, 1, last.range.start + index);
      expect(caret.lineId).toBe(line.id);
      return caret.x;
    });
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(new Set(xs).size).toBe(xs.length);
    // After typing there, the layout equals the layout of the saved bytes opened again.
    typeAt(editor, 1, last.range.start, 'xy');
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
  });
});
