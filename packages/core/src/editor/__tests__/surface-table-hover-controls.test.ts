// The table hover controls insert and move; they never delete (#2601). A row is a `w:tr`
// (`CT_Row`, ECMA-376 Part 1, 17.4.78), a column a `w:gridCol` (`CT_TblGridCol`, 17.4.16).
// Delete stays in the context menu and the `deleteRow` / `deleteColumn` commands.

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

function mount(
  body = TABLE,
  translate?: (key: string) => string,
  parent: ParentNode = document.body
): Mounted {
  const container = document.createElement('div');
  parent.append(container);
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

/** Hover a row: its controls show beside the table, with the grip and the "+". */
function revealRow(mounted: Mounted, rowIndex: number) {
  const laid = table(mounted.surface);
  const row = laid.rows[rowIndex]!;
  hover(mounted, laid.box.x + 10, row.box.y + row.box.height / 2);
  return {
    bar: mounted.container.querySelector<HTMLElement>('.docx-table-row-controls')!,
    insert: mounted.container.querySelector<HTMLButtonElement>(
      '.docx-table-row-controls .docx-table-insert-row'
    )!,
  };
}

function revealColumn(mounted: Mounted, gridColumn: number) {
  const laid = table(mounted.surface);
  const left = laid.columnEdges[gridColumn]!;
  const right = laid.columnEdges[gridColumn + 1]!;
  hover(mounted, laid.box.x + (left + right) / 2, laid.box.y - 6);
  const pill = mounted.container.querySelector<HTMLElement>('.docx-table-column-controls')!;
  return {
    pill,
    insert: pill.querySelector<HTMLButtonElement>('.docx-table-insert-column')!,
  };
}

const texts = (surface: PaginatedSurface) =>
  surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));

describe('table hover controls', () => {
  test('the row controls hold the grip, which opens the menu, and the "+"', () => {
    const mounted = mount();
    const { bar, insert } = revealRow(mounted, 0);
    expect(bar.dataset.rowId).toBe(table(mounted.surface).rows[0]!.id);
    const buttons = [...bar.querySelectorAll('button')].map((button) => button.className);
    expect(buttons).toEqual(['docx-table-row-handle', 'docx-table-insert-row']);
    expect(insert.getAttribute('aria-label')).toBe('Insert row below');
    expect(mounted.container.querySelector('.docx-table-delete-row')).toBeNull();
  });

  test('the column controls hold the grip, which opens the menu, and the "+"', () => {
    const mounted = mount();
    const { pill, insert } = revealColumn(mounted, 1);
    expect(pill.dataset.hover).toBe('true');
    const buttons = [...pill.querySelectorAll('button')].map((button) => button.className);
    expect(buttons).toEqual(['docx-table-column-handle', 'docx-table-insert-column']);
    expect(insert.getAttribute('aria-label')).toBe('Insert column right');
    expect(mounted.container.querySelector('.docx-table-delete-column')).toBeNull();
    expect(
      [...pill.querySelectorAll('button')].every(
        (button) => !/delete/i.test(button.getAttribute('aria-label') ?? '')
      )
    ).toBe(true);
  });

  test('no hover button deletes content, with the pointer or the keyboard', () => {
    const mounted = mount();
    const before = texts(mounted.surface);
    const { bar } = revealRow(mounted, 0);
    const { pill } = revealColumn(mounted, 0);
    for (const button of [
      ...bar.querySelectorAll<HTMLButtonElement>('button'),
      ...pill.querySelectorAll<HTMLButtonElement>('button'),
    ]) {
      if (button.matches('.docx-table-insert-row, .docx-table-insert-column')) continue;
      button.click();
      // A click on an options button opens its menu; Escape closes it without a change.
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    }
    expect(texts(mounted.surface)).toEqual(before);
  });

  test('a focused column "+" stays while the pointer leaves, and keyboard activation inserts', async () => {
    const mounted = mount();
    const { insert } = revealColumn(mounted, 0);
    insert.focus();
    hover(mounted, -40, 400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.container.querySelector('.docx-table-insert-column')).toBe(insert);
    expect(insert.closest<HTMLElement>('.docx-table-column-controls')!.dataset.hover).toBe('true');
    // A button's Enter and Space dispatch `click`.
    insert.click();
    expect(texts(mounted.surface)).toEqual(['A1', '', 'B1', 'A2', '', 'B2', 'after']);
    mounted.surface.undo();
    expect(texts(mounted.surface)).toEqual(['A1', 'B1', 'A2', 'B2', 'after']);
  });

  test('the column controls hide when the pointer leaves', async () => {
    const mounted = mount();
    revealColumn(mounted, 0);
    hover(mounted, -40, 400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Only a hovered column's controls are seen; the caret's column keeps a transparent pill.
    const pill = mounted.container.querySelector<HTMLElement>('.docx-table-column-controls');
    expect(pill === null || pill.dataset.hover === 'false').toBe(true);
  });

  test('the column pill over the cells lets a press through; the row pill sits outside', () => {
    const mounted = mount();
    const laid = table(mounted.surface);
    const first = laid.rows[0]!;
    // Inside the first row, under the inner half of the column pill.
    hover(mounted, laid.box.x + 8, first.box.y + 8);
    const pill = mounted.container.querySelector<HTMLElement>('.docx-table-column-controls')!;
    const bar = mounted.container.querySelector<HTMLElement>('.docx-table-row-controls')!;
    expect(pill.dataset.hover).toBe('true');
    expect(pill.dataset.armed).toBe('false');
    // The row pill hangs outside the table edge and covers no cell, so once seen it takes the
    // pointer.
    expect(bar.dataset.hover).toBe('true');
    expect(bar.dataset.armed).toBe('true');
    // Above the top edge: the column pill takes the pointer.
    hover(mounted, laid.box.x + 8, laid.box.y - 4);
    expect(pill.dataset.armed).toBe('true');
    // On the edge line itself, on the way up to the pill above it, it does too.
    hover(mounted, laid.box.x + 8, laid.box.y + 1);
    expect(pill.dataset.armed).toBe('true');
    // Left of the table edge: the row pill takes the pointer.
    hover(mounted, laid.box.x - 4, first.box.y + first.box.height / 2);
    expect(bar.dataset.armed).toBe('true');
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
    const { insert } = revealColumn(mounted, 0);
    reach(insert);
    expect(insert.getAttribute('aria-disabled')).toBe('true');
    expect(insert.getAttribute('aria-description')).toBe(MESSAGE);
    expect(insert.title).toBe(`${insert.getAttribute('aria-label')}: ${MESSAGE}`);
  });

  test('a click changes nothing, publishes the reason, and announces it', async () => {
    const mounted = mount(MERGED);
    const before = texts(mounted.surface);
    revealColumn(mounted, 0).insert.click();
    expect(texts(mounted.surface)).toEqual(before);
    expect(mounted.surface.state().lastRejection).toBe(REASON);
    await new Promise((resolve) => setTimeout(resolve, 80));
    const region = document.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`);
    expect(region?.textContent).toBe(MESSAGE);
  });

  test('the reason is in the reader language', () => {
    const mounted = mount(MERGED, (key) =>
      key === 'disabledReason.legacyMerge' ? 'Zusammenführung' : key
    );
    const { insert } = revealColumn(mounted, 0);
    reach(insert);
    expect(insert.getAttribute('aria-description')).toBe('Zusammenführung');
  });

  test('keyboard focus reads the availability too', () => {
    const mounted = mount(MERGED);
    const { insert } = revealColumn(mounted, 0);
    insert.focus();
    expect(insert.getAttribute('aria-disabled')).toBe('true');
  });

  test('controls the engine accepts stay available', () => {
    const mounted = mount(MERGED);
    const { insert } = revealRow(mounted, 1);
    reach(insert);
    expect(insert.hasAttribute('aria-disabled')).toBe(false);
    expect(insert.dataset.tooltip).toBe('Insert row below');
  });
});

describe('table hover controls under a host overlay', () => {
  /** Move the pointer over the middle of a cell, or just above a column, on `target`. */
  function moveOn(
    target: EventTarget,
    mounted: Mounted,
    above: boolean,
    documentPath?: EventTarget[]
  ): void {
    const page = mounted.surface.layout().pages[0]!;
    const laid = table(mounted.surface);
    const row = laid.rows[0]!;
    const y = above ? laid.box.y - 6 : row.box.y + row.box.height / 2;
    const event = new PointerEvent('pointermove', {
      bubbles: true,
      composed: true,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: 100 + page.contentBox.x + laid.box.x + 10,
      clientY: 50 + page.contentBox.y + y,
    });
    // The test DOM shows closed shadow roots to document listeners. A browser does not.
    if (documentPath) event.composedPath = () => documentPath;
    target.dispatchEvent(event);
  }

  /** A dialog backdrop: outside the editor, over the same coordinates. */
  function overlay(): HTMLElement {
    const backdrop = document.createElement('div');
    document.body.append(backdrop);
    containers.push(backdrop);
    return backdrop;
  }

  const seen = (mounted: Mounted) => ({
    row: mounted.container.querySelector('.docx-table-row-controls[data-hover="true"]') !== null,
    column:
      mounted.container.querySelector('.docx-table-column-controls[data-hover="true"]') !== null,
    table: mounted.container.querySelector('.docx-table-select-handle') !== null,
  });
  const NONE = { row: false, column: false, table: false };

  function mountWithCaretOutside(parent?: ParentNode): Mounted {
    const mounted = mount(TABLE, undefined, parent);
    // The caret in a table shows that table's grip, so it goes to the paragraph after it.
    const at = { paragraphId: mounted.surface.session.paragraphIds().at(-1)!, offset: 0 };
    mounted.surface.setSelection({ anchor: at, head: at });
    return mounted;
  }

  test('a pointer over the overlay shows no controls', () => {
    const mounted = mountWithCaretOutside();
    const backdrop = overlay();
    moveOn(backdrop, mounted, false);
    moveOn(backdrop, mounted, true);
    expect(seen(mounted)).toEqual(NONE);
    // The same points on the page do show them.
    moveOn(mounted.pages, mounted, false);
    expect(seen(mounted)).toEqual({ row: true, column: true, table: true });
  });

  test('controls already shown hide when the pointer moves over the overlay', async () => {
    const mounted = mountWithCaretOutside();
    moveOn(mounted.pages, mounted, false);
    expect(seen(mounted)).toEqual({ row: true, column: true, table: true });
    moveOn(overlay(), mounted, false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen(mounted)).toEqual(NONE);
  });

  for (const nested of [false, true])
    test(`a closed shadow root${nested ? ' inside another' : ''} keeps the controls`, () => {
      let parent: ParentNode = document.body;
      let root!: ShadowRoot;
      let outerHost!: HTMLElement;
      for (let depth = 0; depth < (nested ? 2 : 1); depth += 1) {
        const host = document.createElement('div');
        parent.append(host);
        if (depth === 0) containers.push((outerHost = host));
        root = host.attachShadow({ mode: 'closed' });
        parent = root;
      }
      const mounted = mountWithCaretOutside(root);
      const path = [outerHost, document.body, document.documentElement, document, window];
      // The test DOM has no layout, so the test names the element under the pointer.
      let top: Element = mounted.pages;
      root.elementFromPoint = () => top;

      // An overlay outside the root, then one beside the editor inside it.
      moveOn(overlay(), mounted, false);
      expect(seen(mounted)).toEqual(NONE);
      const inside = document.createElement('div');
      root.append(inside);
      top = inside;
      moveOn(inside, mounted, false, path);
      expect(seen(mounted)).toEqual(NONE);

      top = mounted.pages;
      moveOn(mounted.pages, mounted, false, path);
      expect(seen(mounted)).toEqual({ row: true, column: true, table: true });
    });
});
