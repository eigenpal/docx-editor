// The row controls: one small horizontal pill outside the table's edge beside the hovered row,
// with the row's grip and a "+". A row is a `w:tr` (`CT_Row`, ECMA-376 Part 1, 17.4.78). Drag
// the grip to move the row. A press on it without a drag selects the row and opens the row
// menu: the host's menu (`setTableMenuChrome`), or the engine's own with insert, move, select,
// and delete. Enter or Space opens the menu too, and Up or Down while the grip has focus move
// the row one step. The "+" inserts a row below, with the plan of the `insertRow` command; a
// "+" the engine would refuse shows as unavailable, with the reason. No button deletes with one
// press: delete is an explicit menu row.
//
// The pill shows while the pointer is over its row, while one of its buttons has focus, or
// while its menu is open. It stays, transparent, on the caret's row, so the keyboard can still
// reach it. It sits fully outside the left edge of the table, or the right edge of a visually
// right-to-left one (`w:bidiVisual`, 17.4.1), so it covers no cell text and never meets the
// column pill above the top border or the table grip outside the top corner.
//
// It lives on the table select handle's sheet, which outlives hover repaints of the table
// furniture. A drag shows a line at the row boundary it would drop at; boundaries inside a
// vertical merge (`w:vMerge`, ECMA-376 Part 1, 17.4.84) are not offered, and a merge group
// moves as one. The drop is one `moveTableRows` edit, so one undo restores the order.

import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import type { TableInteractionLabelKey } from '@docx-editor.dev/core/contracts/editor';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { ExecResult } from '../contracts/editor.ts';
import {
  cellSelectionBetween,
  tableContextAt,
  type CellSelection,
} from '../layout/semantic-cell-selection.ts';
import { tableHeaderRowIds } from '../layout/table-caret-context.ts';
import { caretAt } from '../layout/semantic-interaction.ts';
import { pageAtY } from '../layout/semantic-hit-test.ts';
import type { LayoutBox, TableFragmentRecord } from '../layout/semantic-records.ts';
import {
  tableInteractionIndex,
  tableOccurrencesOnPage,
  type TableInteractionOccurrence,
} from '../layout/semantic-table-interaction.ts';
import { paragraphMaybeInTableCell } from './caret-table-candidate.ts';
import type { HostTimers } from './host-realm.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import { createDragAutoScroll } from './surface-drag-autoscroll.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { pointerOnSurface } from './surface-table-pointer.ts';
import { partOfTableIn } from './surface-table-story.ts';
import { markTableChromeControl } from './surface-table-chrome-refusal.ts';
import type { TableHandleCommand, TableInsertHit } from './surface-table-hover-plans.ts';
import { icon, type HandleMenuRow } from './surface-table-handle-menu.ts';
import { createTableGripMenu } from './surface-table-grip-menu.ts';
import type { TableMenuRequests } from './table-menu-chrome.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import { planMoveRow, planRowDrop, rowMoveRun, type MovePlan } from './table-move-plan.ts';

/** A press that travels less than this is a click: it opens the row menu. */
const DRAG_THRESHOLD_PX = 6;
/** CSS pixels between the table's side edge and the pill outside it. */
export const ROW_PILL_GAP_PX = 4;

/**
 * The x of the row pill's inner side in the layer, in CSS pixels: the small gap outside the
 * table's left edge, or outside its right edge for a right-to-left table. When the page
 * margin is narrower than the pill, as at a small zoom, the pill moves inward and stays inside
 * the layer, so the scroll container does not clip it. The column pill keeps clear of this x.
 */
export function rowPillInnerX(
  tableLeft: number,
  tableRight: number,
  rtl: boolean,
  pillWidth: number,
  layerWidth: number
): number {
  if (rtl) {
    const edge = tableRight + ROW_PILL_GAP_PX;
    return layerWidth > pillWidth ? Math.min(edge, layerWidth - pillWidth) : edge;
  }
  return Math.max(tableLeft - ROW_PILL_GAP_PX, pillWidth);
}

/** The row pill in `layer`, or null before it is first shown. */
export function rowPillIn(layer: HTMLElement): HTMLElement | null {
  return layer.querySelector<HTMLElement>(':scope > .docx-table-row-controls');
}
/**
 * How far beside the table the pointer still counts as over the hovered row, in CSS pixels:
 * the gap, the pill (two 20px buttons in a 2px padded, 1px bordered pill), and some air.
 */
const ROW_REACH_PX = 72;
const HOVER_HIDE_MS = 120;

export interface TableRowHandleHost {
  readonly pagesLayer: HTMLElement;
  readonly layer: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  readonly frames: Pick<HostTimers, 'requestAnimationFrame' | 'cancelAnimationFrame'> &
    Pick<HostTimers, 'setTimeout' | 'clearTimeout' | 'migrate'>;
  scale(): number;
  pageOffsetX(pageIndex: number): number;
  read(): {
    readonly layout: SemanticLayout;
    readonly selection: SemanticSelection;
    readonly editingMode: SurfaceEditingMode;
    readonly author?: string | undefined;
  };
  label(key: TableInteractionLabelKey): string;
  setCellSelection(cells: CellSelection): void;
  session(): TreeDocxSessionView;
  applyTableCommandPlan(plan: TableCommandPlan): ExecResult;
  /** The plan of a handle command for the row, read only. */
  handlePlan(hit: TableInsertHit, command: TableHandleCommand): TableCommandPlan | null;
  /** An engine refusal reason in the reader's language. */
  explainRefusal(reason: string): string;
  /** The host's table menu renderers, asked before the engine paints a menu of its own. */
  readonly tableMenus?: TableMenuRequests | undefined;
}

export interface TableRowHandle {
  update(): void;
  destroy(): void;
}

/** A row boundary a drag can drop at, with the line to draw for it. */
export interface RowDropSlot {
  /** Boundary index: the drop lands before row `boundary`, or at the end. */
  readonly boundary: number;
  readonly pageIndex: number;
  /** Story-local coordinates of the line, relative to `origin`. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly origin: LayoutBox;
}

interface Target {
  readonly tableId: string;
  readonly rowId: string;
  readonly pageIndex: number;
}

/** Every painted row boundary of `tableId` that a drop could use, across its fragments. */
export function rowDropSlots(
  layout: SemanticLayout,
  tableId: string,
  open: readonly boolean[]
): RowDropSlot[] {
  const slots: RowDropSlot[] = [];
  const rowCount = open.length - 1;
  let end: RowDropSlot | null = null;
  // The last whole row of each table fragment, with the slot below it.
  let fragmentBottom: { readonly fragment: object; readonly slot: RowDropSlot | null } | null =
    null;
  const closeFragment = (fragment: object | null) => {
    if (!fragmentBottom || fragmentBottom.fragment === fragment) return;
    if (fragmentBottom.slot) slots.push(fragmentBottom.slot);
    fragmentBottom = null;
  };
  for (const occ of tableInteractionIndex(layout).occurrences) {
    if (occ.table.tableId !== tableId || occ.row.isHeaderRepeat) continue;
    closeFragment(occ.table);
    const base = {
      pageIndex: occ.pageIndex,
      x: occ.table.box.x,
      width: occ.table.box.width,
      origin: occ.pageContentBox,
    };
    const index = occ.row.rowIndex;
    const bottom = occ.row.box.y + occ.row.box.height;
    if (!occ.row.isContinuation && open[index]) {
      slots.push({ ...base, boundary: index, y: occ.row.box.y });
    }
    // The end of the table: below the last piece of its last row.
    if (index === rowCount - 1) {
      end = { ...base, boundary: rowCount, y: bottom };
    }
    // A table split across pages (`w:tbl`, `CT_Tbl`, ECMA-376 §17.4.37) paints the boundary
    // after a fragment's last row twice: below that row, and at the top of the next fragment.
    // A drop at the bottom of a page must find the boundary there, not only on the next page.
    fragmentBottom = {
      fragment: occ.table,
      slot:
        !occ.row.hasContinuation && index < rowCount - 1 && open[index + 1]
          ? { ...base, boundary: index + 1, y: bottom }
          : null,
    };
  }
  closeFragment(null);
  if (end) slots.push(end);
  return slots;
}

/** The slot nearest a sheet-space point, preferring slots on the pointer's page. */
export function nearestRowDropSlot(
  slots: readonly RowDropSlot[],
  sheetX: number,
  sheetY: number,
  pageOffsetX: (pageIndex: number) => number
): RowDropSlot | null {
  let best: RowDropSlot | null = null;
  let bestDistance = Infinity;
  for (const slot of slots) {
    const left = slot.origin.x + slot.x + pageOffsetX(slot.pageIndex);
    const dx = sheetX < left ? left - sheetX : Math.max(0, sheetX - left - slot.width);
    const distance = Math.hypot(dx, slot.origin.y + slot.y - sheetY);
    if (distance < bestDistance) {
      best = slot;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Whether a row lays out visually right to left: its controls then sit on the right. The test
 * `isVisualRtlTable` makes, for one row, so the hover scan stays linear.
 */
function visualRtl(occ: TableInteractionOccurrence): boolean {
  return occ.row.cells.some((cell) => cell.logicalGridColumn !== undefined);
}

/**
 * The row occurrence under a sheet point, innermost table first. The pointer has to enter the
 * row itself; beside the table it counts only for the row already hovered, so it can reach the
 * bar. The bar then never shows over the text beside a nested or a floating table.
 */
function rowUnder(
  layout: SemanticLayout,
  sheetX: number,
  sheetY: number,
  offsetX: number,
  pageIndex: number,
  scale: number,
  hovered: Target | null
): TableInteractionOccurrence | null {
  let best: TableInteractionOccurrence | null = null;
  for (const occ of tableOccurrencesOnPage(layout, pageIndex)) {
    if (!occ.editable || occ.row.isHeaderRepeat) continue;
    const x = sheetX - occ.pageContentBox.x - offsetX - occ.table.box.x;
    const y = sheetY - occ.pageContentBox.y;
    const reach =
      hovered?.rowId === occ.row.id && hovered.tableId === occ.table.tableId
        ? ROW_REACH_PX / scale
        : 0;
    const [from, to] = visualRtl(occ)
      ? [0, occ.table.box.width + reach]
      : [-reach, occ.table.box.width];
    if (x < from || x > to) continue;
    if (y < occ.row.box.y || y > occ.row.box.y + occ.row.box.height) continue;
    if (!best || occ.nestingDepth > best.nestingDepth) best = occ;
  }
  return best;
}

/** `target`'s row where it is painted now: on its page, or on the page a move took it to. */
function rowNow(layout: SemanticLayout, target: Target): Target | null {
  if (rowFragment(layout, target)) return target;
  for (const occ of tableInteractionIndex(layout).occurrences) {
    if (occ.table.tableId !== target.tableId || occ.row.id !== target.rowId) continue;
    if (occ.row.isHeaderRepeat) continue;
    return { ...target, pageIndex: occ.pageIndex };
  }
  return null;
}

function rowFragment(
  layout: SemanticLayout,
  target: Target
): { readonly table: TableFragmentRecord; readonly occ: TableInteractionOccurrence } | null {
  for (const occ of tableOccurrencesOnPage(layout, target.pageIndex)) {
    if (
      occ.table.tableId === target.tableId &&
      occ.row.id === target.rowId &&
      !occ.row.isHeaderRepeat
    ) {
      return { table: occ.table, occ };
    }
  }
  return null;
}

export function createTableRowHandle(host: TableRowHandleHost): TableRowHandle {
  const { layer } = host;
  const doc = layer.ownerDocument;
  let hovered: Target | null = null;
  let hoveredDepth = 0;
  // The last press on the grip became a drag: its `click` must not open the menu.
  let dragged = false;
  let shown: Target | null = null;
  let hideTimer: number | null = null;
  let press: {
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly target: Target;
    lastX: number;
    lastY: number;
    slots: readonly RowDropSlot[] | null;
    slot: RowDropSlot | null;
    plan: MovePlan | null;
  } | null = null;

  const rowButton = (className: string, name: 'drag_indicator' | 'add') => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = className;
    button.append(icon(doc, name));
    return button;
  };
  const grip = rowButton('docx-table-row-handle', 'drag_indicator');
  grip.setAttribute('aria-keyshortcuts', 'Enter Space ArrowUp ArrowDown');
  grip.setAttribute('aria-haspopup', 'menu');
  grip.setAttribute('aria-expanded', 'false');
  const insertRow = rowButton('docx-table-insert-row', 'add');
  const bar = doc.createElement('div');
  bar.className = 'docx-table-row-controls';
  // The stylesheet lets the bar take the pointer only while it is seen.
  bar.style.position = 'absolute';
  bar.append(grip, insertRow);
  // A press on the bar's padding must not take the focus or the caret from the page.
  for (const type of ['pointerdown', 'mousedown', 'click'] as const) {
    bar.addEventListener(type, (event) => event.preventDefault());
  }

  const indicator = doc.createElement('div');
  indicator.className = 'docx-table-row-drop-indicator';
  indicator.style.position = 'absolute';
  indicator.style.pointerEvents = 'none';

  const autoScroll = createDragAutoScroll({
    scroller: () => host.pagesLayer.closest('.docx-editor__scroll-container'),
    frames: host.frames,
    onScroll: () => track(),
  });

  const guard = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  function moveInput() {
    const { editingMode, author, layout } = host.read();
    const trimmed = author?.trim();
    return {
      visualRtl: false,
      headerRowIds: (tableId: string) => tableHeaderRowIds(layout, tableId),
      ...(editingMode === 'suggest' && trimmed ? { suggestingAuthor: trimmed } : {}),
    };
  }

  function apply(plan: MovePlan): ExecResult {
    return host.applyTableCommandPlan(
      plan.ok ? { ok: true, ops: plan.ops, selection: { kind: 'preserveSelection' } } : plan
    );
  }

  function clearHideTimer(): void {
    if (hideTimer === null) return;
    host.frames.clearTimeout(hideTimer);
    hideTimer = null;
  }

  function track(): void {
    if (!press?.slots) return;
    const rect = host.pagesLayer.getBoundingClientRect();
    const scale = host.scale();
    const slot = nearestRowDropSlot(
      press.slots,
      (press.lastX - rect.left) / scale,
      (press.lastY - rect.top) / scale,
      host.pageOffsetX
    );
    if (slot?.boundary !== press.slot?.boundary || !press.plan) {
      press.slot = slot;
      const { target } = press;
      press.plan = slot
        ? planRowDrop(
            { part: partOfTableIn(host.session(), target.tableId), ...moveInput() },
            target.tableId,
            target.rowId,
            slot.boundary
          )
        : null;
    }
    const plan = press.plan;
    if (!slot || !plan) {
      indicator.remove();
      return;
    }
    // A drop the edit would refuse still shows where it is, marked, with the reason.
    if (plan.ok) {
      delete indicator.dataset.refused;
      indicator.removeAttribute('title');
    } else {
      indicator.dataset.refused = 'true';
      indicator.title = plan.reason;
    }
    const left = slot.origin.x + slot.x + host.pageOffsetX(slot.pageIndex);
    indicator.style.left = `${left * scale}px`;
    indicator.style.top = `${(slot.origin.y + slot.y) * scale - 1}px`;
    indicator.style.width = `${slot.width * scale}px`;
    if (indicator.parentNode !== layer) layer.append(indicator);
  }

  function onMove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return;
    press.lastX = event.clientX;
    press.lastY = event.clientY;
    if (!press.slots) {
      if (
        Math.hypot(event.clientX - press.startX, event.clientY - press.startY) < DRAG_THRESHOLD_PX
      )
        return;
      const { tableId, rowId } = press.target;
      const run = rowMoveRun(partOfTableIn(host.session(), tableId), tableId, [rowId]);
      press.slots = run ? rowDropSlots(host.read().layout, tableId, run.open) : [];
      grip.dataset.dragging = 'true';
      dragged = true;
      menu.close(false);
    }
    track();
    autoScroll.follow(event.clientY);
  }

  function onUp(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return;
    const { slots, plan } = press;
    finish();
    // A press without a drag is a click: the grip's `click` opens the menu.
    if (slots === null) return;
    if (plan) apply(plan);
    host.pagesLayer.focus({ preventScroll: true });
  }

  function onCancel(event: PointerEvent): void {
    if (press && event.pointerId === press.pointerId) finish();
  }

  function onEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !press?.slots) return;
    event.preventDefault();
    finish();
  }

  let unlistenKey: (() => void) | null = null;

  function finish(): void {
    autoScroll.stop();
    indicator.remove();
    unlistenKey?.();
    unlistenKey = null;
    if (!press) return;
    delete grip.dataset.dragging;
    if (grip.hasPointerCapture?.(press.pointerId)) grip.releasePointerCapture(press.pointerId);
    grip.removeEventListener('pointermove', onMove);
    grip.removeEventListener('pointerup', onUp);
    grip.removeEventListener('pointercancel', onCancel);
    press = null;
  }

  /**
   * The whole row, as a cell rectangle, so the row commands and the clipboard take it. The
   * focus goes to the page, unless a menu is about to take it.
   */
  function selectRow(target: Target, focusPage = true): void {
    const found = rowFragment(host.read().layout, target);
    const cells = found?.occ.row.cells ?? [];
    const first = cells[0];
    const last = cells.at(-1);
    if (!found || !first || !last) return;
    const address = (cell: typeof first) => ({
      tableId: target.tableId,
      rowId: target.rowId,
      cellId: cell.id,
      rowIndex: found.occ.row.rowIndex,
      gridColumn: cell.gridColumn,
      gridSpan: cell.gridSpan,
    });
    const selection = cellSelectionBetween(host.read().layout, address(first), address(last));
    // Selected as a row, with its row end: a paste of copied rows goes above it.
    if (selection) host.setCellSelection({ ...selection, selectedAsRows: true });
    if (focusPage) host.pagesLayer.focus({ preventScroll: true });
  }

  grip.addEventListener('pointerdown', (event) => {
    guard(event);
    dragged = false;
    if (event.button !== 0 || !shown || host.read().editingMode === 'view') return;
    clearHideTimer();
    finish();
    press = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      target: shown,
      lastX: event.clientX,
      lastY: event.clientY,
      slots: null,
      slot: null,
      plan: null,
    };
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
    unlistenKey = host.listeners.onDocument('keydown', onEscape);
    // Last: capture throws for a pointer that is no longer active, and the press still works.
    try {
      grip.setPointerCapture?.(event.pointerId);
    } catch {
      // The listeners above still see the press on the grip.
    }
  });
  grip.addEventListener('mousedown', guard);
  // A press without a drag, or a script's `click()`: open or close the row menu.
  grip.addEventListener('click', (event) => {
    guard(event);
    if (dragged) {
      dragged = false;
      return;
    }
    toggleMenu('pointer');
  });
  bar.addEventListener('pointerenter', () => clearHideTimer());
  // The keyboard path: Enter or Space opens the menu, and Up or Down moves the row one step.
  grip.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      guard(event);
      toggleMenu('keyboard');
      return;
    }
    if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !shown) return;
    guard(event);
    const { tableId, rowId } = shown;
    const plan = planMoveRow(
      { part: partOfTableIn(host.session(), tableId), ...moveInput() },
      { tableId, cellIds: [] },
      event.key === 'ArrowUp' ? 'up' : 'down',
      rowId
    );
    apply(plan);
    // The row keeps its id, so the grip follows it to its new place and keeps focus.
    hovered = null;
    update();
    grip.focus({ preventScroll: true });
  });

  /** The shown row as the hit the hover plans take. */
  function rowHit(target: Target): TableInsertHit | null {
    const { layout } = host.read();
    const found = rowFragment(layout, target);
    if (!found) return null;
    return {
      kind: 'insertRow',
      pageIndex: target.pageIndex,
      sourceRevision: tableInteractionIndex(layout).sourceRevision,
      tableId: target.tableId,
      rowId: target.rowId,
      isHeaderRepeat: false,
      nestingDepth: found.occ.nestingDepth,
    };
  }

  /**
   * Show `button` as unavailable, with the reason, when the engine would refuse its plan. The
   * plan is read only when the pointer or the focus reaches the button, not on each repaint.
   * The name and the reason go to the stylesheet's tooltip, which opens away from the table.
   */
  function mark(button: HTMLButtonElement, reached: boolean): void {
    const hit = reached && shown ? rowHit(shown) : null;
    markTableChromeControl(
      button,
      hit ? host.handlePlan(hit, { type: 'insertRow', where: 'below' }) : null,
      host.explainRefusal
    );
    button.dataset.tooltip = button.title;
    button.removeAttribute('title');
  }

  insertRow.addEventListener('pointerdown', guard);
  insertRow.addEventListener('mousedown', guard);
  insertRow.addEventListener('pointerenter', () => mark(insertRow, true));
  insertRow.addEventListener('focus', () => mark(insertRow, true));
  // `click` also fires for Enter and Space, so the keyboard reaches the same edit.
  insertRow.addEventListener('click', (event) => {
    guard(event);
    const hit = shown && host.read().editingMode !== 'view' ? rowHit(shown) : null;
    const plan = hit ? host.handlePlan(hit, { type: 'insertRow', where: 'below' }) : null;
    if (plan) host.applyTableCommandPlan(plan);
  });

  const menu = createTableGripMenu({
    layer,
    listeners: host.listeners,
    requests: host.tableMenus,
    explain: host.explainRefusal,
    onClose: () => {
      if (!bar.contains(bar.ownerDocument.activeElement) && hovered === null) update();
    },
    home: () => host.pagesLayer.focus({ preventScroll: true }),
  });

  /** Open the row menu over the shown row, or close it when it is open. */
  function toggleMenu(trigger: 'pointer' | 'keyboard'): void {
    if (menu.isOpen()) {
      // The focus was in the menu, and the press does not move it: it goes back to the grip.
      menu.close(true);
      return;
    }
    const target = shown;
    if (!target || host.read().editingMode === 'view') return;
    clearHideTimer();
    // The row is the selection while its menu is open, so the menu rows act on it.
    selectRow(target, false);
    menu.open(
      grip,
      { kind: 'row', tableId: target.tableId, trigger, label: host.label('table.rowOptions') },
      () => menuRows(target)
    );
  }

  function runCommand(command: TableHandleCommand): void {
    const hit = shown && host.read().editingMode !== 'view' ? rowHit(shown) : null;
    const plan = hit ? host.handlePlan(hit, command) : null;
    if (plan) host.applyTableCommandPlan(plan);
  }

  /**
   * The engine's own row menu, for a host that renders none. Each row has the icon of its
   * public menu part, so one command shows one icon in every menu.
   */
  function menuRows(target: Target): HandleMenuRow[] {
    const item = (
      id: string,
      key: TableInteractionLabelKey,
      iconName: Parameters<typeof icon>[1],
      command: TableHandleCommand,
      extra: { destructive?: boolean; separatorBefore?: boolean } = {}
    ) => ({
      id,
      label: host.label(key),
      icon: iconName,
      ...extra,
      plan: () => {
        const hit = rowHit(target);
        return hit ? host.handlePlan(hit, command) : null;
      },
      run: () => runCommand(command),
    });
    return [
      item('table.insertRowAbove', 'table.insertRowAbove', 'table_rows', {
        type: 'insertRow',
        where: 'above',
      }),
      item('table.insertRowBelow', 'table.insertRowBelow', 'table_rows', {
        type: 'insertRow',
        where: 'below',
      }),
      item(
        'table.moveRowUp',
        'table.moveRowUp',
        'arrow_upward',
        { type: 'moveRow', direction: 'up' },
        { separatorBefore: true }
      ),
      item('table.moveRowDown', 'table.moveRowDown', 'arrow_downward', {
        type: 'moveRow',
        direction: 'down',
      }),
      {
        id: 'table.selectRow',
        label: host.label('table.selectRow'),
        icon: 'table_rows',
        separatorBefore: true,
        plan: () => null,
        run: () => selectRow(target),
      },
      item(
        'table.deleteRow',
        'table.deleteRow',
        'delete_sweep',
        { type: 'deleteRow' },
        { destructive: true, separatorBefore: true }
      ),
    ];
  }

  function caretTarget(layout: SemanticLayout, selection: SemanticSelection): Target | null {
    // The part's node index answers for body text without the layout's table index.
    if (!paragraphMaybeInTableCell(host.session().part(), selection.head.paragraphId)) return null;
    const context = tableContextAt(layout, selection.head.paragraphId);
    const pageIndex = caretAt(layout, selection.head)?.pageIndex;
    if (!context || pageIndex === undefined) return null;
    const occ = tableOccurrencesOnPage(layout, pageIndex).find(
      (candidate) =>
        candidate.table.tableId === context.tableId &&
        !candidate.row.isHeaderRepeat &&
        candidate.row.cells.some((cell) =>
          cell.blocks.some(
            (block) =>
              block.kind === 'paragraph' && block.paragraphId === selection.head.paragraphId
          )
        )
    );
    return occ ? { tableId: context.tableId, rowId: occ.row.id, pageIndex } : null;
  }

  function update(): void {
    const { layout, selection, editingMode } = host.read();
    if (press?.slots) return;
    // A focused button keeps its row, also when a move takes the row to another page: a
    // pointer passing over another row does not move it.
    const focused =
      bar.contains(bar.ownerDocument.activeElement) ||
      menu.isOpen() ||
      menu.owns(bar.ownerDocument.activeElement);
    const kept = focused && shown ? rowNow(layout, shown) : null;
    // The focused row is gone, deleted here or by a collaborator: focus returns to the page,
    // so the focused button never turns silently into a button for another row.
    if (focused && (!kept || editingMode === 'view')) {
      menu.close(false);
      host.pagesLayer.focus({ preventScroll: true });
    }
    const target =
      editingMode === 'view' ? null : (kept ?? hovered ?? caretTarget(layout, selection));
    const found = target ? rowFragment(layout, target) : null;
    if (!target || !found) {
      shown = null;
      menu.close(false);
      bar.remove();
      return;
    }
    shown = target;
    paint(found.occ, target, target === hovered);
  }

  /** Lay the bar out on `target`'s row. Only a hovered row's bar is seen without focus. */
  function paint(occ: TableInteractionOccurrence, target: Target, fromHover: boolean): void {
    const scale = host.scale();
    const offsetX = host.pageOffsetX(target.pageIndex);
    bar.dataset.hover = String(fromHover);
    // The pill is outside the table and covers no cell text: once seen, it takes the pointer.
    bar.dataset.armed = String(fromHover);
    bar.dataset.tableId = target.tableId;
    bar.dataset.rowId = target.rowId;
    for (const button of [grip, insertRow]) {
      button.dataset.tableId = target.tableId;
      button.dataset.rowId = target.rowId;
    }
    const gripLabel = host.label('table.rowGrip');
    grip.setAttribute('aria-label', gripLabel);
    grip.dataset.tooltip = gripLabel;
    insertRow.setAttribute('aria-label', host.label('table.insertRowBelow'));
    mark(insertRow, bar.ownerDocument.activeElement === insertRow || insertRow.matches(':hover'));
    // Outside the table's edge beside the row, a small gap away: the left edge, or the right
    // edge of a right-to-left table. The stylesheet hangs the pill from this point by its
    // inner side, centered on the row.
    const rtl = visualRtl(occ);
    const tableLeft = (occ.pageContentBox.x + occ.table.box.x + offsetX) * scale;
    const tableRight = tableLeft + occ.table.box.width * scale;
    const rowTop = (occ.pageContentBox.y + occ.row.box.y) * scale;
    const rowHeight = occ.row.box.height * scale;
    bar.dataset.side = rtl ? 'right' : 'left';
    // Attached before it is measured, so the first paint already stays inside the layer.
    if (bar.parentNode !== layer) layer.append(bar);
    const innerX = rowPillInnerX(tableLeft, tableRight, rtl, bar.offsetWidth, layer.clientWidth);
    bar.style.left = `${innerX}px`;
    bar.style.top = `${rowTop + rowHeight / 2}px`;
  }

  function onPointerMove(event: PointerEvent): void {
    const over = event.target as Node | null;
    if (press || bar.contains(over) || menu.owns(over) || menu.isOpen()) return;
    const { layout, editingMode } = host.read();
    if (editingMode === 'view') return;
    const rect = host.pagesLayer.getBoundingClientRect();
    const scale = host.scale();
    const x = (event.clientX - rect.left) / scale;
    const y = (event.clientY - rect.top) / scale;
    const onSurface = pointerOnSurface(host.pagesLayer, event);
    const pageIndex = onSurface ? pageAtY(layout, y) : -1;
    const occ =
      pageIndex >= 0
        ? rowUnder(layout, x, y, host.pageOffsetX(pageIndex), pageIndex, scale, hovered)
        : null;
    // Over the seen pill or the gap before it, the pill keeps its row, unless the pointer is
    // in a table nested deeper, whose own pill is under this one. A nested table's pill lies
    // over its parent's cell, so the parent row must not take the pointer there.
    if (onSurface && (!occ || occ.nestingDepth <= hoveredDepth) && overSeenPill(event)) return;
    if (occ) {
      clearHideTimer();
      if (hovered?.rowId === occ.row.id && hovered.pageIndex === occ.pageIndex) return;
      hovered = { tableId: occ.table.tableId, rowId: occ.row.id, pageIndex: occ.pageIndex };
      hoveredDepth = occ.nestingDepth;
      update();
      return;
    }
    if (!hovered || hideTimer !== null) return;
    host.frames.migrate();
    hideTimer = host.frames.setTimeout(() => {
      hideTimer = null;
      hovered = null;
      hoveredDepth = 0;
      update();
    }, HOVER_HIDE_MS);
  }

  /**
   * The pointer is over the seen pill, or in the gap between it and the table, so the pill
   * keeps its row: it never moves away from a pointer on its way to a button. A row shorter
   * than the pill leaves part of the pill beside the next row.
   */
  function overSeenPill(event: PointerEvent): boolean {
    if (!hovered || bar.dataset.hover !== 'true' || !bar.isConnected) return false;
    const box = bar.getBoundingClientRect();
    if (box.width === 0) return false;
    const gap = ROW_PILL_GAP_PX;
    const inside =
      event.clientX >= box.left - gap &&
      event.clientX <= box.right + gap &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (inside) clearHideTimer();
    return inside;
  }

  const unlistenMove = host.listeners.onDocument('pointermove', onPointerMove);

  return {
    update,
    destroy() {
      clearHideTimer();
      finish();
      menu.destroy();
      unlistenMove();
      bar.remove();
    },
  };
}
