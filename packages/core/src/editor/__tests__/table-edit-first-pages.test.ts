// An edit in a long AutoFit table (`w:tblLayout`, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52)
// can move the column widths of every page. The pages near the screen must show the new widths
// first, with the previous pages around them, and the background pass must end on the layout of
// the saved document opened again.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { BlockFragmentRecord, PageRecord } from '../../layout/semantic-records.ts';
import { tableEditPreviewTestRecorder } from '../../layout/table-edit-preview.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { testViewportHost } from './large-surface-cleanup.ts';

const ROWS = 420;
const EDITED = 300;
const p = (text: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/></w:pPr>' +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tr = (cells: readonly string[]) =>
  `<w:tr>${cells.map((text) => `<w:tc>${p(text)}</w:tc>`).join('')}</w:tr>`;
const PAGE =
  '<w:sectPr><w:pgSz w:w="7000" w:h="4200"/><w:pgMar w:top="400" w:bottom="400" ' +
  'w:left="400" w:right="400" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';

/** A table of short cells. `cells` replaces the text of one row. */
function tableDocx(cells: (row: number) => readonly string[], tblPr = ''): Uint8Array {
  const rows = Array.from({ length: ROWS }, (_, row) => tr(cells(row)));
  return docx(
    `${p('Before')}<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="900"/>` +
      `<w:gridCol w:w="900"/><w:gridCol w:w="900"/></w:tblGrid>${rows.join('')}</w:tbl>` +
      `${p('After')}${PAGE}`
  );
}
const short = (row: number) => [`a${row}`, `b${row}`, `c${row}`];

const open: (() => void)[] = [];
let restore: () => void = () => undefined;
beforeEach(() => {
  restore = setDeferredLayoutForTest(null, 0);
});
afterEach(() => {
  for (const close of open.splice(0)) close();
  restore();
});

function mount(bytes: Uint8Array) {
  const { scroller, container } = testViewportHost();
  document.body.append(scroller);
  const opened = mountPaginatedSurface(container, bytes);
  if (!opened.ok) throw new Error(opened.reason);
  const { surface } = opened;
  open.push(() => {
    surface.destroy();
    scroller.remove();
  });
  return { surface, container, scroller };
}

function geometry(page: PageRecord): string {
  const block = (item: BlockFragmentRecord): unknown =>
    item.kind === 'table'
      ? [
          item.box,
          item.columnEdges,
          item.rows.map((row) => [
            row.box,
            row.isContinuation,
            row.hasContinuation,
            row.cells.map((cell) => [cell.box, cell.borders, cell.blocks.map(block)]),
          ]),
        ]
      : item.lines.map((line) => [line.box, line.spans.map((span) => [span.text, span.box])]);
  return JSON.stringify(page.fragments.map(block));
}
const pagesOf = (surface: PaginatedSurface) => surface.layout().pages.map(geometry);
const cold = (surface: PaginatedSurface) => pagesOf(mount(surface.session.save()).surface);

function cellParagraph(surface: PaginatedSurface, text: string): { id: string; page: number } {
  for (const [page, record] of surface.layout().pages.entries())
    for (const fragment of record.fragments)
      if (fragment.kind === 'table')
        for (const row of fragment.rows)
          for (const cell of row.cells)
            for (const block of cell.blocks)
              if (
                block.kind === 'paragraph' &&
                block.lines.some((line) => line.spans.map((span) => span.text).join('') === text)
              )
                return { id: block.paragraphId, page };
  throw new Error(`no cell shows ${text}`);
}

/** Scroll to the page of a cell and put the caret in it. */
function edit(view: ReturnType<typeof mount>, text: string, offset = text.length) {
  const { surface, scroller } = view;
  const at = cellParagraph(surface, text);
  scroller.scrollTop = (surface.layout().pages[at.page]!.box.y * 96) / 72;
  scroller.dispatchEvent(new Event('scroll'));
  const caret = { paragraphId: at.id, offset };
  surface.setSelection({ anchor: caret, head: caret });
  return at;
}

const pending = (container: HTMLElement) => container.hasAttribute('data-docx-layout-pending');
async function settle(container: HTMLElement): Promise<void> {
  const until = Date.now() + 10_000;
  while (pending(container) && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 2));
  expect(pending(container)).toBe(false);
}

test('a letter that moves the column widths shows on the pages near the screen first', async () => {
  const view = mount(tableDocx(short));
  const { surface, container } = view;
  const before = pagesOf(surface);
  expect(before.length).toBeGreaterThan(30);
  const { page } = edit(view, `b${EDITED}`);
  surface.type('wide');
  expect(pending(container)).toBe(true);
  const shown = surface.layout().pages;
  const interim = pagesOf(surface);
  await settle(container);
  const expected = cold(surface);
  expect(pagesOf(surface)).toEqual(expected);
  expect(expected[page]).not.toBe(before[page]!);
  // The page of the edit and its neighbours are final. The pages far away are the old ones.
  for (const near of [page - 1, page, page + 1]) {
    expect(interim[near]).toBe(expected[near]!);
    expect(surface.layout().pages[near]).toBe(shown[near]!);
  }
  expect(interim[0]).toBe(before[0]!);
  expect(interim.at(-1)).toBe(before.at(-1)!);
});

/** The preview shows what the finished pass shows, on the page of the edit and around it. */
function expectNearPages(interim: readonly string[], final: readonly string[], page: number) {
  for (const near of [page - 1, page, page + 1]) expect(interim[near]).toBe(final[near]!);
}

test('a split and a join that move the column widths show the pages near the screen first', async () => {
  const wide = (row: number) => (row === EDITED ? [`a${row}`, 'wide wide', `c${row}`] : short(row));
  const view = mount(tableDocx(wide));
  const { surface, container } = view;
  const before = pagesOf(surface);
  const { page } = edit(view, 'wide wide', 5);
  for (const change of [() => surface.splitParagraph(), () => surface.deleteBackward()]) {
    const recorder = tableEditPreviewTestRecorder();
    change();
    expect(pending(container)).toBe(true);
    const interim = pagesOf(surface);
    await settle(container);
    expect(recorder.previews).toBe(1);
    recorder.dispose();
    const expected = cold(surface);
    expect(pagesOf(surface)).toEqual(expected);
    expectNearPages(interim, expected, page);
  }
  expect(pagesOf(surface)).toEqual(before);
});

test('rows above that change their height move the pages once the pass ends', async () => {
  // Long sentences in two columns share the page width. The long word takes most of it for the
  // first column, so splitting the word changes how many lines the sentences above need.
  const word = 'incomprehensi'.repeat(2);
  const sentence = 'one two three four five six seven eight nine ten eleven twelve';
  const cells = (row: number) => [
    row === EDITED ? word : row % 10 === 0 ? sentence : `a${row}`,
    row % 10 === 5 ? sentence : `b${row}`,
    `c${row}`,
  ];
  const view = mount(tableDocx(cells));
  const { surface, container } = view;
  const { page } = edit(view, word, word.length / 2);
  const recorder = tableEditPreviewTestRecorder();
  surface.splitParagraph();
  const interim = pagesOf(surface);
  await settle(container);
  expect(recorder.previews).toBe(1);
  recorder.dispose();
  const expected = cold(surface);
  expect(pagesOf(surface)).toEqual(expected);
  expect(interim[page]).not.toBe(expected[page]!);
});

test('a newer edit replaces the pass that a preview belongs to', async () => {
  const view = mount(tableDocx(short));
  const { surface, container } = view;
  const before = pagesOf(surface);
  edit(view, `b${EDITED}`);
  surface.type('wide');
  expect(pending(container)).toBe(true);
  surface.splitParagraph();
  expect(pending(container)).toBe(true);
  surface.type('wider still');
  await settle(container);
  expect(pagesOf(surface)).toEqual(cold(surface));
  while (surface.state().canUndo) surface.undo();
  await settle(container);
  expect(pagesOf(surface)).toEqual(before);
});

test('an edit far above the screen ends on the layout of the saved document', async () => {
  const view = mount(tableDocx(short, '<w:tblLayout w:type="autofit"/>'));
  const { surface, container, scroller } = view;
  edit(view, 'b5');
  const last = surface.layout().pages.at(-1)!;
  scroller.scrollTop = (last.box.y * 96) / 72;
  scroller.dispatchEvent(new Event('scroll'));
  surface.type('wide');
  await settle(container);
  expect(pagesOf(surface)).toEqual(cold(surface));
});
