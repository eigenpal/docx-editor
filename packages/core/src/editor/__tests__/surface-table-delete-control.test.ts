// The "−" beside a table's hover "+" deletes the row or column the "+" inserts after (#2317).
// A row's pair sits in the row controls beside its grip; a column's in the table furniture.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';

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
  readonly container: HTMLElement;
}

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

function mount(body = TABLE, translate?: (key: string) => string): Mounted {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(body), {
    scale: 1,
    ...(translate ? { translate } : {}),
  });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 100, top: 50, right: 1100, bottom: 1050, width: 1000, height: 1000 }),
  });
  pages.focus();
  const furniture = container.querySelector<HTMLElement>('.docx-table-furniture')!;
  return { surface: result.surface, pages, furniture, container };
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

/** Hover a row: its controls show beside the table, with the grip, the "−", and the "+". */
function revealRow(mounted: Mounted, rowIndex: number) {
  const laid = table(mounted.surface);
  const row = laid.rows[rowIndex]!;
  hover(mounted, laid.box.x + 10, row.box.y + row.box.height / 2);
  return {
    bar: mounted.container.querySelector<HTMLElement>('.docx-table-row-controls')!,
    insert: mounted.container.querySelector<HTMLButtonElement>(
      '.docx-table-row-controls .docx-table-insert-row'
    )!,
    remove: mounted.container.querySelector<HTMLButtonElement>(
      '.docx-table-row-controls .docx-table-delete-row'
    ),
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
    const { bar, insert, remove } = revealRow(mounted, 0);
    expect(bar.dataset.rowId).toBe(table(mounted.surface).rows[0]!.id);
    expect(remove).not.toBeNull();
    expect(remove!.tagName).toBe('BUTTON');
    expect(remove!.type).toBe('button');
    expect(remove!.getAttribute('aria-label')).toBe('Delete row');
    expect(remove!.dataset.tooltip).toBe('Delete row');
    expect(remove!.nextElementSibling).toBe(insert);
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
    expect(mounted.container.querySelector('.docx-table-delete-row')).toBe(remove);
    expect(mounted.container.querySelector('.docx-table-insert-row')).not.toBeNull();
    // A button's Enter and Space dispatch `click`.
    remove!.click();
    expect(texts(mounted.surface)).toEqual(['A1', 'B1', 'after']);
  });

  test('the pair hides together when the pointer leaves', async () => {
    const mounted = mount();
    revealColumn(mounted, 0);
    hover(mounted, -40, 400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.furniture.querySelector('.docx-table-delete-column')).toBeNull();
    expect(mounted.furniture.querySelector('.docx-table-insert-column')).toBeNull();
  });

  test('the row controls stop showing when the pointer leaves the row', async () => {
    const mounted = mount();
    const { bar } = revealRow(mounted, 1);
    expect(bar.dataset.hover).toBe('true');
    hover(mounted, -200, 400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Only a hovered row's controls are seen; the caret's row keeps a transparent bar.
    const left = mounted.container.querySelector<HTMLElement>('.docx-table-row-controls');
    expect(left === null || left.dataset.hover === 'false').toBe(true);
  });

  test('viewing mode removes the "−", and a click then does nothing', () => {
    const mounted = mount();
    const { remove } = revealRow(mounted, 0);
    remove!.focus();
    mounted.surface.setEditingMode('view');
    expect(mounted.container.querySelector('.docx-table-delete-row')).toBeNull();
    expect(document.activeElement).toBe(mounted.pages);
    remove!.click();
    expect(texts(mounted.surface)).toEqual(['A1', 'B1', 'A2', 'B2', 'after']);
  });
});

describe('a hover control the engine refuses', () => {
  // A legacy horizontal merge (`w:hMerge`) in the first row: the engine refuses column edits.
  const merged = (value: string, text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:hMerge${value}/></w:tcPr>${p(text)}</w:tc>`;
  const MERGED =
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr>${merged(' w:val="restart"', 'AB1')}${merged('', '')}</w:tr>` +
    `<w:tr>${tc('A2')}${tc('B2')}</w:tr></w:tbl>${p('after')}`;
  const REASON = 'this table uses a legacy horizontal merge the editor cannot change';
  const MESSAGE = "This table uses an older kind of merged cell that can't be changed here";

  /** The pointer reaches a control: its availability is read then. */
  const reach = (control: HTMLElement) =>
    control.dispatchEvent(new PointerEvent('pointerenter', { pointerId: 1, pointerType: 'mouse' }));

  test('shows as unavailable, with the reason as its tooltip and description', () => {
    const mounted = mount(MERGED);
    const { insert, remove } = revealColumn(mounted, 0);
    for (const control of [insert, remove!]) {
      reach(control);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      expect(control.getAttribute('aria-description')).toBe(MESSAGE);
      expect(control.title).toBe(`${control.getAttribute('aria-label')}: ${MESSAGE}`);
    }
  });

  test('a click changes nothing, publishes the reason, and announces it', async () => {
    for (const which of ['insert', 'remove'] as const) {
      const mounted = mount(MERGED);
      const before = texts(mounted.surface);
      revealColumn(mounted, 0)[which]!.click();
      expect(texts(mounted.surface)).toEqual(before);
      expect(mounted.surface.state().lastRejection).toBe(REASON);
      await new Promise((resolve) => setTimeout(resolve, 80));
      const region = document.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`);
      expect(region?.textContent).toBe(MESSAGE);
    }
  });

  test('the reason is in the reader language', () => {
    const mounted = mount(MERGED, (key) =>
      key === 'disabledReason.legacyMerge' ? 'Zusammenführung' : key
    );
    const { remove } = revealColumn(mounted, 0);
    reach(remove!);
    expect(remove!.getAttribute('aria-description')).toBe('Zusammenführung');
  });

  test('keyboard focus reads the availability too', () => {
    const mounted = mount(MERGED);
    const { insert, remove } = revealColumn(mounted, 0);
    for (const control of [insert, remove!]) {
      control.focus();
      expect(control.getAttribute('aria-disabled')).toBe('true');
    }
  });

  test('controls the engine accepts stay available', () => {
    const mounted = mount(MERGED);
    const { insert, remove } = revealRow(mounted, 1);
    reach(insert);
    reach(remove!);
    expect(insert.hasAttribute('aria-disabled')).toBe(false);
    expect(remove!.hasAttribute('aria-disabled')).toBe(false);
    expect(remove!.dataset.tooltip).toBe('Delete row');
  });
});
