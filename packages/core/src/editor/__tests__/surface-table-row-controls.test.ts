// The row controls: one horizontal pill outside the table's edge, centered on the hovered row,
// with the row's grip, which also opens the row menu, and its "+". A row is a `w:tr` (ECMA-376 Part 1, 17.4.78). The bar has no
// delete button: delete stays in the context menu (#2601).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { mountPaginatedSurface, type PaginatedSurfaceOptions } from '../paginated-surface.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import {
  tableInteractionIndex,
  type TableInteractionOccurrence,
} from '../../layout/semantic-table-interaction.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { planTableCommand, type TableCommandPlan } from '../table-command-plan.ts';

const tc = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const GRID = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const rows = (labels: string) =>
  [...labels].map((l) => tr(tc(p(`${l}1`)) + tc(p(`${l}2`)))).join('');
const TABLE = `<w:tbl>${GRID}${rows('ABC')}</w:tbl>`;
const RTL_TABLE = `<w:tbl><w:tblPr><w:bidiVisual/></w:tblPr>${GRID}${rows('ABC')}</w:tbl>`;
const NESTED =
  `<w:tbl><w:tblPr><w:tblInd w:w="720" w:type="dxa"/></w:tblPr>${GRID}` +
  tr(tc(`<w:tbl>${GRID}${rows('I')}</w:tbl>${p('after inner')}`) + tc(p('right'))) +
  '</w:tbl>';

const containers: HTMLElement[] = [];
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const container of containers.splice(0)) container.remove();
});

function mount(body: string, options: PaginatedSurfaceOptions = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(p('before') + body + p('after')), {
    scale: 1,
    ...options,
  });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const surface = result.surface;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 2000, bottom: 2000, width: 2000, height: 2000 }),
  });
  pages.focus();
  const scale = options.scale ?? 1;
  /** The painted occurrence of the row whose first cell reads `text`. */
  const rowOf = (text: string): TableInteractionOccurrence =>
    tableInteractionIndex(surface.layout()).occurrences.find((occ) => {
      const block = occ.row.cells[0]?.blocks[0];
      return (
        block?.kind === 'paragraph' &&
        paragraphTextFromLayout(surface.layout(), block.paragraphId) === text
      );
    })!;
  const move = (sheetX: number, sheetY: number) =>
    pages.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: sheetX * scale,
        clientY: sheetY * scale,
      })
    );
  /** Move the pointer into the row whose first cell reads `text`. */
  const hoverRow = (text: string) => {
    const occ = rowOf(text);
    move(
      occ.pageContentBox.x + occ.table.box.x + 10,
      occ.pageContentBox.y + occ.row.box.y + occ.row.box.height / 2
    );
  };
  const bar = () => container.querySelector<HTMLElement>('.docx-table-row-controls');
  const insert = () => bar()!.querySelector<HTMLButtonElement>('.docx-table-insert-row')!;
  const grip = () => bar()!.querySelector<HTMLButtonElement>('.docx-table-row-handle')!;
  const texts = () =>
    surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));
  /** Delete the caret's row with the `deleteRow` command, as the context menu does. */
  const deleteCaretRow = () => {
    const state = surface.state();
    const plan = planTableCommand({
      command: { type: 'deleteRow' },
      part: surface.session.part(),
      layout: surface.layout(),
      storeRevision: surface.session.packageRevision(),
      selection: state.selection,
      cellSelection: state.cellSelection,
      themeColors: surface.session.documentThemeColors(),
      editable: true,
      viewing: false,
    });
    expect(surface.applyTableCommandPlan(plan).ok).toBe(true);
  };
  return {
    surface,
    container,
    pages,
    rowOf,
    move,
    hoverRow,
    bar,
    insert,
    grip,
    texts,
    deleteCaretRow,
  };
}

describe('the row controls', () => {
  test('are one bar: no second grip, no second row "+", and no delete button', () => {
    const mounted = mount(TABLE);
    // A cell selection over two rows, and the pointer on the table's left edge, where a row
    // "+" used to be painted beside a separate grip and overlapped it.
    const a = mounted.rowOf('A1');
    const b = mounted.rowOf('B1');
    mounted.surface.setSelection({
      anchor: { paragraphId: paragraphIdOf(a), offset: 0 },
      head: { paragraphId: paragraphIdOf(b), offset: 0 },
    });
    mounted.move(
      b.pageContentBox.x + b.table.box.x + 1,
      b.pageContentBox.y + b.row.box.y + b.row.box.height / 2
    );
    const { container } = mounted;
    expect(container.querySelectorAll('.docx-table-row-controls')).toHaveLength(1);
    for (const selector of ['.docx-table-row-handle', '.docx-table-insert-row']) {
      const found = container.querySelectorAll(selector);
      expect(found).toHaveLength(1);
      expect(found[0]!.parentElement).toBe(mounted.bar());
    }
    expect(mounted.bar()!.dataset.rowId).toBe(b.row.id);
    expect(container.querySelector('.docx-table-delete-row')).toBeNull();
    expect(container.querySelector('.docx-table-row-options')).toBeNull();
    // Grip and "+", left to right in one horizontal pill.
    expect([...mounted.bar()!.children].map((child) => child.className)).toEqual([
      'docx-table-row-handle',
      'docx-table-insert-row',
    ]);
    expect(mounted.grip().getAttribute('aria-haspopup')).toBe('menu');
  });

  test('hang outside the left edge, a gap away, at the row middle, at every zoom', () => {
    for (const scale of [1, 2]) {
      const mounted = mount(TABLE, { scale });
      mounted.hoverRow('B1');
      const occ = mounted.rowOf('B1');
      const bar = mounted.bar()!;
      expect(bar.dataset.side).toBe('left');
      expect(bar.dataset.hover).toBe('true');
      // The gap is in CSS pixels, the same at every zoom.
      expect(parseFloat(bar.style.left)).toBeCloseTo(
        (occ.pageContentBox.x + occ.table.box.x) * scale - 4
      );
      // The stylesheet hangs the pill from this point by its right side, centered on the row.
      const rowMiddle = (occ.pageContentBox.y + occ.row.box.y + occ.row.box.height / 2) * scale;
      expect(parseFloat(bar.style.top)).toBeCloseTo(rowMiddle);
    }
  });

  test('hang outside the right edge of a visually right-to-left table', () => {
    const mounted = mount(RTL_TABLE);
    mounted.hoverRow('B1');
    const occ = mounted.rowOf('B1');
    const bar = mounted.bar()!;
    expect(bar.dataset.side).toBe('right');
    expect(parseFloat(bar.style.left)).toBeCloseTo(
      occ.pageContentBox.x + occ.table.box.x + occ.table.box.width + 4
    );
  });

  test('are seen only for a hovered row; the caret row keeps a transparent bar', () => {
    const mounted = mount(TABLE);
    mounted.surface.setSelection({
      anchor: { paragraphId: paragraphIdOf(mounted.rowOf('C1')), offset: 0 },
      head: { paragraphId: paragraphIdOf(mounted.rowOf('C1')), offset: 0 },
    });
    expect(mounted.bar()!.dataset.hover).toBe('false');
    mounted.hoverRow('A1');
    expect(mounted.bar()!.dataset.hover).toBe('true');
    expect(mounted.bar()!.dataset.rowId).toBe(mounted.rowOf('A1').row.id);
  });

  test('the "+" inserts a row below the hovered row in one undo step', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('A1');
    mounted.insert().click();
    expect(mounted.texts()).toEqual([
      'before',
      'A1',
      'A2',
      '',
      '',
      'B1',
      'B2',
      'C1',
      'C2',
      'after',
    ]);
    mounted.surface.undo();
    expect(mounted.texts()).toEqual(['before', 'A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'after']);
  });

  test('a pointer press on a button keeps the focus and the selection in the page', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('A1');
    const before = mounted.surface.state().selection;
    mounted
      .insert()
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(mounted.pages);
    expect(mounted.surface.state().selection).toEqual(before);
  });

  test('a focused button keeps its row while the pointer crosses another row', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('A1');
    const rowId = mounted.rowOf('A1').row.id;
    mounted.insert().focus();
    mounted.hoverRow('C1');
    expect(mounted.bar()!.dataset.rowId).toBe(rowId);
    expect(document.activeElement).toBe(mounted.insert());
    // A button's Enter and Space dispatch `click`.
    mounted.insert().click();
    expect(mounted.texts().slice(0, 5)).toEqual(['before', 'A1', 'A2', '', '']);
  });

  test('deleting the focused row returns the focus to the page', () => {
    const mounted = mount(TABLE);
    const a1 = paragraphIdOf(mounted.rowOf('A1'));
    mounted.surface.setSelection({
      anchor: { paragraphId: a1, offset: 0 },
      head: { paragraphId: a1, offset: 0 },
    });
    // No pointer: the caret's row keeps a transparent bar, which the keyboard reaches.
    expect(mounted.bar()!.dataset.hover).toBe('false');
    mounted.grip().focus();
    mounted.deleteCaretRow();
    expect(mounted.texts()).toEqual(['before', 'B1', 'B2', 'C1', 'C2', 'after']);
    // The grip does not turn into the next row's grip under the focus.
    expect(document.activeElement).toBe(mounted.pages);
  });

  test('the "+" moves the caret into the new row', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('A1');
    mounted.insert().click();
    const head = mounted.surface.state().selection.head.paragraphId;
    const text = paragraphTextOf(mounted.surface.session.part(), head);
    expect(text).toBe('');
    expect(mounted.texts().indexOf('B1')).toBeGreaterThan(3);
  });

  test('beside the table, the pointer keeps the hovered row but does not pick a new one', () => {
    const mounted = mount(TABLE);
    const occ = mounted.rowOf('B1');
    const left = occ.pageContentBox.x + occ.table.box.x;
    const midY = occ.pageContentBox.y + occ.row.box.y + occ.row.box.height / 2;
    mounted.move(left - 30, midY);
    expect(mounted.bar()?.dataset.hover ?? 'false').toBe('false');
    mounted.hoverRow('B1');
    mounted.move(left - 30, midY);
    expect(mounted.bar()!.dataset.hover).toBe('true');
    expect(mounted.bar()!.dataset.rowId).toBe(occ.row.id);
  });

  test('viewing mode removes the bar, and a click on a stale button does nothing', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('A1');
    const stale = mounted.insert();
    stale.focus();
    mounted.surface.setEditingMode('view');
    expect(mounted.bar()).toBeNull();
    expect(document.activeElement).toBe(mounted.pages);
    stale.click();
    expect(mounted.texts()).toEqual(['before', 'A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'after']);
  });

  test('a nested row takes the inner table', () => {
    const mounted = mount(NESTED);
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    mounted.hoverRow('I1');
    const inner = mounted.rowOf('I1');
    expect(mounted.bar()!.dataset.tableId).toBe(inner.table.tableId);
    mounted.insert().click();
    expect(mounted.texts()).toContain('I1');
    expect(mounted.rowOf('I1').table.tableId).toBe(inner.table.tableId);
    expect(
      tableInteractionIndex(mounted.surface.layout()).occurrences.filter(
        (occ) => occ.table.tableId === inner.table.tableId
      )
    ).toHaveLength(2);
  });

  test('the buttons take their localized names, and the tooltip names them', () => {
    const labels: Record<string, string> = {
      'table.rowGrip': 'grip-label',
      'table.insertRowBelow': 'insert-label',
    };
    const mounted = mount(TABLE, { tableInteractionLabel: (key) => labels[key] ?? key });
    mounted.hoverRow('A1');
    const grip = mounted.bar()!.querySelector<HTMLButtonElement>('.docx-table-row-handle')!;
    expect(grip.getAttribute('aria-label')).toBe('grip-label');
    expect(mounted.insert().getAttribute('aria-label')).toBe('insert-label');
    for (const button of [grip, mounted.insert()]) {
      // The stylesheet's tooltip opens away from the table; a native one would cover it.
      expect(button.hasAttribute('title')).toBe(false);
      expect(button.dataset.tooltip).toBe(button.getAttribute('aria-label')!);
    }
  });
});

function paragraphIdOf(occ: TableInteractionOccurrence): string {
  const block = occ.row.cells[0]!.blocks[0]!;
  if (block.kind !== 'paragraph') throw new Error('expected a paragraph');
  return block.paragraphId;
}

describe('a row button the engine refuses', () => {
  // A row-level content control (`w:sdt` around a `w:tr`, 17.5.2.30): row edits are refused.
  const SDT_ROW =
    `<w:tbl>${GRID}${rows('A')}<w:sdt><w:sdtPr/><w:sdtContent>` +
    `${tr(tc(p('B1')) + tc(p('B2')))}</w:sdtContent></w:sdt></w:tbl>`;

  test('shows as unavailable with the reason, and a click changes nothing', () => {
    const mounted = mount(SDT_ROW);
    mounted.hoverRow('B1');
    const before = mounted.texts();
    for (const button of [mounted.insert()]) {
      button.dispatchEvent(new PointerEvent('pointerenter'));
      expect(button.getAttribute('aria-disabled')).toBe('true');
      const reason = button.getAttribute('aria-description');
      expect(reason).toBeTruthy();
      expect(button.dataset.tooltip).toBe(`${button.getAttribute('aria-label')}: ${reason}`);
      button.click();
      expect(mounted.texts()).toEqual(before);
      expect(mounted.surface.state().lastRejection).toBeTruthy();
    }
  });
});

describe('the row options menu', () => {
  const open = (mounted: ReturnType<typeof mount>) => {
    mounted.grip().click();
    return mounted.container.querySelector<HTMLElement>('.docx-table-handle-menu')!;
  };
  const firstCells = (mounted: ReturnType<typeof mount>) =>
    mounted.texts().filter((text) => /^[A-C]1$/.test(text));

  test('lists insert, move, select, and delete, with delete marked destructive', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('B1');
    const menu = open(mounted);
    expect(menu.getAttribute('role')).toBe('menu');
    expect(
      [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
        (item) => item.dataset.action
      )
    ).toEqual([
      'table.insertRowAbove',
      'table.insertRowBelow',
      'table.moveRowUp',
      'table.moveRowDown',
      'table.selectRow',
      'table.deleteRow',
    ]);
    expect(
      menu.querySelector<HTMLElement>('[data-action="table.deleteRow"]')!.dataset.destructive
    ).toBe('true');
    // Opening the menu selects the row, so the selection shows what the menu acts on.
    expect(mounted.surface.state().cellSelection?.rows).toEqual({ from: 1, to: 1 });
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(mounted.container.querySelector('.docx-table-handle-menu')).toBeNull();
    expect(document.activeElement).toBe(mounted.grip());
    expect(mounted.grip().getAttribute('aria-expanded')).toBe('false');
  });

  test('move and delete run as single undoable edits', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('B1');
    open(mounted).querySelector<HTMLButtonElement>('[data-action="table.moveRowDown"]')!.click();
    expect(firstCells(mounted)).toEqual(['A1', 'C1', 'B1']);
    mounted.surface.undo();
    expect(firstCells(mounted)).toEqual(['A1', 'B1', 'C1']);
    mounted.hoverRow('B1');
    open(mounted).querySelector<HTMLButtonElement>('[data-action="table.deleteRow"]')!.click();
    expect(firstCells(mounted)).toEqual(['A1', 'C1']);
    mounted.surface.undo();
    expect(firstCells(mounted)).toEqual(['A1', 'B1', 'C1']);
  });

  test('select selects the whole row', () => {
    const mounted = mount(TABLE);
    mounted.hoverRow('C1');
    open(mounted).querySelector<HTMLButtonElement>('[data-action="table.selectRow"]')!.click();
    expect(mounted.surface.state().cellSelection?.rows).toEqual({ from: 2, to: 2 });
  });
});
