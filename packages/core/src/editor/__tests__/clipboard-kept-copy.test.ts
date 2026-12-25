// A cut deletes what it copied, so a copy over the clipboard's size budget must lose nothing.
// The page keeps the whole copy, and the clipboard holds only a name of it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import { classicBarChartSpace } from '../../store/__tests__/chartex-fixture.ts';
import {
  docBytes,
  para,
  relationshipsXml,
  text,
} from '../../store/__tests__/clipboard-round-trip-fixture.ts';
import { MAX_FRAGMENT_DECODED_BYTES } from '../../store/store/tree-package-fragment.ts';
import { forgetOwnCopies } from '../../store/store/clipboard-own-fragment.ts';
import { MAX_COPY_FRAGMENT_BYTES } from '../clipboard-copy-payload.ts';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  forgetOwnCopies();
  document.body.replaceChildren();
});

function open(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes });
  editors.push(editor);
  return editor;
}

/** Bytes that do not compress, `size` of them. */
function noise(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let seed = 1;
  for (let i = 0; i < size; i += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    bytes[i] = seed >>> 16;
  }
  return bytes;
}

const WORKBOOK = zipSync(
  { 'xl/workbook.xml': noise(MAX_FRAGMENT_DECODED_BYTES + 1024) },
  { level: 0 }
);
const CHART =
  '<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="C"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
  '<c:chart r:id="rChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
const source = (): Uint8Array =>
  docBytes({
    body: para(text('Before')) + para(CHART) + para(text('After')),
    rels: [['rChart', 'chart', 'charts/chart1.xml']],
    files: {
      'word/charts/chart1.xml': classicBarChartSpace().replace(
        '</c:chartSpace>',
        '<c:externalData r:id="rBook"/></c:chartSpace>'
      ),
      'word/charts/_rels/chart1.xml.rels': relationshipsXml([
        ['rBook', 'package', '../embeddings/book.xlsx'],
      ]),
      'word/embeddings/book.xlsx': WORKBOOK,
    },
    types: {
      '/word/charts/chart1.xml':
        'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
      '/word/embeddings/book.xlsx':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
  });

/** The sizes of the workbooks that the saved document holds and a chart names. */
async function workbooks(editor: DocxEditorInstance): Promise<number[]> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  return Object.entries(files)
    .filter(([name]) => name.startsWith('word/embeddings/'))
    .map(([, bytes]) => bytes.byteLength);
}

const charts = (editor: DocxEditorInstance): number =>
  JSON.stringify(editor.surface!.session.part().root).split('"localName":"chart"').length - 1;

/** Cut the whole document, with no refusal. */
function cutAll(editor: DocxEditorInstance): { text: string; html: string } {
  expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);
  const { text, html } = editor.surface!.copyFlavours();
  editor.surface!.deleteBackward();
  expect(editor.snapshot().lastRejection).toBeNull();
  expect(charts(editor)).toBe(0);
  return { text, html: html! };
}

test('a cut chart with a workbook over the budget pastes back whole in the same page', async () => {
  const editor = open(source());
  const cut = cutAll(editor);
  expect(cut.html.length).toBeLessThan(MAX_COPY_FRAGMENT_BYTES);
  expect(editor.exec({ type: 'paste', ...cut }).ok).toBe(true);
  expect(charts(editor)).toBe(1);
  expect(await workbooks(editor)).toContain(WORKBOOK.byteLength);
}, 60_000);

test('another page still gets the text and the chart, and nothing refuses', () => {
  const cut = cutAll(open(source()));
  forgetOwnCopies();
  const other = open(docBytes({ body: para('') }));
  expect(other.exec({ type: 'paste', ...cut }).ok).toBe(true);
  expect(other.snapshot().lastRejection).toBeNull();
  expect(charts(other)).toBe(1);
}, 60_000);

test('a name that this page does not know pastes the text with no refusal', () => {
  const editor = open(docBytes({ body: para(text('One')) + para(text('Two')) }));
  editor.exec({ type: 'selectAll' });
  const { text: plain, html } = editor.surface!.copyFlavours();
  // What the clipboard holds when even the lean copy is over the budget: 32 random bytes.
  const name = btoa(String.fromCharCode(...noise(32)));
  const named = html!.replace(/(data-docx-fragment=")[^"]*"/, `$1${name}"`);
  expect(named).not.toBe(html!);
  const other = open(docBytes({ body: para('') }));
  expect(other.exec({ type: 'paste', text: plain, html: named }).ok).toBe(true);
  expect(other.snapshot().lastRejection).toBeNull();
  const landed = JSON.stringify(other.surface!.session.part().root);
  expect(landed).toContain('One');
  expect(landed).toContain('Two');
});

test('a selected chart over the clipboard limit fills two cells in the same tab', async () => {
  const editor = open(source());
  expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);
  const surface = editor.surface!;
  const drawing = surface
    .layout()
    .pages[0]!.fragments.flatMap((fragment) =>
      'lines' in fragment ? fragment.lines.flatMap((line) => line.drawings ?? []) : []
    )[0]!;
  expect(surface.selectDrawing(drawing.drawingNodeId, surface.session.paragraphIds()[1]!)).toBe(
    true
  );
  const copy = surface.copyFlavours();
  expect(copy.chartDrawingNodeId).toBe(drawing.drawingNodeId);
  const cell = '<w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>';
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>' +
    cell +
    cell +
    '</w:tr></w:tbl><w:p/>';
  const target = open(docBytes({ body }));
  expect(target.exec({ type: 'selectAll' }).ok).toBe(true);
  selectCellRectangle(target.surface!, { row: 0, column: 0 }, { row: 0, column: 1 });
  expect(target.surface!.pasteRich(copy.text, copy.html)).toBe(true);
  expect(charts(target)).toBe(2);
  expect(await workbooks(target)).toEqual([WORKBOOK.byteLength, WORKBOOK.byteLength]);
  // An expired fragment must not overwrite the chart cells with the label.
  forgetOwnCopies();
  selectCellRectangle(target.surface!, { row: 0, column: 0 }, { row: 0, column: 1 });
  const before = target.surface!.session.part().root;
  const cells = target.surface!.state().cellSelection;
  expect(target.surface!.pasteRich(copy.text, copy.html)).toBe(false);
  expect(target.surface!.session.part().root).toBe(before);
  expect(target.surface!.state().cellSelection).toEqual(cells);
}, 60000);
