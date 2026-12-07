// Undo and redo keep their change in view (issue #2625). A table edit made without a caret in
// the table (`w:tbl`, ECMA-376 Part 1, 17.4.37), such as a border drag, undoes without a jump
// to the caret on another page. Undo of a table deletion does not scroll to the end of the
// restored table when the table is on screen.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { strToU8, zipSync } from 'fflate';
import { docx } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { wholeTableCellSelection } from '../../layout/semantic-cell-selection.ts';
import { tableColumnDividerResizeTargetFrom } from '../../layout/table-interaction-targets.ts';
import type { TableFragmentRecord } from '../../layout/semantic-records.ts';
import { bodyBlockBands } from '../surface-history-reveal.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const filler = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => p(`paragraph ${from + index}`)).join('');
const tableRow = (index: number) =>
  `<w:tr><w:tc>${p(`left ${index}`)}</w:tc><w:tc>${p(`right ${index}`)}</w:tc></w:tr>`;
const BODY =
  filler(0, 120) +
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  Array.from({ length: 80 }, (_, index) => tableRow(index)).join('') +
  '</w:tbl>' +
  filler(120, 60);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** An editor in a scroll container with stated geometry, as happy-dom reports none. */
function mount(): { editor: DocxEditorInstance; scroller: HTMLElement } {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 1_000_000, configurable: true });
  let scrollTop = 0;
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = next;
    },
    configurable: true,
  });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    scrollTop = options.top ?? 0;
  }) as HTMLElement['scrollTo'];
  const editor = createDocxEditor({ container, document: docx(BODY), author: 'Writer' });
  if (!editor.surface) throw new Error('surface failed to mount');
  cleanups.push(() => {
    editor.destroy();
    scroller.remove();
  });
  return { editor, scroller };
}

const scaleOf = (editor: DocxEditorInstance) => editor.getZoom() * (96 / 72);

function paragraph(editor: DocxEditorInstance, text: string): string {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((candidate) => paragraphTextFromLayout(surface.layout(), candidate) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

function caretAt(editor: DocxEditorInstance, text: string): void {
  const caret = { paragraphId: paragraph(editor, text), offset: 0 };
  editor.surface!.setSelection({ anchor: caret, head: caret });
  editor.focus();
}

/** Scroll so the band of the paragraph `text` is near the top of the view. */
function scrollTo(editor: DocxEditorInstance, scroller: HTMLElement, text: string): number {
  const band = bodyBlockBands(editor.surface!.layout(), paragraph(editor, text)).at(0)!;
  scroller.scrollTop = Math.max(0, Math.round(band.top * scaleOf(editor)) - 100);
  return scroller.scrollTop;
}

function tableFragments(editor: DocxEditorInstance): TableFragmentRecord[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .filter((fragment): fragment is TableFragmentRecord => fragment.kind === 'table');
}

test('undo of a border drag keeps the table in view when the caret is elsewhere', () => {
  const { editor, scroller } = mount();
  caretAt(editor, 'paragraph 0');
  expect(scroller.scrollTop).toBe(0);
  // The view is in the middle of the table, which runs over several pages.
  const fragment = tableFragments(editor)[1]!;
  const row = fragment.rows.find((candidate) => !candidate.isHeaderRepeat)!;
  const text = paragraphTextFromLayout(
    editor.surface!.layout(),
    (row.cells[0]!.blocks[0] as { paragraphId: string }).paragraphId
  );
  const viewTop = scrollTo(editor, scroller, text);
  const target = tableColumnDividerResizeTargetFrom(
    editor.surface!.layout().revision,
    { table: fragment, row, rowIndex: fragment.rows.indexOf(row) },
    row.cells[0]!.gridColumnId!,
    row.cells[1]!.gridColumnId!
  );
  expect(
    editor.exec({
      type: 'commitTableColumnDividerResize',
      target,
      leftWidthTwips: 2000,
      rightWidthTwips: 4000,
    }).ok
  ).toBe(true);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(scroller.scrollTop).toBe(viewTop);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(scroller.scrollTop).toBe(viewTop);
});

test('undo of a table deletion keeps the view where the table starts', () => {
  const { editor, scroller } = mount();
  caretAt(editor, 'left 0');
  const viewTop = scrollTo(editor, scroller, 'left 0');
  const tableId = tableFragments(editor)[0]!.tableId;
  editor.surface!.setCellSelection(wholeTableCellSelection(editor.surface!.layout(), tableId)!);
  expect(editor.exec({ type: 'deleteTable' }).ok).toBe(true);
  scroller.scrollTop = viewTop;
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(tableFragments(editor).length).toBeGreaterThan(1);
  expect(scroller.scrollTop).toBe(viewTop);
});

test('undo still brings an edit on another page into view', () => {
  const { editor, scroller } = mount();
  caretAt(editor, 'paragraph 0');
  editor.surface!.type('x');
  scrollTo(editor, scroller, 'paragraph 150');
  const away = scroller.scrollTop;
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(scroller.scrollTop).toBeLessThan(away);
  expect(scroller.scrollTop).toBeLessThan(600);
});

test('undo of typing far down a long table follows the caret there', () => {
  const { editor, scroller } = mount();
  caretAt(editor, 'left 79');
  editor.surface!.type('x');
  const viewTop = scrollTo(editor, scroller, 'left 0');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  const band = bodyBlockBands(editor.surface!.layout(), paragraph(editor, 'left 79')).at(-1)!;
  const bottom = (band.top + band.height) * scaleOf(editor);
  expect(scroller.scrollTop).toBeGreaterThan(viewTop);
  expect(scroller.scrollTop + 600).toBeGreaterThan(bottom - 200);
});

/** A body table, and a footnote to hold the caret while the table changes. */
function noteAndTableDocx(): Uint8Array {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const body =
    '<w:p><w:r><w:t>alpha</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>' +
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    tableRow(0) +
    '</w:tbl>' +
    p('beta');
  const notes =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
    '<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/><w:t>NOTE</w:t></w:r></w:p></w:footnote>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    'word/footnotes.xml': strToU8(`<w:footnotes xmlns:w="${W}">${notes}</w:footnotes>`),
  });
}

// A table command plans against the active story, so a body table edit from an open note is
// refused; the table caret of the history never crosses into another part.
test('a body table edit from an open note is refused and keeps the note caret', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: noteAndTableDocx(), author: 'Writer' });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const fragment = tableFragments(editor)[0]!;
  const row = fragment.rows[0]!;
  expect(surface.enterNote('footnote:1')).toBe(true);
  const before = (surface as unknown as { state(): { selection: unknown } }).state().selection;
  const target = tableColumnDividerResizeTargetFrom(
    surface.layout().revision,
    { table: fragment, row, rowIndex: 0 },
    row.cells[0]!.gridColumnId!,
    row.cells[1]!.gridColumnId!
  );
  expect(
    editor.exec({
      type: 'commitTableColumnDividerResize',
      target,
      leftWidthTwips: 2000,
      rightWidthTwips: 4000,
    }).ok
  ).toBe(false);
  expect((surface as unknown as { state(): { selection: unknown } }).state().selection).toEqual(
    before
  );
});
