// The "−" beside a table's hover "+" deletes the row or column the "+" inserts after (#2317).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc('A1')}${tc('B1')}</w:tr><w:tr>${tc('A2')}${tc('B2')}</w:tr></w:tbl>${p('after')}`;

interface Mounted {
  readonly surface: PaginatedSurface;
  readonly pages: HTMLElement;
  readonly furniture: HTMLElement;
}

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

function mount(): Mounted {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(TABLE), { scale: 1 });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 100, top: 50, right: 1100, bottom: 1050, width: 1000, height: 1000 }),
  });
  pages.focus();
  const furniture = container.querySelector<HTMLElement>('.docx-table-furniture')!;
  return { surface: result.surface, pages, furniture };
}

function table(surface: PaginatedSurface) {
  const found = surface.layout().pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!found || found.kind !== 'table') throw new Error('expected a table');
  return found;
}

/** Move the pointer to a point in page 1's content box. */
function hover(mounted: Mounted, contentX: number, contentY: number): void {
  const page = mounted.surface.layout().pages[0]!;
  mounted.pages.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 100 + page.contentBox.x + contentX,
      clientY: 50 + page.contentBox.y + contentY,
    })
  );
}

function revealRow(mounted: Mounted, rowIndex: number) {
  const laid = table(mounted.surface);
  const row = laid.rows[rowIndex]!;
  hover(mounted, laid.box.x + 4, row.box.y + row.box.height / 2);
  return {
    insert: mounted.furniture.querySelector<HTMLButtonElement>('.docx-table-insert-row')!,
    remove: mounted.furniture.querySelector<HTMLButtonElement>('.docx-table-delete-row'),
  };
}

function revealColumn(mounted: Mounted, gridColumn: number) {
  const laid = table(mounted.surface);
  const left = laid.columnEdges[gridColumn]!;
  const right = laid.columnEdges[gridColumn + 1]!;
  hover(mounted, laid.box.x + (left + right) / 2, laid.box.y - 6);
  return {
    insert: mounted.furniture.querySelector<HTMLButtonElement>('.docx-table-insert-column')!,
    remove: mounted.furniture.querySelector<HTMLButtonElement>('.docx-table-delete-column'),
  };
}

const texts = (surface: PaginatedSurface) =>
  surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));

describe('table hover delete control', () => {
  test('a row "+" has a "−" beside it, named for what it does', () => {
    const mounted = mount();
    const { insert, remove } = revealRow(mounted, 0);
    expect(remove).not.toBeNull();
    expect(remove!.tagName).toBe('BUTTON');
    expect(remove!.type).toBe('button');
    expect(remove!.getAttribute('aria-label')).toBe('Delete row');
    expect(remove!.title).toBe('Delete row');
    expect(remove!.dataset.rowId).toBe(insert.dataset.rowId);
    expect(parseFloat(remove!.style.left)).toBeLessThan(parseFloat(insert.style.left));
    expect(remove!.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('the row "−" deletes its row in one undo step', () => {
    const mounted = mount();
    const { remove } = revealRow(mounted, 0);
    remove!.click();
    expect(texts(mounted.surface)).toEqual(['A2', 'B2', 'after']);
    mounted.surface.undo();
    expect(texts(mounted.surface)).toEqual(['A1', 'B1', 'A2', 'B2', 'after']);
  });

  test('the column "−" deletes its column', () => {
    const mounted = mount();
    const { insert, remove } = revealColumn(mounted, 1);
    expect(remove).not.toBeNull();
    expect(remove!.getAttribute('aria-label')).toBe('Delete column');
    expect(remove!.dataset.gridColumnId).toBe(insert.dataset.gridColumnId);
    expect(parseFloat(remove!.style.top)).toBeLessThan(parseFloat(insert.style.top));
    remove!.click();
    expect(texts(mounted.surface)).toEqual(['A1', 'A2', 'after']);
  });

  test('a focused "−" stays while the pointer leaves, and keyboard activation deletes', async () => {
    const mounted = mount();
    const { remove } = revealRow(mounted, 1);
    remove!.focus();
    hover(mounted, -40, 400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.furniture.querySelector('.docx-table-delete-row')).toBe(remove);
    expect(mounted.furniture.querySelector('.docx-table-insert-row')).not.toBeNull();
    // A button's Enter and Space dispatch `click`.
    remove!.click();
    expect(texts(mounted.surface)).toEqual(['A1', 'B1', 'after']);
  });

  test('the pair hides together when the pointer leaves', async () => {
    const mounted = mount();
    revealRow(mounted, 0);
    hover(mounted, -40, 400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.furniture.querySelector('.docx-table-delete-row')).toBeNull();
    expect(mounted.furniture.querySelector('.docx-table-insert-row')).toBeNull();
  });

  test('viewing mode removes the "−", and a click then does nothing', () => {
    const mounted = mount();
    const { remove } = revealRow(mounted, 0);
    remove!.focus();
    mounted.surface.setEditingMode('view');
    expect(mounted.furniture.querySelector('.docx-table-delete-row')).toBeNull();
    expect(document.activeElement).toBe(mounted.pages);
    remove!.click();
    expect(texts(mounted.surface)).toEqual(['A1', 'B1', 'A2', 'B2', 'after']);
  });
});
