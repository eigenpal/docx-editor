// The table select handle: when it shows, which table it names, and what clicking it selects.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
  type PaginatedSurfaceOptions,
} from '../paginated-surface.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { tableInteractionIndex } from '../../layout/semantic-table-interaction.ts';

const tc = (content: string) => `<w:tc>${content}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const grid = (...widths: number[]) =>
  `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;

const TABLE = `<w:tbl>${grid(3000, 3000)}${tr(tc(p('A1')) + tc(p('B1')))}${tr(tc(p('A2')) + tc(p('B2')))}</w:tbl>`;
const NESTED = `<w:tbl>${grid(4000, 2000)}${tr(
  tc(`<w:tbl>${grid(1500, 1500)}${tr(tc(p('I1')) + tc(p('I2')))}</w:tbl>${p('outer')}`) +
    tc(p('right'))
)}</w:tbl>`;

const mountedContainers: HTMLElement[] = [];
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const container of mountedContainers.splice(0)) container.remove();
});

function mount(body: string | Uint8Array, options: PaginatedSurfaceOptions = {}, scale = 1) {
  const container = document.createElement('div');
  document.body.append(container);
  mountedContainers.push(container);
  const bytes = typeof body === 'string' ? docx(body) : body;
  const result = mountPaginatedSurface(container, bytes, { scale, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const surface = result.surface;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
  });
  const handle = () => container.querySelector<HTMLButtonElement>('.docx-table-select-handle');
  const caretAtText = (text: string) => {
    const paragraphId = surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  };
  return { surface, container, pages, handle, caretAtText };
}

function outerTable(surface: PaginatedSurface) {
  const table = surface.layout().pages[0]!.fragments.find((f) => f.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('no table');
  return table;
}

function moveTo(
  { surface, pages }: { surface: PaginatedSurface; pages: HTMLElement },
  contentX: number,
  contentY: number
): void {
  const page = surface.layout().pages[0]!;
  pages.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: page.contentBox.x + contentX,
      clientY: page.contentBox.y + contentY,
    })
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('table select handle', () => {
  test('shows while the caret is in the table, labelled and placed outside its top-right corner', () => {
    const { surface, handle, caretAtText } = mount(`${p('before')}${TABLE}`);
    caretAtText('before');
    expect(handle()).toBeNull();

    caretAtText('B2');
    const shown = handle()!;
    const table = outerTable(surface);
    const page = surface.layout().pages[0]!;
    expect(shown.dataset.tableId).toBe(table.tableId);
    expect(shown.getAttribute('aria-label')).toBe('Select entire table');
    expect(shown.querySelector('svg path')).not.toBeNull();
    expect(shown.textContent).toBe('');
    expect(shown.title).toBe('Drag to move the table. Select entire table');
    expect(shown.dataset.corner).toBe('right');
    expect(parseFloat(shown.style.left)).toBeCloseTo(
      page.contentBox.x + table.box.x + table.box.width + 2
    );
    expect(parseFloat(shown.style.top)).toBeCloseTo(page.contentBox.y + table.box.y - 18);
  });

  test('keeps the same 2px gap to the table at any zoom', () => {
    const { surface, handle, caretAtText } = mount(TABLE, {}, 2);
    caretAtText('A1');
    const table = outerTable(surface);
    const page = surface.layout().pages[0]!;
    expect(parseFloat(handle()!.style.left)).toBeCloseTo(
      (page.contentBox.x + table.box.x + table.box.width) * 2 + 2
    );
    expect(parseFloat(handle()!.style.top)).toBeCloseTo((page.contentBox.y + table.box.y) * 2 - 18);
  });

  test('shows on hover and hides after the pointer leaves the table', async () => {
    const { surface, pages, handle, caretAtText } = mount(`${p('before')}${TABLE}${p('after')}`);
    caretAtText('before');
    const table = outerTable(surface);
    moveTo({ surface, pages }, table.box.x + 20, table.box.y + 5);
    expect(handle()?.dataset.tableId).toBe(table.tableId);

    moveTo({ surface, pages }, table.box.x + 20, table.box.y + table.box.height + 60);
    expect(handle()).not.toBeNull();
    await sleep(200);
    expect(handle()).toBeNull();
  });

  test('names the outermost table from a nested one', () => {
    const { surface, handle, caretAtText } = mount(NESTED);
    caretAtText('I2');
    expect(handle()?.dataset.tableId).toBe(outerTable(surface).tableId);
  });

  test('click selects every cell of the table and keeps the document unchanged', () => {
    const { surface, handle, caretAtText } = mount(NESTED);
    const revision = surface.session.packageRevision();
    caretAtText('I1');
    handle()!.click();
    const cells = surface.state().cellSelection;
    expect(cells?.tableId).toBe(outerTable(surface).tableId);
    expect(cells?.cellIds).toHaveLength(2);
    expect(surface.session.packageRevision()).toBe(revision);
    expect(handle()).not.toBeNull();
  });

  test('hides in view mode', () => {
    const { surface, handle, caretAtText } = mount(TABLE);
    caretAtText('A1');
    expect(handle()).not.toBeNull();
    surface.setEditingMode('view');
    expect(handle()).toBeNull();
  });

  test('takes its label from the host translator', () => {
    const { surface, handle, caretAtText } = mount(TABLE, {
      tableInteractionLabel: (key) => `t:${key}`,
    });
    caretAtText('A1');
    expect(handle()?.getAttribute('aria-label')).toBe('t:table.selectTable');
    surface.setTableInteractionLabel((key) => `u:${key}`);
    expect(handle()?.getAttribute('aria-label')).toBe('u:table.selectTable');
  });
});

// Each text page starts with w:pageBreakBefore (CT_OnOff, ECMA-376 Part 1 §17.3.1.23).
const textPage = (label: string) =>
  `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>` +
  [1, 2, 3].map((line) => p(`${label}.${line}`)).join('');

/** Pages 1 to `count` hold only text. Page 0 holds `TABLE`. */
const tableThenText = (count: number) =>
  `${p('first')}${TABLE}` +
  Array.from({ length: count }, (_, i) => textPage(`page${i + 1}`)).join('');

/**
 * Count reads of each page in `layout.pages` from the table interaction geometry.
 * The getters keep the page identity, so the per-page caches still hit.
 */
function countTableReads(surface: PaginatedSurface) {
  const pages = surface.layout().pages;
  const reads = new Map<number, number>();
  const descriptors = pages.map((_, i) => Object.getOwnPropertyDescriptor(pages, i)!);
  descriptors.forEach((descriptor, i) =>
    Object.defineProperty(pages, i, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get() {
        if (new Error().stack?.includes('semantic-table-interaction.ts')) {
          reads.set(i, (reads.get(i) ?? 0) + 1);
        }
        return descriptor.value;
      },
    })
  );
  return {
    pagesRead: () => [...reads.keys()].sort((a, b) => a - b),
    restore: () => descriptors.forEach((d, i) => Object.defineProperty(pages, i, d)),
  };
}

function pointerAt(
  surface: PaginatedSurface,
  type: string,
  pageIndex: number,
  contentX: number,
  contentY: number
): PointerEvent {
  const page = surface.layout().pages[pageIndex]!;
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: page.contentBox.x + contentX,
    clientY: page.contentBox.y + contentY,
  });
}

/** The vertical middle of the n-th body fragment on a page, in content points. */
function lineMiddle(surface: PaginatedSurface, pageIndex: number, n: number): number {
  const fragment = surface.layout().pages[pageIndex]!.fragments[n]!;
  return fragment.box.y + fragment.box.height / 2;
}

describe('table select handle hover on pages without a table', () => {
  test('a text drag over a page without a table reads no other page for table geometry', () => {
    const { surface, pages, handle, caretAtText } = mount(tableThenText(6));
    caretAtText('first');
    const last = surface.layout().pages.length - 1;
    expect(last).toBe(6);
    const counter = countTableReads(surface);
    try {
      pages.dispatchEvent(pointerAt(surface, 'pointerdown', last, 1, lineMiddle(surface, last, 0)));
      pages.dispatchEvent(
        pointerAt(surface, 'pointermove', last, 300, lineMiddle(surface, last, 2))
      );
      // Only the hovered page, never the table on page 0 or the pages between.
      expect(counter.pagesRead()).toEqual([last]);
      document.dispatchEvent(
        pointerAt(surface, 'pointerup', last, 300, lineMiddle(surface, last, 2))
      );
    } finally {
      counter.restore();
    }
    // The drag still selects text from the first line to the third.
    const { anchor, head } = surface.state().selection;
    expect(paragraphTextFromLayout(surface.layout(), anchor.paragraphId)).toBe('page6');
    expect(anchor.offset).toBe(0);
    expect(paragraphTextFromLayout(surface.layout(), head.paragraphId)).toBe('page6.2');
    expect(handle()).toBeNull();
  });

  test('hover still finds the table on its page after a pass over pages without one', () => {
    const { surface, pages, handle, caretAtText } = mount(tableThenText(3));
    caretAtText('first');
    const table = outerTable(surface);
    pages.dispatchEvent(pointerAt(surface, 'pointermove', 2, 20, lineMiddle(surface, 2, 0)));
    expect(handle()).toBeNull();
    pages.dispatchEvent(pointerAt(surface, 'pointermove', 0, table.box.x + 20, table.box.y + 5));
    expect(handle()?.dataset.tableId).toBe(table.tableId);
  });

  test('a page whose only table is in its header still shows the grip on hover', () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    // A w:hdr (CT_HdrFtr, ECMA-376 Part 1 §17.10.4) with a table, on body pages of text only.
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId10" Type="${R}/header" Target="header1.xml"/></Relationships>`
      ),
      'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${TABLE}${p('')}</w:hdr>`),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${p('first')}${textPage('page1')}` +
          '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/></w:sectPr></w:body></w:document>'
      ),
    });
    const { surface, pages, handle } = mount(bytes);
    const occ = tableInteractionIndex(surface.layout()).occurrences.find(
      (candidate) => candidate.pageIndex === 1
    )!;
    expect(occ.table.tableId).toContain('header1');
    // A hover names a table in the caret's story, so the caret goes into the header.
    const cell = occ.row.cells[0]!.blocks[0]!;
    if (cell.kind !== 'paragraph') throw new Error('no header cell paragraph');
    const at = { paragraphId: cell.paragraphId, offset: 0 };
    surface.setSelection({ anchor: at, head: at });
    // The caret alone shows the grip at the header table of the caret's page.
    const caretTop = parseFloat(handle()!.style.top);
    const page = surface.layout().pages[1]!;
    // The header story has its own origin, not the page content box.
    pages.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: occ.pageContentBox.x + occ.table.box.x + 20,
        clientY: occ.pageContentBox.y + occ.table.box.y + 5,
      })
    );
    expect(page.fragments.some((fragment) => fragment.kind === 'table')).toBe(false);
    expect(parseFloat(handle()!.style.top)).not.toBeCloseTo(caretTop);
    expect(handle()?.dataset.tableId).toBe(occ.table.tableId);
    // Placed at that page's header table, not at the caret's page.
    expect(parseFloat(handle()!.style.top)).toBeCloseTo(
      occ.pageContentBox.y + occ.table.box.y - 18
    );
  });

  test('a pointer above a text page skips the table on the next page', () => {
    const { surface, pages, handle, caretAtText } = mount(p('first') + textPage('second') + TABLE);
    caretAtText('first');
    expect(surface.layout().pages).toHaveLength(2);
    const counter = countTableReads(surface);
    try {
      pages.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 1,
          pointerType: 'mouse',
          // A text drag, so the resize guide stays idle and adds no reads.
          buttons: 1,
          clientX: 10,
          clientY: -500,
        })
      );
      // pageAtY clamps to the first sheet, which contains no table.
      expect(counter.pagesRead()).toEqual([0]);
      expect(handle()).toBeNull();
    } finally {
      counter.restore();
    }
  });
});
