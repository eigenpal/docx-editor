// The column controls: a pill above the hovered column's top border, centered on the column,
// with the column's grip, which also opens the column menu, and its "+". A column is a
// `w:gridCol` (`CT_TblGridCol`, ECMA-376 Part 1, 17.4.16); a cell that spans columns has `w:gridSpan` (17.4.17), and a visually
// right-to-left table has `w:bidiVisual` (17.4.1). A drag drops the column at the nearest open
// grid boundary as one `moveTableColumns` edit, so one undo restores the order.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurfaceOptions } from '../paginated-surface.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import {
  tableInteractionIndex,
  type TableInteractionOccurrence,
} from '../../layout/semantic-table-interaction.ts';
import { serializeOoxmlPart } from '../../store/index.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { SUGGESTING_MERGED_COLUMN_REFUSAL } from '../table-cell-structure-plan.ts';
import { SUGGESTING_COLUMN_MOVE_REFUSAL } from '../table-move-plan.ts';
import {
  COLUMN_PILL_GAP_PX,
  COLUMN_REACH_PX,
  columnPillBottomY,
  tableFragmentWithin,
} from '../surface-table-column-handle.ts';

const tc = (text: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${p(text)}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const GRID =
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const row = (n: number) => tr(tc(`A${n}`) + tc(`B${n}`) + tc(`C${n}`));
const TABLE = `<w:tbl>${GRID}${row(1)}${row(2)}${row(3)}</w:tbl>`;
const RTL_TABLE = `<w:tbl><w:tblPr><w:bidiVisual/></w:tblPr>${GRID}${row(1)}${row(2)}</w:tbl>`;
/** Row 1 joins columns A and B in one cell. */
const SPANNED =
  `<w:tbl>${GRID}` +
  tr(tc('AB1', '<w:gridSpan w:val="2"/>').replace('w:w="2000"', 'w:w="4000"') + tc('C1')) +
  `${row(2)}</w:tbl>`;

const containers: HTMLElement[] = [];
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const container of containers.splice(0)) container.remove();
});

function mount(body: string = TABLE, surfaceOptions: PaginatedSurfaceOptions = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(p('before') + body + p('after')), {
    scale: 1,
    author: 'Mover',
    ...surfaceOptions,
  });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const surface = result.surface;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000 }),
  });
  pages.focus();
  const textOf = (id: string) => paragraphTextFromLayout(surface.layout(), id);
  /** The first painted occurrence of the row that holds the paragraph `text`. */
  const rowOf = (text: string): TableInteractionOccurrence =>
    tableInteractionIndex(surface.layout()).occurrences.find((occ) =>
      occ.row.cells.some((cell) =>
        cell.blocks.some(
          (block) => block.kind === 'paragraph' && textOf(block.paragraphId) === text
        )
      )
    )!;
  const caretIn = (text: string) => {
    const paragraphId = surface.session.paragraphIds().find((id) => textOf(id) === text)!;
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  };
  /** Sheet x of grid boundary `edge` of the table that holds `text`. */
  const edgeX = (text: string, edge: number) => {
    const occ = rowOf(text);
    return occ.pageContentBox.x + occ.table.box.x + occ.table.columnEdges[edge]!;
  };
  const move = (sheetX: number, sheetY: number) =>
    pages.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: sheetX,
        clientY: sheetY,
      })
    );
  /** Move the pointer `above` pixels above column `column` of the table that holds `text`. */
  const hoverColumn = (text: string, column: number, above = 6) => {
    const occ = rowOf(text);
    move(
      (edgeX(text, column) + edgeX(text, column + 1)) / 2,
      occ.pageContentBox.y + occ.table.box.y - above
    );
  };
  const pill = () => container.querySelector<HTMLElement>('.docx-table-column-controls');
  const grip = () => pill()!.querySelector<HTMLButtonElement>('.docx-table-column-handle')!;
  const menu = () => container.querySelector<HTMLElement>('.docx-table-handle-menu');
  const indicator = () => container.querySelector<HTMLElement>('.docx-table-column-drop-indicator');
  /** The first row's cell texts, in grid order. */
  const order = (text = 'A2') =>
    rowOf(text).row.cells.map((cell) => {
      const block = cell.blocks[0]!;
      return block.kind === 'paragraph' ? textOf(block.paragraphId) : '';
    });
  const texts = () =>
    surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));
  return {
    surface,
    container,
    pages,
    rowOf,
    caretIn,
    edgeX,
    hoverColumn,
    pill,
    grip,
    menu,
    indicator,
    order,
    texts,
  };
}

function pointer(target: Element, type: string, clientX: number): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 9,
      pointerType: 'mouse',
      clientX,
      clientY: 40,
    })
  );
}

const key = (target: Element, init: KeyboardEventInit) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

describe('the column controls', () => {
  test('sit above the hovered column top border, and the caret column keeps a transparent pill', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    expect(mounted.pill()!.dataset.hover).toBe('false');
    mounted.hoverColumn('A1', 2);
    const pill = mounted.pill()!;
    expect(pill.dataset.hover).toBe('true');
    const occ = mounted.rowOf('A1');
    expect(parseFloat(pill.style.left)).toBeCloseTo(
      (mounted.edgeX('A1', 2) + mounted.edgeX('A1', 3)) / 2
    );
    // The pill's bottom side, a small gap above the top border: the stylesheet stands the pill
    // on this point, so it covers no cell text.
    expect(parseFloat(pill.style.top)).toBeCloseTo(
      occ.pageContentBox.y + occ.table.box.y - COLUMN_PILL_GAP_PX
    );
    expect(mounted.grip().getAttribute('aria-label')).toBe(
      'Drag to move the column. Click for column options.'
    );
    expect(mounted.grip().getAttribute('aria-haspopup')).toBe('menu');
    // One grip and one "+": no separate options button.
    expect([...pill.children].map((child) => child.className)).toEqual([
      'docx-table-column-handle',
      'docx-table-insert-column',
    ]);
    mounted.surface.setEditingMode('view');
    expect(mounted.pill()).toBeNull();
  });

  test('stay while the pointer travels up from the column into the pill', async () => {
    const mounted = mount();
    mounted.hoverColumn('A1', 1, -10);
    const pill = mounted.pill()!;
    expect(pill.dataset.hover).toBe('true');
    // Over the cells the pill lets a press through; near the top edge it takes the pointer.
    expect(pill.dataset.armed).toBe('false');
    const column = pill.dataset.gridColumnId;
    // Up through the gap, past the band where a column is first picked, to the pill's top: a
    // 20px button in a 2px padded, 1px bordered pill.
    for (const above of [0, COLUMN_PILL_GAP_PX, 16, COLUMN_PILL_GAP_PX + 26]) {
      mounted.hoverColumn('A1', 1, above);
      expect(pill.dataset.hover).toBe('true');
      expect(pill.dataset.armed).toBe('true');
      expect(pill.dataset.gridColumnId).toBe(column);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(pill.dataset.hover).toBe('true');
    // Past the reach, the pill hides.
    mounted.hoverColumn('A1', 1, COLUMN_REACH_PX + 4);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.pill()?.dataset.hover ?? 'false').toBe('false');
  });

  test('a pointer high above the table does not pick a column', () => {
    const mounted = mount();
    mounted.hoverColumn('A1', 1, COLUMN_PILL_GAP_PX + 26);
    expect(mounted.pill()?.dataset.hover ?? 'false').toBe('false');
  });

  test('move down onto the first row at a narrow page top, and let presses on its text through', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    const pill = mounted.pill()!;
    // A pill taller than the room above the table: it must move down to stay on the page.
    const height = 300;
    Object.defineProperty(pill, 'offsetHeight', { configurable: true, get: () => height });
    Object.defineProperty(pill, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        const bottom = parseFloat(pill.style.top);
        const center = parseFloat(pill.style.left);
        return {
          top: bottom - height,
          bottom,
          left: center - 24,
          right: center + 24,
          width: 48,
          height,
        };
      },
    });
    mounted.hoverColumn('A1', 1, -40);
    const pageTop = mounted.surface.layout().pages[0]!.box.y;
    expect(parseFloat(pill.style.top)).toBeCloseTo(pageTop + COLUMN_PILL_GAP_PX + height);
    // Over the first row's text under the pill: the pill is seen and lets the press through.
    mounted.hoverColumn('A1', 1, -40);
    expect(pill.dataset.hover).toBe('true');
    expect(pill.dataset.armed).toBe('false');
    // Above the table's top edge, inside the pill: it takes the pointer.
    mounted.hoverColumn('A1', 1, 2);
    expect(pill.dataset.armed).toBe('true');
  });

  test('stay on the page above a table at the top of the page', () => {
    // The page top margin is narrower than the pill: it moves down, below the page's top edge.
    expect(columnPillBottomY(30, 0, 26)).toBe(COLUMN_PILL_GAP_PX + 26);
    // With room above the table, it stands a small gap above the top border.
    expect(columnPillBottomY(96, 0, 26)).toBe(96 - COLUMN_PILL_GAP_PX);
    // A later page: its own top edge, not the sheet's.
    expect(columnPillBottomY(1100, 1090, 26)).toBe(1090 + COLUMN_PILL_GAP_PX + 26);
  });

  test('follow the pointer to another column with the same pill', () => {
    const mounted = mount();
    mounted.hoverColumn('A1', 0);
    const pill = mounted.pill()!;
    const first = pill.dataset.gridColumnId;
    mounted.hoverColumn('A1', 1);
    expect(mounted.container.querySelectorAll('.docx-table-column-controls')).toHaveLength(1);
    expect(mounted.pill()).toBe(pill);
    expect(pill.dataset.gridColumnId).not.toBe(first);
  });

  test('name the inner table above a nested table column', () => {
    const inner = `<w:tbl>${GRID}${row(7)}${row(8)}</w:tbl>${p('after inner')}`;
    const outerCell = `<w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
    const nested =
      '<w:tbl><w:tblGrid><w:gridCol w:w="6000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `${tr(outerCell + tc('X'))}</w:tbl>`;
    const mounted = mount(nested);
    const innerTable = mounted.rowOf('A7').table;
    expect(innerTable.tableId).not.toBe(mounted.rowOf('X').table.tableId);
    mounted.hoverColumn('A7', 1);
    expect(mounted.pill()!.dataset.tableId).toBe(innerTable.tableId);
    // The hovered inner column takes the key step, inside the inner table.
    mounted.grip().focus();
    key(mounted.grip(), { key: 'ArrowLeft' });
    expect(mounted.order('A8')).toEqual(['B8', 'A8', 'C8']);
    expect(mounted.order('X')).toHaveLength(2);
  });
});

describe('the column grip', () => {
  test('a drag drops the column at the nearest boundary and undoes in one step', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    const grip = mounted.grip();
    pointer(grip, 'pointerdown', mounted.edgeX('A1', 0) + 10);
    pointer(grip, 'pointermove', mounted.edgeX('A1', 0) + 30);
    pointer(grip, 'pointermove', mounted.edgeX('A1', 3) - 2);
    expect(mounted.indicator()).not.toBeNull();
    expect(mounted.indicator()!.dataset.refused).toBeUndefined();
    expect(parseFloat(mounted.indicator()!.style.left)).toBeCloseTo(mounted.edgeX('A1', 3) - 1);
    pointer(grip, 'pointerup', mounted.edgeX('A1', 3) - 2);
    expect(mounted.order()).toEqual(['B2', 'C2', 'A2']);
    expect(mounted.indicator()).toBeNull();
    mounted.surface.undo();
    expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
  });

  test('a drop at its own place changes nothing; Escape cancels', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    const revision = mounted.surface.session.packageRevision();
    const grip = mounted.grip();
    const own = mounted.edgeX('A1', 1);
    pointer(grip, 'pointerdown', own + 10);
    pointer(grip, 'pointermove', own + 60);
    pointer(grip, 'pointermove', own + 1);
    expect(mounted.indicator()).toBeNull();
    pointer(grip, 'pointerup', own + 1);
    expect(mounted.surface.session.packageRevision()).toBe(revision);
    pointer(mounted.grip(), 'pointerdown', own + 10);
    pointer(mounted.grip(), 'pointermove', mounted.edgeX('A1', 3));
    expect(mounted.indicator()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(mounted.indicator()).toBeNull();
    pointer(mounted.grip(), 'pointerup', mounted.edgeX('A1', 3));
    expect(mounted.surface.session.packageRevision()).toBe(revision);
  });

  test('a press selects the whole column, opens its menu, and keeps the document unchanged', () => {
    const mounted = mount();
    mounted.caretIn('C3');
    const revision = mounted.surface.session.packageRevision();
    pointer(mounted.grip(), 'pointerdown', 300);
    pointer(mounted.grip(), 'pointerup', 301);
    // The browser sends `click` after a press without a drag.
    mounted.grip().click();
    expect(mounted.menu()).not.toBeNull();
    expect(mounted.grip().getAttribute('aria-expanded')).toBe('true');
    const cells = mounted.surface.state().cellSelection;
    expect(cells?.cellIds).toHaveLength(3);
    expect(cells?.rows).toEqual({ from: 0, to: 2 });
    expect(mounted.surface.session.packageRevision()).toBe(revision);
  });

  test('a column joined by a spanning cell moves with it, and no boundary inside it is offered', () => {
    const mounted = mount(SPANNED);
    mounted.caretIn('C2');
    const grip = mounted.grip();
    // Just right of the closed boundary inside the spanning cell: the nearest open one is
    // the table's left edge, so column C lands first instead of splitting the span.
    const inside = mounted.edgeX('A2', 1);
    pointer(grip, 'pointerdown', mounted.edgeX('A2', 2) + 10);
    pointer(grip, 'pointermove', mounted.edgeX('A2', 2) - 30);
    pointer(grip, 'pointermove', inside - 20);
    pointer(grip, 'pointerup', inside - 20);
    expect(mounted.order()).toEqual(['C2', 'A2', 'B2']);
    // And the spanned pair moves as one, back in front of C.
    mounted.caretIn('A2');
    key(mounted.grip(), { key: 'ArrowLeft' });
    expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
  });

  test('Left and Right on the focused grip move the column, keep focus, and undo from there', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    mounted.grip().focus();
    key(mounted.grip(), { key: 'ArrowRight' });
    expect(mounted.order()).toEqual(['B2', 'A2', 'C2']);
    key(mounted.grip(), { key: 'ArrowRight' });
    expect(mounted.order()).toEqual(['B2', 'C2', 'A2']);
    expect(document.activeElement).toBe(mounted.grip());
    // The pages own the editor keymap; undo still reaches the document from the grip.
    key(mounted.grip(), { key: 'z', ctrlKey: true });
    expect(mounted.order()).toEqual(['B2', 'A2', 'C2']);
    key(mounted.grip(), { key: 'z', ctrlKey: true, shiftKey: true });
    expect(mounted.order()).toEqual(['B2', 'C2', 'A2']);
  });

  test('Right moves a column of a visually right-to-left table toward the visual right', () => {
    const mounted = mount(RTL_TABLE);
    mounted.caretIn('B2');
    const before = mounted.order();
    key(mounted.grip(), { key: 'ArrowRight' });
    const after = mounted.order();
    // The painted cells run right to left: B moves one place toward the left table edge
    // in logical order, which is to the right on the page.
    expect(before).toEqual(['A2', 'B2', 'C2']);
    expect(after).toEqual(['B2', 'A2', 'C2']);
  });

  test('refuses a move in suggesting mode and says why', () => {
    const mounted = mount(TABLE, { editingMode: 'suggest' });
    mounted.caretIn('A2');
    const revision = mounted.surface.session.packageRevision();
    const grip = mounted.grip();
    grip.dispatchEvent(new PointerEvent('pointerenter', { pointerId: 1, pointerType: 'mouse' }));
    // The grip also opens the menu, so it stays available and says why a move is refused.
    expect(grip.hasAttribute('aria-disabled')).toBe(false);
    const reason = grip.getAttribute('aria-description');
    expect(reason).toBeTruthy();
    expect(grip.dataset.tooltip).toBe(
      `Drag to move the column. Click for column options. ${reason}`
    );
    key(grip, { key: 'ArrowRight' });
    pointer(grip, 'pointerdown', mounted.edgeX('A1', 0) + 10);
    pointer(grip, 'pointermove', mounted.edgeX('A1', 3) - 2);
    expect(mounted.indicator()?.dataset.refused).toBe('true');
    pointer(grip, 'pointerup', mounted.edgeX('A1', 3) - 2);
    expect(mounted.surface.session.packageRevision()).toBe(revision);
    expect(mounted.surface.state().lastRejection).toBe(SUGGESTING_COLUMN_MOVE_REFUSAL);
  });

  test('view mode retires a focused grip and returns the focus to the pages', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    mounted.grip().focus();
    const selection = mounted.surface.state().selection;
    mounted.surface.setEditingMode('view');
    expect(mounted.pill()).toBeNull();
    expect(document.activeElement).toBe(mounted.pages);
    expect(mounted.surface.state().selection).toEqual(selection);
  });
});

describe('the column controls, after review', () => {
  /** A right-to-left table whose first row joins logical columns A and B. */
  const RTL_SPANNED =
    `<w:tbl><w:tblPr><w:bidiVisual/></w:tblPr>${GRID}` +
    tr(tc('AB1', '<w:gridSpan w:val="2"/>').replace('w:w="2000"', 'w:w="4000"') + tc('C1')) +
    `${row(2)}</w:tbl>`;

  test('in a right-to-left table with a spanning cell, the pill and the selection name the right column', () => {
    const mounted = mount(RTL_SPANNED);
    mounted.caretIn('A2');
    const occ = mounted.rowOf('A2');
    // Logical column A is painted rightmost.
    const pill = mounted.pill()!;
    const physical = occ.table.columnEdges.length - 2;
    expect(parseFloat(pill.style.left)).toBeCloseTo(
      (mounted.edgeX('A2', physical) + mounted.edgeX('A2', physical + 1)) / 2,
      0
    );
    pointer(mounted.grip(), 'pointerdown', 300);
    pointer(mounted.grip(), 'pointerup', 301);
    mounted.grip().click();
    const cells = mounted.surface.state().cellSelection!;
    // Row 2's cell A, painted rightmost; the span in row 1 widens the rectangle to B, never
    // to C on the painted left.
    const cellOf = (logical: number) =>
      occ.row.cells.find((cell) => cell.logicalGridColumn === logical)!.id;
    expect(cells.cellIds).toContain(cellOf(0));
    expect(cells.cellIds).not.toContain(cellOf(2));
  });

  test('a drag in a right-to-left table drops at the painted boundary', () => {
    const mounted = mount(RTL_TABLE);
    mounted.caretIn('C2');
    // Painted order is C, B, A. Drag C past A, to the painted right edge.
    const grip = mounted.grip();
    pointer(grip, 'pointerdown', mounted.edgeX('A2', 0) + 10);
    pointer(grip, 'pointermove', mounted.edgeX('A2', 0) + 40);
    pointer(grip, 'pointermove', mounted.edgeX('A2', 3) - 2);
    pointer(grip, 'pointerup', mounted.edgeX('A2', 3) - 2);
    expect(mounted.order()).toEqual(['C2', 'A2', 'B2']);
    mounted.surface.undo();
    expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
  });

  test('a drag over a grid with no open boundary refuses with a reason', () => {
    // A row with fewer cells than the grid: the move has no regular grid to work on.
    const irregular = `<w:tbl>${GRID}${row(1)}` + tr(tc('A2') + tc('B2')) + `</w:tbl>`;
    const mounted = mount(irregular);
    mounted.caretIn('A1');
    const revision = mounted.surface.session.packageRevision();
    const grip = mounted.grip();
    pointer(grip, 'pointerdown', mounted.edgeX('A1', 0) + 10);
    pointer(grip, 'pointermove', mounted.edgeX('A1', 0) + 60);
    pointer(grip, 'pointerup', mounted.edgeX('A1', 0) + 60);
    expect(mounted.surface.session.packageRevision()).toBe(revision);
    expect(mounted.surface.state().lastRejection).toBeTruthy();
  });

  test('the "+" inserts a column to the right in one undo step', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    mounted.pill()!.querySelector<HTMLButtonElement>('.docx-table-insert-column')!.click();
    expect(mounted.order()).toEqual(['A2', '', 'B2', 'C2']);
    mounted.surface.undo();
    expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
  });

  test('new names reach the pill without a relayout', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    const revision = mounted.surface.layout().revision;
    mounted.surface.setTableInteractionLabel((key) => `x:${key}`);
    expect(mounted.grip().getAttribute('aria-label')).toBe('x:table.columnGrip');
    expect(mounted.surface.layout().revision).toBe(revision);
  });

  test('a narrow first column moves its pill inward, clear of the row pill', () => {
    const narrow =
      '<w:tbl><w:tblGrid><w:gridCol w:w="300"/><w:gridCol w:w="4000"/></w:tblGrid>' +
      `${tr(tc('N1').replace('w:w="2000"', 'w:w="300"') + tc('W1'))}</w:tbl>`;
    const mounted = mount(narrow);
    mounted.caretIn('N1');
    const tableLeft = mounted.edgeX('N1', 0);
    // The column pill stays inside the table's side edge, 2px in, and the row pill hangs
    // fully outside it, 4px out: they never meet, also on the first row.
    expect(parseFloat(mounted.pill()!.style.left)).toBeGreaterThanOrEqual(tableLeft + 2);
    // The column pill stands above the top border, so it also clears the first row's pill.
    const tableTop = mounted.rowOf('N1').pageContentBox.y + mounted.rowOf('N1').table.box.y;
    expect(parseFloat(mounted.pill()!.style.top)).toBeLessThanOrEqual(
      tableTop - COLUMN_PILL_GAP_PX
    );
    const row = mounted.container.querySelector<HTMLElement>('.docx-table-row-controls')!;
    expect(row.dataset.side).toBe('left');
    expect(parseFloat(row.style.left)).toBeCloseTo(tableLeft - 4);
  });

  test('losing the pointer capture ends a press, so hover works again', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    const grip = mounted.grip();
    pointer(grip, 'pointerdown', mounted.edgeX('A1', 0) + 10);
    grip.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 9 }));
    mounted.hoverColumn('A1', 2);
    const pill = mounted.pill()!;
    expect(pill.dataset.hover).toBe('true');
    expect(parseFloat(pill.style.left)).toBeCloseTo(
      (mounted.edgeX('A1', 2) + mounted.edgeX('A1', 3)) / 2
    );
  });

  test('opening one handle menu closes the other', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    mounted.grip().click();
    expect(mounted.container.querySelectorAll('.docx-table-handle-menu')).toHaveLength(1);
    const rowGrip = mounted.container.querySelector<HTMLButtonElement>('.docx-table-row-handle')!;
    rowGrip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    rowGrip.click();
    const menus = mounted.container.querySelectorAll('.docx-table-handle-menu');
    expect(menus).toHaveLength(1);
    expect(mounted.grip().getAttribute('aria-expanded')).toBe('false');
  });

  test('a pointer choice returns the focus to the page', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    mounted.grip().click();
    const row = mounted
      .menu()!
      .querySelector<HTMLButtonElement>('[data-action="table.insertColumnLeft"]')!;
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(mounted.order()).toEqual(['A2', '', 'B2', 'C2']);
    expect(document.activeElement).toBe(mounted.pages);
  });

  test('destroying the surface with an open menu leaves no pill behind', async () => {
    const mounted = mount();
    mounted.caretIn('B2');
    mounted.grip().click();
    mounted.surface.destroy();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.container.querySelector('.docx-table-column-controls')).toBeNull();
    expect(mounted.container.querySelector('.docx-table-handle-menu')).toBeNull();
  });
});

describe('the column options menu', () => {
  const open = (mounted: ReturnType<typeof mount>) => {
    mounted.grip().click();
    const menu = mounted.menu()!;
    expect(menu.getAttribute('role')).toBe('menu');
    return menu;
  };
  const items = (menu: HTMLElement) =>
    [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
      (item) => item.dataset.action
    );

  test('lists insert, move, select, and delete, and opens with the focus on its first row', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    const menu = open(mounted);
    expect(items(menu)).toEqual([
      'table.insertColumnLeft',
      'table.insertColumnRight',
      'table.moveColumnLeft',
      'table.moveColumnRight',
      'table.selectColumn',
      'table.deleteColumn',
    ]);
    expect(mounted.grip().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(menu.querySelector('[role="menuitem"]'));
    expect(
      menu.querySelector('[data-action="table.deleteColumn"]')!.getAttribute('data-destructive')
    ).toBe('true');
  });

  test('Up, Down, Home, and End move the focus; Escape closes and returns it', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    const menu = open(mounted);
    const rows = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    key(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    key(menu, { key: 'End' });
    expect(document.activeElement).toBe(rows.at(-1));
    key(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[0]);
    key(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows.at(-1));
    key(menu, { key: 'Escape' });
    expect(mounted.menu()).toBeNull();
    expect(document.activeElement).toBe(mounted.grip());
    expect(mounted.grip().getAttribute('aria-expanded')).toBe('false');
  });

  test('a press outside closes the menu without a change', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    const before = mounted.texts();
    open(mounted);
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(mounted.menu()).toBeNull();
    expect(mounted.texts()).toEqual(before);
  });

  test('move and delete run as single undoable edits', () => {
    const mounted = mount();
    mounted.caretIn('B2');
    open(mounted)
      .querySelector<HTMLButtonElement>('[data-action="table.moveColumnRight"]')!
      .click();
    expect(mounted.order()).toEqual(['A2', 'C2', 'B2']);
    mounted.surface.undo();
    expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
    mounted.caretIn('B2');
    open(mounted).querySelector<HTMLButtonElement>('[data-action="table.deleteColumn"]')!.click();
    expect(mounted.order()).toEqual(['A2', 'C2']);
    // The deleted column's pill is gone, so the focus returns to the pages.
    expect(document.activeElement).not.toBe(mounted.grip());
    expect(mounted.pill()?.contains(document.activeElement) ?? false).toBe(false);
    mounted.surface.undo();
    expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
  });

  test('marks a move it would refuse as unavailable, with the reason', () => {
    const mounted = mount();
    mounted.caretIn('A2');
    const left = open(mounted).querySelector<HTMLButtonElement>(
      '[data-action="table.moveColumnLeft"]'
    )!;
    expect(left.getAttribute('aria-disabled')).toBe('true');
    const right = mounted
      .menu()!
      .querySelector<HTMLButtonElement>('[data-action="table.moveColumnRight"]')!;
    expect(right.hasAttribute('aria-disabled')).toBe(false);
  });

  test('the "+", insert, and delete suggest the column in suggesting mode', () => {
    // A suggested column marks each cell: `w:cellIns` or `w:cellDel` (17.13.5.2, 17.13.5.1).
    const actions = {
      '+': ['cellIns', ['A2', 'B2', '', 'C2']],
      insertColumnLeft: ['cellIns', ['A2', '', 'B2', 'C2']],
      insertColumnRight: ['cellIns', ['A2', 'B2', '', 'C2']],
      deleteColumn: ['cellDel', ['A2', 'B2', 'C2']],
    } as const;
    for (const [action, [mark, order]] of Object.entries(actions)) {
      const mounted = mount(TABLE, { editingMode: 'suggest' });
      mounted.caretIn('B2');
      const button =
        action === '+'
          ? mounted.pill()!.querySelector<HTMLButtonElement>('.docx-table-insert-column')!
          : open(mounted).querySelector<HTMLButtonElement>(`[data-action="table.${action}"]`)!;
      expect(button.hasAttribute('aria-disabled')).toBe(false);
      button.click();
      expect(mounted.order()).toEqual([...order]);
      const marks = serializeOoxmlPart(mounted.surface.session.part()).match(/<w:cell(Ins|Del) /g);
      expect(marks).toEqual(Array(3).fill(`<w:${mark} `));
      mounted.surface.undo();
      expect(mounted.order()).toEqual(['A2', 'B2', 'C2']);
      expect(serializeOoxmlPart(mounted.surface.session.part())).not.toMatch(/<w:cell(Ins|Del) /);
    }
  });

  test('a column in a merged cell is unavailable in suggesting mode, with the reason', () => {
    const mounted = mount(SPANNED, { editingMode: 'suggest' });
    mounted.caretIn('A2');
    const revision = mounted.surface.session.packageRevision();
    const insert = mounted.pill()!.querySelector<HTMLButtonElement>('.docx-table-insert-column')!;
    insert.focus();
    expect(insert.getAttribute('aria-disabled')).toBe('true');
    expect(insert.getAttribute('aria-description')).toContain('Turn off suggesting');
    insert.click();
    const remove = open(mounted).querySelector<HTMLButtonElement>(
      '[data-action="table.deleteColumn"]'
    )!;
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    remove.click();
    expect(mounted.surface.state().lastRejection).toBe(SUGGESTING_MERGED_COLUMN_REFUSAL);
    expect(mounted.surface.session.packageRevision()).toBe(revision);
  });
});

describe('the column controls of a table split across pages', () => {
  test('follow the caret to the fragment on a later page', () => {
    const many = Array.from({ length: 80 }, (_, index) => row(index + 1)).join('');
    const mounted = mount(`<w:tbl>${GRID}${many}</w:tbl>`);
    mounted.caretIn('B70');
    const occ = mounted.rowOf('B70');
    expect(occ.pageIndex).toBeGreaterThan(0);
    const pill = mounted.pill()!;
    const page = mounted.surface.layout().pages[occ.pageIndex]!;
    // The pill is above the top border of that page's table fragment, not page 1's.
    expect(parseFloat(pill.style.top)).toBeCloseTo(
      page.contentBox.y + occ.table.box.y - COLUMN_PILL_GAP_PX
    );
    key(mounted.grip(), { key: 'ArrowRight' });
    expect(mounted.order('A70')).toEqual(['A70', 'C70', 'B70']);
    mounted.surface.undo();
    expect(mounted.order('A70')).toEqual(['A70', 'B70', 'C70']);
  });
});

describe('the column controls with a page header table', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const HEADER_TABLE = `<w:tbl>${GRID}${tr(tc('H1') + tc('H2') + tc('H3'))}</w:tbl>`;

  /** A body table over two pages, under a page header (`w:hdr`, ECMA-376 §17.10.4) table. */
  function headerDocx(): Uint8Array {
    const many = Array.from({ length: 80 }, (_, index) => row(index + 1)).join('');
    return zipSync({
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
      'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${HEADER_TABLE}${p('')}</w:hdr>`),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:tbl>${GRID}${many}</w:tbl>${p('')}` +
          '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/></w:sectPr></w:body></w:document>'
      ),
    });
  }

  test('a nested table is inside its outer table; a header table above a fragment is not', () => {
    const outer = { origin: { x: 72, y: 100 }, box: { x: 0, y: 0, width: 300, height: 200 } };
    const nested = { origin: { x: 72, y: 100 }, box: { x: 10, y: 20, width: 100, height: 40 } };
    const header = { origin: { x: 72, y: 36 }, box: { x: 0, y: 0, width: 300, height: 64 } };
    expect(tableFragmentWithin(nested, outer)).toBe(true);
    expect(tableFragmentWithin(header, outer)).toBe(false);
    expect(tableFragmentWithin(outer, nested)).toBe(false);
  });

  test('a header table hovered on a later page shows its pill on that page', () => {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const result = mountPaginatedSurface(container, headerDocx(), { scale: 1, author: 'Mover' });
    if (!result.ok) throw new Error(result.reason);
    const pages = container.querySelector<HTMLElement>('.docx-pages')!;
    Object.defineProperty(pages, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000 }),
    });
    const occ = tableInteractionIndex(result.surface.layout()).occurrences.find(
      (candidate) => candidate.pageIndex === 1 && candidate.table.tableId.includes('header1')
    )!;
    expect(occ).toBeDefined();
    const left = occ.pageContentBox.x + occ.table.box.x;
    const top = occ.pageContentBox.y + occ.table.box.y;
    pages.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: left + (occ.table.columnEdges[0]! + occ.table.columnEdges[1]!) / 2,
        clientY: top + 4,
      })
    );
    const pill = container.querySelector<HTMLElement>('.docx-table-column-controls')!;
    expect(pill.dataset.tableId).toBe(occ.table.tableId);
    // Above that page's header table, not the first page's.
    expect(parseFloat(pill.style.top)).toBeCloseTo(
      columnPillBottomY(top, result.surface.layout().pages[1]!.box.y, 0)
    );
  });
});
