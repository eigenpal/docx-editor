// The row grip: a drag drops the row at the nearest open boundary, a press selects the row and
// opens the row menu, and Up or Down on the focused grip moves the row one step.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { tableInteractionIndex } from '../../layout/semantic-table-interaction.ts';
import {
  nearestRowDropSlot,
  rowDropSlots,
  rowPillInnerX,
  ROW_PILL_GAP_PX,
  type RowDropSlot,
} from '../surface-table-row-handle.ts';
import { MOVE_BODY_ROWS_ABOVE_HEADER, MOVE_ROWS_SPLIT_MERGE } from '../table-move-plan.ts';
import { isRowMoveChord } from '../surface-table-tab.ts';

const tc = (text: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(text)}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const GRID = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const rows = (labels: string) => [...labels].map((l) => tr(tc(`${l}1`) + tc(`${l}2`))).join('');
const TABLE = `<w:tbl>${GRID}${rows('ABCD')}</w:tbl>`;

const mountedContainers: HTMLElement[] = [];
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const container of mountedContainers.splice(0)) container.remove();
});

function mount(body = p('before') + TABLE + p('after')) {
  const container = document.createElement('div');
  document.body.append(container);
  mountedContainers.push(container);
  const result = mountPaginatedSurface(container, docx(body), { scale: 1, author: 'Mover' });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const surface = result.surface;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
  });
  const caretIn = (text: string) => {
    const paragraphId = surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  };
  const grip = () => container.querySelector<HTMLButtonElement>('.docx-table-row-handle');
  const indicator = () => container.querySelector<HTMLElement>('.docx-table-row-drop-indicator');
  return { surface, caretIn, grip, indicator };
}

/** Each row's second-cell text, in table order: a merge continuation paints no first cell. */
function rowOrder(surface: PaginatedSurface): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const occ of tableInteractionIndex(surface.layout()).occurrences) {
    if (seen.has(occ.row.id)) continue;
    seen.add(occ.row.id);
    const block = occ.row.cells.at(-1)!.blocks[0]!;
    out.push(
      block.kind === 'paragraph' ? paragraphTextFromLayout(surface.layout(), block.paragraphId) : ''
    );
  }
  return out;
}

/** Sheet y of the top edge of the row whose second cell reads `text`. */
function rowTop(surface: PaginatedSurface, text: string): number {
  const occ = tableInteractionIndex(surface.layout()).occurrences.find((candidate) => {
    const block = candidate.row.cells.at(-1)!.blocks[0]!;
    return (
      block.kind === 'paragraph' &&
      paragraphTextFromLayout(surface.layout(), block.paragraphId) === text
    );
  })!;
  return occ.pageContentBox.y + occ.row.box.y;
}

function pointer(target: Element, type: string, clientY: number): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 9,
      pointerType: 'mouse',
      clientX: 80,
      clientY,
    })
  );
}

describe('the row grip', () => {
  test('follows the caret row and names itself', () => {
    const { surface, caretIn, grip } = mount();
    caretIn('C1');
    expect(grip()).not.toBeNull();
    expect(grip()!.getAttribute('aria-label')).toBe('Drag to move the row. Click for row options.');
    const rowId = grip()!.dataset.rowId;
    caretIn('A2');
    expect(grip()!.dataset.rowId).not.toBe(rowId);
    surface.setEditingMode('view');
    expect(grip()).toBeNull();
  });

  test('a drag drops the row at the nearest boundary and undoes in one step', () => {
    const { surface, caretIn, grip, indicator } = mount();
    caretIn('D1');
    const target = rowTop(surface, 'B2');
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointermove', 320);
    pointer(grip()!, 'pointermove', target + 1);
    expect(indicator()).not.toBeNull();
    expect(parseFloat(indicator()!.style.top)).toBeCloseTo(target - 1);
    pointer(grip()!, 'pointerup', target + 1);
    expect(rowOrder(surface)).toEqual(['A2', 'D2', 'B2', 'C2']);
    expect(indicator()).toBeNull();
    surface.undo();
    expect(rowOrder(surface)).toEqual(['A2', 'B2', 'C2', 'D2']);
  });

  test('a drop at its own place changes nothing; Escape cancels', () => {
    const { surface, caretIn, grip, indicator } = mount();
    caretIn('B1');
    const revision = surface.session.packageRevision();
    const own = rowTop(surface, 'B2');
    pointer(grip()!, 'pointerdown', own + 5);
    pointer(grip()!, 'pointermove', own + 40);
    pointer(grip()!, 'pointermove', own + 1);
    expect(indicator()).toBeNull();
    pointer(grip()!, 'pointerup', own + 1);
    expect(surface.session.packageRevision()).toBe(revision);
    pointer(grip()!, 'pointerdown', own + 5);
    pointer(grip()!, 'pointermove', rowTop(surface, 'D2') + 1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(indicator()).toBeNull();
    pointer(grip()!, 'pointerup', rowTop(surface, 'D2') + 1);
    expect(surface.session.packageRevision()).toBe(revision);
  });

  test('a press selects the whole row and opens the row menu; a second press closes it', () => {
    const { surface, caretIn, grip } = mount();
    caretIn('C2');
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointerup', 301);
    // The browser sends `click` after a press without a drag.
    grip()!.click();
    expect(document.querySelector('.docx-table-handle-menu')).not.toBeNull();
    expect(grip()!.getAttribute('aria-expanded')).toBe('true');
    const cells = surface.state().cellSelection;
    expect(cells?.cellIds).toHaveLength(2);
    expect(cells?.rows).toEqual({ from: 2, to: 2 });
    // Selected as a row: a paste of copied rows goes above it (#2751).
    expect(cells?.selectedAsRows).toBe(true);
    grip()!.click();
    expect(document.querySelector('.docx-table-handle-menu')).toBeNull();
    expect(grip()!.getAttribute('aria-expanded')).toBe('false');
  });

  test('a drag does not open the menu', () => {
    const { caretIn, grip, surface } = mount();
    caretIn('D1');
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointermove', 320);
    pointer(grip()!, 'pointermove', rowTop(surface, 'B2') + 1);
    pointer(grip()!, 'pointerup', rowTop(surface, 'B2') + 1);
    grip()!.click();
    expect(document.querySelector('.docx-table-handle-menu')).toBeNull();
  });

  test('Enter opens the menu on the focused grip, and Escape returns the focus to it', () => {
    const { caretIn, grip } = mount();
    caretIn('B1');
    grip()!.focus();
    grip()!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    const menu = document.querySelector<HTMLElement>('.docx-table-handle-menu')!;
    expect(menu).not.toBeNull();
    expect(document.activeElement).toBe(menu.querySelector('[role="menuitem"]'));
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement).toBe(grip());
  });

  test('Up and Down on the focused grip move the row and keep focus on it', () => {
    const { surface, caretIn, grip } = mount();
    caretIn('C1');
    const handle = grip()!;
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(rowOrder(surface)).toEqual(['A2', 'C2', 'B2', 'D2']);
    grip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(rowOrder(surface)).toEqual(['C2', 'A2', 'B2', 'D2']);
    expect(document.activeElement).toBe(grip());
  });

  test('the grip takes a body row out past the header rows, and refuses a drop between them', () => {
    const header = (cells: string) => `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cells}</w:tr>`;
    const headed =
      `<w:tbl>${GRID}${header(tc('A1') + tc('A2'))}${header(tc('B1') + tc('B2'))}` +
      `${rows('CD')}</w:tbl>`;
    const { surface, caretIn, grip } = mount(p('before') + headed + p('after'));
    caretIn('C1');
    const handle = grip()!;
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    // The row leaves past the header rows and the paragraph above, as a table of its own.
    expect(rowOrder(surface)).toEqual(['C2', 'A2', 'B2', 'D2']);
  });

  test('a drop of a body row between the header rows is refused, and the indicator says why', () => {
    const header = (cells: string) => `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cells}</w:tr>`;
    const headed =
      `<w:tbl>${GRID}${header(tc('A1') + tc('A2'))}${header(tc('B1') + tc('B2'))}` +
      `${rows('CD')}</w:tbl>`;
    const { surface, caretIn, grip, indicator } = mount(p('before') + headed + p('after'));
    caretIn('D1');
    const revision = surface.session.packageRevision();
    const between = rowTop(surface, 'B2');
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointermove', 320);
    pointer(grip()!, 'pointermove', between);
    expect(indicator()?.dataset.refused).toBe('true');
    expect(indicator()?.title).toBe(MOVE_BODY_ROWS_ABOVE_HEADER);
    pointer(grip()!, 'pointerup', between);
    expect(surface.session.packageRevision()).toBe(revision);
  });

  test('Down on the grip of a last row lands it below the next table header row', () => {
    const header = (cells: string) => `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cells}</w:tr>`;
    const first = `<w:tbl>${GRID}${rows('AB')}</w:tbl>`;
    const second = `<w:tbl>${GRID}${header(tc('X1') + tc('X2'))}${rows('Y')}</w:tbl>`;
    const { surface, caretIn, grip } = mount(p('before') + first + p('mid') + second + p('after'));
    caretIn('B1');
    const handle = grip()!;
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(rowOrder(surface)).toEqual(['A2', 'X2', 'B2', 'Y2']);
    expect(document.activeElement).toBe(grip());
    // Up takes the row back past the header row, into its table.
    grip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(rowOrder(surface)).toEqual(['A2', 'B2', 'X2', 'Y2']);
    // One undo step takes back each two-step move.
    surface.undo();
    expect(rowOrder(surface)).toEqual(['A2', 'X2', 'B2', 'Y2']);
    surface.undo();
    expect(rowOrder(surface)).toEqual(['A2', 'B2', 'X2', 'Y2']);
  });

  test('a row passes a merge group as one, and no boundary inside it is offered', () => {
    const merged =
      `<w:tbl>${GRID}${rows('A')}` +
      tr(tc('B1', '<w:vMerge w:val="restart"/>') + tc('B2')) +
      tr(tc('', '<w:vMerge/>') + tc('C2')) +
      `${rows('D')}</w:tbl>`;
    const { surface, caretIn, grip } = mount(p('before') + merged + p('after'));
    caretIn('D1');
    const inside = rowTop(surface, 'C2');
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointermove', 320);
    // Just above the boundary inside the merge: that boundary is closed, so the nearest
    // open one is above the merge head, and the row lands there instead of splitting it.
    pointer(grip()!, 'pointermove', inside - 1);
    pointer(grip()!, 'pointerup', inside - 1);
    expect(rowOrder(surface)).toEqual(['A2', 'D2', 'B2', 'C2']);
  });
  test('a row of a vertical merge does not drag, and the indicator says why', () => {
    const merged =
      `<w:tbl>${GRID}${rows('A')}` +
      tr(tc('B1', '<w:vMerge w:val="restart"/>') + tc('B2')) +
      tr(tc('', '<w:vMerge/>') + tc('C2')) +
      `${rows('D')}</w:tbl>`;
    const { surface, caretIn, grip, indicator } = mount(p('before') + merged + p('after'));
    caretIn('C2');
    const revision = surface.session.packageRevision();
    const below = rowTop(surface, 'D2') + 30;
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointermove', 320);
    pointer(grip()!, 'pointermove', below);
    expect(indicator()?.dataset.refused).toBe('true');
    expect(indicator()?.title).toBe(MOVE_ROWS_SPLIT_MERGE);
    pointer(grip()!, 'pointerup', below);
    expect(surface.session.packageRevision()).toBe(revision);
    expect(rowOrder(surface)).toEqual(['A2', 'B2', 'C2', 'D2']);
  });
});

describe('isRowMoveChord', () => {
  const key = (init: KeyboardEventInit) =>
    new KeyboardEvent('keydown', { key: 'ArrowUp', ...init });

  test('is Control+Shift on Apple platforms, where Option+Shift extends the selection', () => {
    expect(isRowMoveChord(key({ ctrlKey: true, shiftKey: true }), true)).toBe(true);
    expect(isRowMoveChord(key({ altKey: true, shiftKey: true }), true)).toBe(false);
    expect(isRowMoveChord(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isRowMoveChord(key({ ctrlKey: true, altKey: true, shiftKey: true }), true)).toBe(false);
  });

  test('is Alt+Shift elsewhere, and only on Up and Down', () => {
    expect(isRowMoveChord(key({ altKey: true, shiftKey: true }), false)).toBe(true);
    expect(isRowMoveChord(key({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isRowMoveChord(key({ altKey: true }), false)).toBe(false);
    expect(
      isRowMoveChord(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, shiftKey: true }),
        false
      )
    ).toBe(false);
  });
});

describe('Alt+Shift+Up and Alt+Shift+Down', () => {
  const press = (key: string) =>
    document.querySelector('.docx-pages')!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );

  test('move the caret row in a table, and keep their selection meaning outside one', () => {
    const { surface, caretIn } = mount();
    caretIn('C1');
    press('ArrowUp');
    expect(rowOrder(surface)).toEqual(['A2', 'C2', 'B2', 'D2']);
    press('ArrowDown');
    press('ArrowDown');
    expect(rowOrder(surface)).toEqual(['A2', 'B2', 'D2', 'C2']);
    // At the bottom the row leaves the table, past the paragraph after it, and stays last.
    press('ArrowDown');
    expect(rowOrder(surface)).toEqual(['A2', 'B2', 'D2', 'C2']);
    const tables = tableInteractionIndex(surface.layout()).occurrences.map(
      (occ) => occ.table.tableId
    );
    expect(new Set(tables).size).toBe(2);
    const revision = surface.session.packageRevision();
    caretIn('before');
    press('ArrowDown');
    expect(surface.session.packageRevision()).toBe(revision);
    // A read-only view keeps the keys for the selection.
    surface.setEditingMode('view');
    caretIn('B1');
    press('ArrowUp');
    expect(surface.session.packageRevision()).toBe(revision);
  });
});

describe('the row grip on a table split across pages', () => {
  // A table (`w:tbl`, `CT_Tbl`, ECMA-376 §17.4.37) that flows onto a second page.
  const LONG = `<w:tbl>${GRID}${Array.from({ length: 70 }, (_, i) =>
    tr(tc(`R${i + 1}a`) + tc(`R${i + 1}b`))
  ).join('')}</w:tbl>`;

  /** The last row painted on the first page, and the sheet y of its bottom edge. */
  function lastRowOnFirstPage(surface: PaginatedSurface) {
    const occ = tableInteractionIndex(surface.layout())
      .occurrences.filter((candidate) => candidate.pageIndex === 0)
      .at(-1)!;
    return { occ, bottom: occ.pageContentBox.y + occ.row.box.y + occ.row.box.height };
  }

  test('offers the boundary below the last row of a page, on that page', () => {
    const { surface } = mount(p('before') + LONG + p('after'));
    const { occ, bottom } = lastRowOnFirstPage(surface);
    expect(occ.row.hasContinuation ?? false).toBe(false);
    const open = Array.from({ length: 71 }, () => true);
    const slots = rowDropSlots(surface.layout(), occ.table.tableId, open);
    const below = slots.filter((slot) => slot.boundary === occ.row.rowIndex + 1);
    // The same boundary is painted twice: below the row, and at the top of the next page.
    expect(below.map((slot) => slot.pageIndex).sort()).toEqual([0, 1]);
    const nearest = nearestRowDropSlot(slots, 80, bottom - 2, () => 0);
    expect(nearest?.boundary).toBe(occ.row.rowIndex + 1);
    expect(nearest?.pageIndex).toBe(0);
  });

  test('a drop near the bottom of a page lands below the last row there', () => {
    const { surface, caretIn, grip, indicator } = mount(p('before') + LONG + p('after'));
    const { occ, bottom } = lastRowOnFirstPage(surface);
    const last = `R${occ.row.rowIndex + 1}b`;
    caretIn('R1b');
    pointer(grip()!, 'pointerdown', 300);
    pointer(grip()!, 'pointermove', 320);
    // Inside the last row, nearer its bottom edge than its top edge.
    pointer(grip()!, 'pointermove', bottom - occ.row.box.height * 0.3);
    expect(parseFloat(indicator()!.style.top)).toBeCloseTo(bottom - 1);
    pointer(grip()!, 'pointerup', bottom - occ.row.box.height * 0.3);
    const order = rowOrder(surface);
    expect(order[order.indexOf('R1b') - 1]).toBe(last);
    surface.undo();
    expect(rowOrder(surface)[0]).toBe('R1b');
  });
});

describe('nearestRowDropSlot', () => {
  const slot = (boundary: number, y: number, pageIndex = 0): RowDropSlot => ({
    boundary,
    pageIndex,
    x: 0,
    y,
    width: 100,
    origin: { x: 0, y: 0, width: 100, height: 100 },
  });

  test('picks the nearest line', () => {
    const slots = [slot(0, 0), slot(1, 20), slot(2, 40)];
    expect(nearestRowDropSlot(slots, 50, 27, () => 0)?.boundary).toBe(1);
    expect(nearestRowDropSlot(slots, 50, 35, () => 0)?.boundary).toBe(2);
    expect(nearestRowDropSlot([], 0, 0, () => 0)).toBeNull();
  });
});

describe('the row pill beside a narrow page margin', () => {
  test('it sits outside the table edge, and moves inward only to stay inside the layer', () => {
    // A wide margin: the pill's inner side is the gap outside the left edge.
    expect(rowPillInnerX(96, 500, false, 47, 800)).toBe(96 - ROW_PILL_GAP_PX);
    // A margin narrower than the pill: its outer side stays on the layer's left edge.
    expect(rowPillInnerX(44, 400, false, 47, 408)).toBe(47);
    // A right-to-left table: outside the right edge, and inside the layer's right edge.
    expect(rowPillInnerX(100, 600, true, 47, 800)).toBe(600 + ROW_PILL_GAP_PX);
    expect(rowPillInnerX(20, 380, true, 47, 408)).toBe(408 - 47);
  });
});
