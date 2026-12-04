// Delete at the end of a paragraph that a table follows joins the paragraph into the table's
// first cell (`tbl`, ECMA-376 Part 1 §17.4.37; `tc`, §17.4.65). The cell paragraph keeps its own
// properties (`pPr`, §17.3.1.26); an empty paragraph only goes. A section break on the paragraph
// (`sectPr`, §17.6.18) goes with its mark, and its content joins the following section.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { stubReviewModule } from './review-test-module.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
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
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const PORTRAIT =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgNumType w:start="1"/><w:cols w:space="720"/>';
const LANDSCAPE =
  '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgNumType w:start="5"/><w:cols w:num="2" w:space="720"/>';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const marked = (text: string, sect = PORTRAIT) =>
  `<w:p><w:pPr><w:sectPr>${sect}</w:sectPr></w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;

const containers = new WeakMap<DocxEditorInstance, HTMLElement>();

function mount(body: string, mode: 'edit' | 'suggesting' = 'edit'): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: docx(body),
    mode,
    author: 'Ada Lovelace',
    // Without a review module the editor opens in editing mode, and suggesting is never tested.
    ...(mode === 'suggesting' ? { modules: [stubReviewModule()] } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  containers.set(editor, container);
  if (mode === 'suggesting' && editor.getEditingMode() !== 'suggesting') {
    throw new Error(`expected suggesting, got ${editor.getEditingMode()}`);
  }
  return editor;
}

const ids = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds();
const texts = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');
function caret(editor: DocxEditorInstance, index: number, offset: number | 'end'): void {
  const id = ids(editor)[index]!;
  const at = offset === 'end' ? texts(editor)[index]!.length : offset;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: at },
    head: { paragraphId: id, offset: at },
  });
}

const body = (editor: DocxEditorInstance) =>
  serializeOoxmlPart(editor.surface!.session.part())
    .replace(/ w14:\w+="[^"]*"/g, '')
    .replace(/[\s\S]*<w:body>/, '')
    .replace(/<\/w:body>[\s\S]*/, '');
const sectionCount = (editor: DocxEditorInstance) => body(editor).split('<w:sectPr').length - 1;
const grid = '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const cell = (inner: string) => `<w:tc>${inner}</w:tc>`;
const table = (first = p('T1')) =>
  `<w:tbl>${grid}<w:tr>${cell(first)}${cell(p('T2'))}</w:tr></w:tbl>`;
const deleteAtEnd = (editor: DocxEditorInstance, index: number) => {
  caret(editor, index, 'end');
  editor.surface!.deleteForward();
};

describe('Delete at the end of a paragraph before a table', () => {
  test('joins a plain paragraph into the first cell', () => {
    const editor = mount(p('S1a') + p('Plain') + table() + p('S2b'));
    deleteAtEnd(editor, 1);
    expect(texts(editor)).toEqual(['S1a', 'PlainT1', 'T2', 'S2b']);
    expect(body(editor)).toContain('<w:tc><w:p><w:r><w:t>Plain</w:t></w:r><w:r><w:t>T1</w:t>');
    const head = editor.surface!.state().selection.head;
    expect(head).toEqual({ paragraphId: ids(editor)[1]!, offset: 5 });
  });

  test('keeps the cell paragraph properties and the moved run formatting', () => {
    const styled =
      '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r></w:p>';
    const cellParagraph =
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>T1</w:t></w:r></w:p>';
    const editor = mount(p('S1a') + styled + table(cellParagraph) + p('S2b'));
    deleteAtEnd(editor, 1);
    expect(body(editor)).toContain(
      '<w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t>T1</w:t>'
    );
    expect(body(editor)).not.toContain('w:val="right"');
  });

  test('removes an empty paragraph', () => {
    const editor = mount(p('S1a') + '<w:p/>' + table() + p('S2b'));
    deleteAtEnd(editor, 1);
    expect(texts(editor)).toEqual(['S1a', 'T1', 'T2', 'S2b']);
    const head = editor.surface!.state().selection.head;
    expect(head).toEqual({ paragraphId: ids(editor)[1]!, offset: 0 });
  });

  test('removes a section break and joins its content into the following section', () => {
    const editor = mount(
      p('S1a') + marked('S1end') + table() + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`
    );
    deleteAtEnd(editor, 1);
    expect(sectionCount(editor)).toBe(1);
    expect(texts(editor)).toEqual(['S1a', 'S1endT1', 'T2', 'S2b']);
    expect(body(editor)).toContain('w:orient="landscape"');
  });

  test('removes an empty paragraph that carries a section break', () => {
    const editor = mount(
      p('S1a') + marked('') + table() + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`
    );
    deleteAtEnd(editor, 1);
    expect(sectionCount(editor)).toBe(1);
    expect(texts(editor)).toEqual(['S1a', 'T1', 'T2', 'S2b']);
  });

  test('joins into a nested table inside a cell', () => {
    const outer = `<w:tbl>${grid}<w:tr>${cell(p('Lead') + table() + p(''))}${cell(p('X'))}</w:tr></w:tbl>`;
    const editor = mount(p('S1a') + outer + p('S2b'));
    deleteAtEnd(editor, 1);
    expect(texts(editor)).toEqual(['S1a', 'LeadT1', 'T2', '', 'X', 'S2b']);
  });

  test('does nothing when the first cell starts with a nested table', () => {
    const editor = mount(p('S1a') + p('Plain') + table(table() + '<w:p/>') + p('S2b'));
    const before = body(editor);
    deleteAtEnd(editor, 1);
    expect(body(editor)).toBe(before);
  });

  test('undo restores the paragraph and redo joins it again', () => {
    const editor = mount(
      p('S1a') + marked('S1end') + table() + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`
    );
    const before = body(editor);
    deleteAtEnd(editor, 1);
    const after = body(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(body(editor)).toBe(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(body(editor)).toBe(after);
  });

  test('the joined content survives save and reopen', async () => {
    const editor = mount(p('S1a') + p('Plain') + table() + p('S2b'));
    deleteAtEnd(editor, 1);
    const saved = new Uint8Array(await editor.save());
    const container = document.createElement('div');
    const reopened = createDocxEditor({ container, document: saved });
    expect(texts(reopened)).toEqual(['S1a', 'PlainT1', 'T2', 'S2b']);
  });

  test('suggesting mode leaves the document and the caret as they are, with no message', async () => {
    const editor = mount(p('S1a') + p('Plain') + table() + p('S2b'), 'suggesting');
    const before = body(editor);
    // The live region exists only in a container that is in the document.
    const container = containers.get(editor)!;
    document.body.append(container);
    caret(editor, 1, 'end');
    const pages = container.querySelector<HTMLElement>('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(body(editor)).toBe(before);
    expect(editor.surface!.state().lastRejection).toBeNull();
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[1]!,
      offset: 5,
    });
    expect(container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent ?? '').toBe('');
    container.remove();
  });

  test('suggesting mode moves the caret from an empty paragraph into the first cell', () => {
    const editor = mount(p('S1a') + '<w:p/>' + table() + p('S2b'), 'suggesting');
    const before = body(editor);
    deleteAtEnd(editor, 1);
    expect(body(editor)).toBe(before);
    expect(editor.surface!.state().lastRejection).toBeNull();
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[2]!,
      offset: 0,
    });
  });

  test('suggesting mode leaves a paragraph with a section break before a table as it is', () => {
    const editor = mount(p('S1a') + marked('Mid') + table() + p('S2b'), 'suggesting');
    const before = body(editor);
    deleteAtEnd(editor, 1);
    expect(body(editor)).toBe(before);
    expect(editor.surface!.state().lastRejection).toBeNull();
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[1]!,
      offset: 3,
    });
  });

  test('suggesting mode moves the caret from an empty section break paragraph into the table', () => {
    const editor = mount(p('S1a') + marked('') + table() + p('S2b'), 'suggesting');
    const before = body(editor);
    deleteAtEnd(editor, 1);
    expect(body(editor)).toBe(before);
    expect(sectionCount(editor)).toBe(1);
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[2]!,
      offset: 0,
    });
  });

  test('Backspace at the start of the first cell keeps a plain paragraph before the table', () => {
    const editor = mount(p('S1a') + p('Plain') + table() + p('S2b'));
    const before = body(editor);
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(body(editor)).toBe(before);
  });
});

// Backspace never removes a section break (`sectPr`, §17.6.18). At the start of the first cell of
// a table after the break, it acts on the content in front of the break and the caret leaves the
// table, as Backspace after the break in front of a paragraph does (`sectionBreakBackspace`).
describe('Backspace at the start of the first cell after a section break', () => {
  const twoSections = (mark: string) =>
    mount(p('S1a') + mark + table() + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`);

  test('deletes the character before the break and keeps the break', () => {
    const editor = twoSections(marked('S1end'));
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(texts(editor)).toEqual(['S1a', 'S1en', 'T1', 'T2', 'S2b']);
    expect(sectionCount(editor)).toBe(2);
    const head = editor.surface!.state().selection.head;
    expect(head).toEqual({ paragraphId: ids(editor)[1]!, offset: 4 });
  });

  test('an empty paragraph that holds the break joins the paragraph before it', () => {
    const editor = twoSections(marked(''));
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(texts(editor)).toEqual(['S1a', 'T1', 'T2', 'S2b']);
    expect(sectionCount(editor)).toBe(2);
    expect(body(editor)).toMatch(/<w:p><w:pPr><w:sectPr>.*<\/w:pPr><w:r><w:t>S1a<\/w:t>/);
  });

  test('one undo step restores the deleted character', () => {
    const editor = twoSections(marked('S1end'));
    const before = body(editor);
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(body(editor)).toBe(before);
  });

  test('suggesting mode proposes the deletion of the character before the break', () => {
    const editor = mount(
      p('S1a') + marked('S1end') + table() + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`,
      'suggesting'
    );
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(body(editor)).toContain('<w:delText>d</w:delText>');
    expect(sectionCount(editor)).toBe(2);
    expect(editor.surface!.state().lastRejection).toBeNull();
  });
});

// A paragraph between two tables: Delete joins it into the second table, and the two tables
// become one when they have the same grid (`tblGrid`, §17.4.48) and properties (`tblPr`, §17.4.59).
describe('Delete at the end of a paragraph between two tables', () => {
  const rows = (prefix: string) =>
    `<w:tr>${cell(p(`${prefix}1`))}${cell(p(`${prefix}2`))}</w:tr>` +
    `<w:tr>${cell(p(`${prefix}3`))}${cell(p(`${prefix}4`))}</w:tr>`;
  const BORDERS =
    '<w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tblBorders></w:tblPr>';
  const tableOf = (prefix: string, props = BORDERS, gridXml = grid) =>
    `<w:tbl>${props}${gridXml}${rows(prefix)}</w:tbl>`;
  const tableCount = (editor: DocxEditorInstance) => body(editor).split('<w:tbl>').length - 1;

  test('joins the paragraph into the second table and merges the two tables', () => {
    const editor = mount(p('Before') + tableOf('A') + p('Mid') + tableOf('C') + p('After'));
    deleteAtEnd(editor, 5);
    expect(texts(editor)).toEqual([
      'Before',
      'A1',
      'A2',
      'A3',
      'A4',
      'MidC1',
      'C2',
      'C3',
      'C4',
      'After',
    ]);
    expect(tableCount(editor)).toBe(1);
    expect(body(editor).split('<w:tr>').length - 1).toBe(4);
    expect(body(editor).split('<w:tblPr>').length - 1).toBe(1);
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[5]!,
      offset: 3,
    });
  });

  test('an empty paragraph goes, and the caret lands in the first cell of the moved rows', () => {
    const editor = mount(p('Before') + tableOf('A') + '<w:p/>' + tableOf('C') + p('After'));
    deleteAtEnd(editor, 5);
    expect(tableCount(editor)).toBe(1);
    expect(texts(editor)).toEqual([
      'Before',
      'A1',
      'A2',
      'A3',
      'A4',
      'C1',
      'C2',
      'C3',
      'C4',
      'After',
    ]);
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[5]!,
      offset: 0,
    });
  });

  test('undo restores two tables, redo merges them again, and the merge survives reopen', async () => {
    const editor = mount(p('Before') + tableOf('A') + p('Mid') + tableOf('C') + p('After'));
    const before = body(editor);
    deleteAtEnd(editor, 5);
    const after = body(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(body(editor)).toBe(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(body(editor)).toBe(after);
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await editor.save()),
    });
    expect(body(reopened).split('<w:tbl>').length - 1).toBe(1);
    expect(texts(reopened)).toEqual(texts(editor));
  });

  // One grid keeps the column positions of both tables (`gridBefore` §17.4.15, `gridAfter`
  // §17.4.14, `gridSpan` §17.4.17); the second table's own properties become row exceptions
  // (`tblPrEx`, §17.4.60).
  const gridOf = (editor: DocxEditorInstance) =>
    [...body(editor).matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map((match) => Number(match[1]));
  const rowXml = (editor: DocxEditorInstance) =>
    [...body(editor).matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g)].map((match) =>
      match[1]!.replace(/<w:p>[\s\S]*?<\/w:p>/g, '')
    );
  const gridCols = (...widths: number[]) =>
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const threeColumnRows =
    `<w:tr>${cell(p('C1'))}${cell(p('C2'))}${cell(p('C5'))}</w:tr>` +
    `<w:tr>${cell(p('C3'))}${cell(p('C4'))}${cell(p('C6'))}</w:tr>`;

  test('tables with a different column count merge on one grid', () => {
    const second = `<w:tbl>${BORDERS}${gridCols(2000, 2000, 2000)}${threeColumnRows}</w:tbl>`;
    const editor = mount(p('Before') + tableOf('A') + p('Mid') + second + p('After'));
    deleteAtEnd(editor, 5);
    expect(tableCount(editor)).toBe(1);
    expect(gridOf(editor)).toEqual([2000, 2000, 2000]);
    const rows = rowXml(editor);
    expect(rows[0]).toContain(
      '<w:trPr><w:gridAfter w:val="1"/><w:wAfter w:type="dxa" w:w="2000"/></w:trPr>'
    );
    expect(rows[2]).not.toContain('<w:trPr>');
    expect(texts(editor)).toContain('MidC1');
  });

  test('tables with different column widths merge on the union of their column edges', () => {
    const editor = mount(
      p('Before') +
        tableOf('A') +
        p('Mid') +
        tableOf('C', BORDERS, gridCols(3000, 3000)) +
        p('After')
    );
    deleteAtEnd(editor, 5);
    expect(tableCount(editor)).toBe(1);
    expect(gridOf(editor)).toEqual([2000, 1000, 1000, 2000]);
    const rows = rowXml(editor);
    expect(rows[0]).toContain('<w:gridAfter w:val="1"/><w:wAfter w:type="dxa" w:w="2000"/>');
    expect(rows[0]!.split('<w:gridSpan w:val="2"/>').length - 1).toBe(1);
    expect(rows[2]!.split('<w:gridSpan w:val="2"/>').length - 1).toBe(2);
    expect(rows[2]).not.toContain('<w:trPr>');
  });

  test('an indented second table starts its rows after grid columns of its indent', () => {
    const indented =
      '<w:tblPr><w:tblInd w:type="dxa" w:w="500"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tblBorders></w:tblPr>';
    const editor = mount(
      p('Before') + tableOf('A') + p('Mid') + tableOf('C', indented) + p('After')
    );
    deleteAtEnd(editor, 5);
    expect(gridOf(editor)).toEqual([500, 1500, 500, 1500, 500]);
    const rows = rowXml(editor);
    expect(rows[0]).toContain('<w:gridAfter w:val="1"/><w:wAfter w:type="dxa" w:w="500"/>');
    expect(rows[3]).toContain('<w:gridBefore w:val="1"/><w:wBefore w:type="dxa" w:w="500"/>');
    // The indent is a grid column now, not a row exception.
    expect(rows[3]).not.toContain('<w:tblPrEx>');
  });

  test('properties of the second table become row exceptions on its rows', () => {
    const centered = '<w:tblPr><w:jc w:val="center"/></w:tblPr>';
    const editor = mount(
      p('Before') + tableOf('A') + p('Mid') + tableOf('C', centered) + p('After')
    );
    deleteAtEnd(editor, 5);
    expect(tableCount(editor)).toBe(1);
    const rows = rowXml(editor);
    expect(rows[0]).not.toContain('<w:tblPrEx>');
    for (const row of rows.slice(2)) {
      expect(row).toContain('<w:tblPrEx><w:jc w:val="center"/><w:tblBorders>');
      expect(row).toContain('<w:top w:color="auto" w:space="0" w:sz="0" w:val="none"/>');
      expect(row).toContain('<w:trPr><w:jc w:val="center"/></w:trPr>');
    }
  });

  test('a merged cell keeps its rows and spans the new columns between its edges', () => {
    const spanned =
      `<w:tbl>${BORDERS}${gridCols(1500, 1500, 1500)}` +
      `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>${p('C1')}</w:tc>${cell(p('E1'))}</w:tr>` +
      `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>${cell(p('E2'))}</w:tr></w:tbl>`;
    const editor = mount(p('Before') + tableOf('A') + p('Mid') + spanned + p('After'));
    deleteAtEnd(editor, 5);
    // The 1500 edge is inside the merged cell in every row, so it is not a column edge.
    expect(gridOf(editor)).toEqual([2000, 1000, 1000, 500]);
    const rows = rowXml(editor);
    expect(rows[2]).toContain('<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>');
    expect(rows[3]).toContain('<w:gridSpan w:val="2"/><w:vMerge/>');
  });

  test('tables with different table styles stay apart', () => {
    const styled = (id: string) => `<w:tblPr><w:tblStyle w:val="${id}"/></w:tblPr>`;
    const editor = mount(
      p('Before') +
        tableOf('A', styled('One')) +
        p('Mid') +
        tableOf('C', styled('Two')) +
        p('After')
    );
    deleteAtEnd(editor, 5);
    expect(texts(editor)).toContain('MidC1');
    expect(tableCount(editor)).toBe(2);
  });

  test('tables stay apart when the second table leaves a property to their shared style', () => {
    const own = `<w:tblPr><w:tblStyle w:val="One"/>${BORDERS.slice('<w:tblPr>'.length, -'</w:tblPr>'.length)}</w:tblPr>`;
    const styleOnly = '<w:tblPr><w:tblStyle w:val="One"/></w:tblPr>';
    const editor = mount(
      p('Before') +
        tableOf('A', own) +
        p('Mid') +
        tableOf('C', styleOnly, gridCols(3000, 3000)) +
        p('After')
    );
    deleteAtEnd(editor, 5);
    expect(texts(editor)).toContain('MidC1');
    expect(tableCount(editor)).toBe(2);
  });

  test('undo restores both tables after a merge on a new grid, and the merge survives reopen', async () => {
    const editor = mount(
      p('Before') +
        tableOf('A') +
        p('Mid') +
        tableOf('C', BORDERS, gridCols(3000, 3000)) +
        p('After')
    );
    const before = body(editor);
    deleteAtEnd(editor, 5);
    const after = body(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(body(editor)).toBe(before);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(body(editor)).toBe(after);
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await editor.save()),
    });
    expect(gridOf(reopened)).toEqual([2000, 1000, 1000, 2000]);
    expect(texts(reopened)).toEqual(texts(editor));
  });

  test('suggesting mode leaves both tables and moves the caret from an empty paragraph', () => {
    const editor = mount(
      p('Before') + tableOf('A') + '<w:p/>' + tableOf('C') + p('After'),
      'suggesting'
    );
    const before = body(editor);
    deleteAtEnd(editor, 5);
    expect(body(editor)).toBe(before);
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[6]!,
      offset: 0,
    });
  });
});
