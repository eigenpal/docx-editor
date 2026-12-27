// The column controls: one small pill above the top border of the hovered column, centered on
// it, with a grip and a "+". A column is a `w:gridCol` (`CT_TblGridCol`, ECMA-376
// Part 1, 17.4.16) and the `w:tc` cells (`CT_Tc`, 17.4.65) that cover it.
//
// Drag the grip left or right to move the column. A line shows the grid boundary the drop
// lands at. Columns that a spanning cell (`w:gridSpan`, 17.4.17) joins move as one group, and
// a drop inside a span is refused with a reason. A press without movement selects the column
// and opens the column menu: the host's menu (`setTableMenuChrome`), or the engine's own with
// insert, move, select, and delete. With the grip focused, Enter, Space, or Down opens the
// menu, and Left and Right move the column one step, mirrored in a right-to-left table
// (`w:bidiVisual`, 17.4.1). Each move is one `moveTableColumns` edit, so one undo restores the
// order. The "+" inserts a column to the right. No button deletes with one press.
//
// The pill shows while the pointer is over the column, on the table fragment under the
// pointer, so a table split across pages shows it on each page. It sits fully above the
// table's top border, so it leaves the cell text clear. At a page top with a margin narrower
// than the pill, it moves down onto the first row to stay on the page. It stays while one of
// its buttons has focus or its menu is open. It lives on the table select handle's sheet,
// which outlives hover repaints of the table furniture.

import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import type { TableInteractionLabelKey } from '@docx-editor.dev/core/contracts/editor';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { ExecResult } from '../contracts/editor.ts';
import {
  cellSelectionBetween,
  tableContextAt,
  type CellSelection,
} from '../layout/semantic-cell-selection.ts';
import { pageAtY } from '../layout/semantic-hit-test.ts';
import type {
  LayoutBox,
  TableCellFragmentRecord,
  TableFragmentRecord,
} from '../layout/semantic-records.ts';
import {
  tableInteractionIndex,
  tableOccurrencesOnPage,
  type TableInteractionOccurrence,
} from '../layout/semantic-table-interaction.ts';
import { paragraphMaybeInTableCell } from './caret-table-candidate.ts';
import type { HostTimers } from './host-realm.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { markTableChromeControl } from './surface-table-chrome-refusal.ts';
import { icon, type HandleMenuRow } from './surface-table-handle-menu.ts';
import { createTableGripMenu } from './surface-table-grip-menu.ts';
import type { TableMenuRequests } from './table-menu-chrome.ts';
import type { TableHandleCommand, TableInsertHit } from './surface-table-hover-plans.ts';
import { rowPillIn, rowPillInnerX } from './surface-table-row-handle.ts';
import { sameStoryPart } from './surface-scope.ts';
import { pointerOnSurface } from './surface-table-pointer.ts';
import { partOfTableIn } from './surface-table-story.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import {
  columnMoveRun,
  MOVE_COLUMNS_IRREGULAR,
  planColumnDrop,
  planMoveColumn,
  SUGGESTING_COLUMN_MOVE_REFUSAL,
  type MovePlan,
} from './table-move-plan.ts';

/** A press that travels less than this is a click: it opens the column menu. */
const DRAG_THRESHOLD_PX = 6;
/** CSS pixels above the table where the pointer first picks a column. */
const COLUMN_BAND_PX = 16;
/**
 * CSS pixels above the table where the pointer keeps the hovered column: the gap, the pill (a
 * 20px button in a 2px padded, 1px bordered pill), and some air.
 */
export const COLUMN_REACH_PX = 40;
/** CSS pixels inside the table's top edge where the pointer still arms the pill above it. */
const EDGE_GRACE_PX = 4;
/** CSS pixels between the table's top border and the column pill above it. */
export const COLUMN_PILL_GAP_PX = 4;
const HOVER_HIDE_MS = 120;
/** CSS pixels between the table's side edge and the table grip outside its top corner. */
const TABLE_GRIP_GAP_PX = 2;
/** CSS pixels kept clear between the column pill and its neighbors. */
const PILL_GAP_PX = 2;

const refusedMove = (reason: string): MovePlan => ({ ok: false, code: 'unsupported', reason });

export interface TableColumnHandleHost {
  readonly pagesLayer: HTMLElement;
  readonly layer: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  readonly frames: Pick<HostTimers, 'setTimeout' | 'clearTimeout' | 'migrate'>;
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
  /** The plan of a handle command for the column, read only. */
  handlePlan(hit: TableInsertHit, command: TableHandleCommand): TableCommandPlan | null;
  /** An engine refusal reason in the reader's language. */
  explainRefusal(reason: string): string;
  /** The host's table menu renderers, asked before the engine paints a menu of its own. */
  readonly tableMenus?: TableMenuRequests | undefined;
}

export interface TableColumnHandle {
  update(): void;
  destroy(): void;
}

interface Target {
  readonly tableId: string;
  readonly gridColumnId: string;
  readonly pageIndex: number;
}

/** The shown column, with a row that holds it and the table's direction. */
type Shown = Target & { readonly rowId: string; readonly rtl: boolean };

/** Where a target column is painted now: its fragment, visual column, and a row holding it. */
interface Placed {
  readonly occ: TableInteractionOccurrence;
  readonly table: TableFragmentRecord;
  readonly column: number;
  readonly rowId: string;
  readonly origin: LayoutBox;
}

/** A visual column boundary a drag can drop at, with the grid boundary it means. */
interface ColumnDropSlot {
  readonly boundary: number;
  readonly x: number;
}

const covers = (cell: TableCellFragmentRecord, column: number) =>
  cell.gridColumn <= column && column < cell.gridColumn + cell.gridSpan;

const visualRtlOf = (table: TableFragmentRecord) =>
  table.rows.some((row) => row.cells.some((cell) => cell.logicalGridColumn !== undefined));

/**
 * The grid column id of visual column `column` on `table`, and a row that holds a cell for it:
 * a cell of span one when a row has one, else the spanning cell that covers it.
 */
function columnAt(
  table: TableFragmentRecord,
  column: number
): { readonly gridColumnId: string; readonly rowId: string } | null {
  let spanning: { gridColumnId: string; rowId: string } | null = null;
  for (const row of table.rows) {
    if (row.isHeaderRepeat) continue;
    for (const cell of row.cells) {
      if (!cell.gridColumnId || !covers(cell, column)) continue;
      if (cell.gridSpan === 1) return { gridColumnId: cell.gridColumnId, rowId: row.id };
      spanning ??= { gridColumnId: cell.gridColumnId, rowId: row.id };
    }
  }
  return spanning;
}

/**
 * The visual column of `gridColumnId` on `table`, and a row that holds a cell starting at it.
 * `gridColumnId` names a cell's logical start column. In a visually right-to-left table
 * (`w:bidiVisual`, 17.4.1) a spanning cell's `gridColumn` is its leftmost painted column, which
 * is its logical end, so the start comes from `logicalGridColumn`.
 */
function columnOf(
  table: TableFragmentRecord,
  gridColumnId: string
): { readonly column: number; readonly rowId: string } | null {
  const count = table.columnEdges.length - 1;
  for (const row of table.rows) {
    if (row.isHeaderRepeat) continue;
    const cell = row.cells.find((candidate) => candidate.gridColumnId === gridColumnId);
    if (!cell) continue;
    const column =
      cell.logicalGridColumn === undefined ? cell.gridColumn : count - 1 - cell.logicalGridColumn;
    return { column, rowId: row.id };
  }
  return null;
}

function fragmentsOnPage(
  layout: SemanticLayout,
  pageIndex: number
): Map<TableFragmentRecord, TableInteractionOccurrence> {
  const fragments = new Map<TableFragmentRecord, TableInteractionOccurrence>();
  for (const occ of tableOccurrencesOnPage(layout, pageIndex)) {
    if (!occ.editable) continue;
    if (!fragments.has(occ.table)) fragments.set(occ.table, occ);
  }
  return fragments;
}

/** `target`'s column where it is painted now: on its page, or on another page of its table. */
function place(layout: SemanticLayout, target: Target): Placed | null {
  // The target page wins. Search other pages only when a move removed
  // the column from that page. A shared header can appear on many pages.
  const locate = (rows: readonly TableInteractionOccurrence[]): Placed | null => {
    const seen = new Set<TableFragmentRecord>();
    for (const occ of rows) {
      if (occ.table.tableId !== target.tableId || seen.has(occ.table)) continue;
      seen.add(occ.table);
      const found = columnOf(occ.table, target.gridColumnId);
      if (found) return { occ, table: occ.table, ...found, origin: occ.pageContentBox };
    }
    return null;
  };
  return (
    locate(tableOccurrencesOnPage(layout, target.pageIndex)) ??
    locate(tableInteractionIndex(layout).occurrences)
  );
}

/**
 * The y of the column pill's bottom side in the layer, in CSS pixels: a small gap above the
 * table's top border. The pill stays on the page: for a table at the top of a page with a
 * margin narrower than the pill, it moves down and stays below the page's top edge.
 */
export function columnPillBottomY(tableTop: number, pageTop: number, pillHeight: number): number {
  return Math.max(tableTop - COLUMN_PILL_GAP_PX, pageTop + COLUMN_PILL_GAP_PX + pillHeight);
}

/** A table fragment's box, in the coordinates of its story `origin`. */
export interface PlacedTableBox {
  readonly origin: { readonly x: number; readonly y: number };
  readonly box: LayoutBox;
}

/**
 * Whether `inner` lies inside `outer` on the same page: a table nested in one of its cells.
 * A table of another story, such as a page header table (`w:hdr`, ECMA-376 §17.10.4), only
 * touches the body table, so it is not inside it.
 */
export function tableFragmentWithin(inner: PlacedTableBox, outer: PlacedTableBox): boolean {
  const left = outer.origin.x + outer.box.x;
  const top = outer.origin.y + outer.box.y;
  const x = inner.origin.x + inner.box.x;
  const y = inner.origin.y + inner.box.y;
  return (
    x >= left &&
    y >= top &&
    x + inner.box.width <= left + outer.box.width &&
    y + inner.box.height <= top + outer.box.height
  );
}

export function createTableColumnHandle(host: TableColumnHandleHost): TableColumnHandle {
  const { layer } = host;
  const doc = layer.ownerDocument;
  let hovered: Target | null = null;
  // The pointer is outside the table edge, where the hovered pill takes it.
  let armed = false;
  let hoveredDepth = 0;
  // The painted pill's height, and how far it reaches down past the table's top border, in
  // CSS pixels. It reaches past the border only when it moves down to stay on the page.
  let pillHeight = 0;
  let pillOverlap = 0;
  // The last press on the grip became a drag: its `click` must not open the menu.
  let dragged = false;
  let shown: Shown | null = null;
  let hideTimer: number | null = null;
  let press: {
    readonly pointerId: number;
    readonly startX: number;
    readonly target: Shown;
    lastX: number;
    slots: readonly ColumnDropSlot[] | null;
    slot: ColumnDropSlot | null;
    plan: MovePlan | null;
  } | null = null;

  const pillButton = (className: string, name: 'drag_indicator' | 'add') => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = className;
    button.append(icon(doc, name));
    return button;
  };
  const grip = pillButton('docx-table-column-handle', 'drag_indicator');
  grip.setAttribute('aria-keyshortcuts', 'Enter Space ArrowDown ArrowLeft ArrowRight');
  grip.setAttribute('aria-haspopup', 'menu');
  grip.setAttribute('aria-expanded', 'false');
  const insert = pillButton('docx-table-insert-column', 'add');
  const pill = doc.createElement('div');
  pill.className = 'docx-table-column-controls';
  pill.style.position = 'absolute';
  pill.append(grip, insert);
  // A press on the pill's padding must not take the focus or the caret from the page.
  for (const type of ['pointerdown', 'mousedown', 'click'] as const) {
    pill.addEventListener(type, (event) => event.preventDefault());
  }

  const indicator = doc.createElement('div');
  indicator.className = 'docx-table-column-drop-indicator';
  indicator.style.position = 'absolute';
  indicator.style.pointerEvents = 'none';

  const menu = createTableGripMenu({
    layer,
    listeners: host.listeners,
    requests: host.tableMenus,
    explain: host.explainRefusal,
    onClose: () => {
      if (!pill.contains(pill.ownerDocument.activeElement)) scheduleHide();
    },
    home: () => host.pagesLayer.focus({ preventScroll: true }),
  });

  const guard = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  function clearHideTimer(): void {
    if (hideTimer === null) return;
    host.frames.clearTimeout(hideTimer);
    hideTimer = null;
  }

  function scheduleHide(): void {
    if (!hovered || hideTimer !== null) return;
    host.frames.migrate();
    hideTimer = host.frames.setTimeout(() => {
      hideTimer = null;
      hovered = null;
      update();
    }, HOVER_HIDE_MS);
  }

  function moveInput(rtl: boolean) {
    const { editingMode, author } = host.read();
    const trimmed = author?.trim();
    return {
      part: partOfTableIn(host.session(), shown?.tableId ?? ''),
      visualRtl: rtl,
      ...(editingMode === 'suggest' && trimmed ? { suggestingAuthor: trimmed } : {}),
    };
  }

  function apply(plan: MovePlan): ExecResult {
    return host.applyTableCommandPlan(
      plan.ok ? { ok: true, ops: plan.ops, selection: { kind: 'preserveSelection' } } : plan
    );
  }

  /** The shown column as the hit the handle plans take. */
  function hitOf(target: Shown): TableInsertHit {
    const index = tableInteractionIndex(host.read().layout);
    return {
      kind: 'insertColumn',
      pageIndex: target.pageIndex,
      sourceRevision: index.sourceRevision,
      tableId: target.tableId,
      rowId: target.rowId,
      gridColumnId: target.gridColumnId,
      isHeaderRepeat: false,
      nestingDepth: 0,
    };
  }

  function run(command: TableHandleCommand): void {
    const target = shown;
    if (!target || host.read().editingMode === 'view') return;
    const plan = host.handlePlan(hitOf(target), command);
    if (plan) host.applyTableCommandPlan(plan);
  }

  /**
   * The whole column, as a cell rectangle from its first row to its last. The focus goes to the
   * page, unless a menu is about to take it.
   */
  function selectColumn(target: Target, focusPage = true): void {
    const { layout } = host.read();
    type End = { occ: TableInteractionOccurrence; cell: TableCellFragmentRecord };
    let first: End | null = null as End | null;
    let last: End | null = null as End | null;
    for (const occ of tableInteractionIndex(layout).occurrences) {
      if (occ.table.tableId !== target.tableId || occ.row.isHeaderRepeat) continue;
      const column = columnOf(occ.table, target.gridColumnId)?.column;
      const cell =
        column === undefined ? undefined : occ.row.cells.find((entry) => covers(entry, column));
      if (!cell) continue;
      if (!first || occ.row.rowIndex < first.occ.row.rowIndex) first = { occ, cell };
      if (!last || occ.row.rowIndex > last.occ.row.rowIndex) last = { occ, cell };
    }
    if (!first || !last) return;
    const address = (entry: End) => ({
      tableId: target.tableId,
      rowId: entry.occ.row.id,
      cellId: entry.cell.id,
      rowIndex: entry.occ.row.rowIndex,
      gridColumn: entry.cell.gridColumn,
      gridSpan: entry.cell.gridSpan,
    });
    const selection = cellSelectionBetween(layout, address(first), address(last));
    if (selection) host.setCellSelection(selection);
    if (focusPage) host.pagesLayer.focus({ preventScroll: true });
  }

  // ── Drag ────────────────────────────────────────────────────────────────────────────────

  /** Every open column boundary of the shown fragment, in table-local points. */
  function dropSlots(target: Shown): ColumnDropSlot[] {
    const placed = place(host.read().layout, target);
    const run = columnMoveRun(
      partOfTableIn(host.session(), target.tableId),
      target.tableId,
      target.gridColumnId
    );
    if (!placed || !run) return [];
    const edges = placed.table.columnEdges;
    const count = edges.length - 1;
    // The painted grid must be the stored grid, or a boundary would name the wrong column.
    if (count !== run.ids.length) return [];
    const slots: ColumnDropSlot[] = [];
    for (let visual = 0; visual <= count; visual += 1) {
      const boundary = target.rtl ? count - visual : visual;
      if (run.open[boundary]) slots.push({ boundary, x: edges[visual]! });
    }
    return slots;
  }

  function track(): void {
    if (!press?.slots) return;
    const placed = place(host.read().layout, press.target);
    if (!placed) return;
    const scale = host.scale();
    const rect = host.pagesLayer.getBoundingClientRect();
    const tableLeft = placed.origin.x + placed.table.box.x + host.pageOffsetX(placed.occ.pageIndex);
    const localX = (press.lastX - rect.left) / scale - tableLeft;
    let slot: ColumnDropSlot | null = null;
    for (const candidate of press.slots) {
      if (!slot || Math.abs(candidate.x - localX) < Math.abs(slot.x - localX)) slot = candidate;
    }
    if (slot?.boundary !== press.slot?.boundary || !press.plan) {
      press.slot = slot;
      press.plan = slot
        ? planColumnDrop(
            moveInput(press.target.rtl),
            press.target.tableId,
            press.target.gridColumnId,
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
      indicator.title = host.explainRefusal(plan.reason);
    }
    indicator.style.left = `${(tableLeft + slot.x) * scale - 1}px`;
    indicator.style.top = `${(placed.origin.y + placed.table.box.y) * scale}px`;
    indicator.style.height = `${placed.table.box.height * scale}px`;
    if (indicator.parentNode !== layer) layer.append(indicator);
  }

  function onMove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return;
    press.lastX = event.clientX;
    if (!press.slots) {
      if (Math.abs(event.clientX - press.startX) < DRAG_THRESHOLD_PX) return;
      press.slots = dropSlots(press.target);
      grip.dataset.dragging = 'true';
      dragged = true;
      menu.close(false);
    }
    track();
  }

  function onUp(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return;
    const { slots, plan } = press;
    finish();
    // A press without a drag is a click: the grip's `click` opens the menu.
    if (slots === null) return;
    // No open boundary to offer: the painted grid is not the stored one, or the grid is
    // irregular. The drop says why instead of doing nothing.
    const dropped: MovePlan | null =
      plan ?? (slots.length === 0 ? refusedMove(MOVE_COLUMNS_IRREGULAR) : null);
    if (dropped) apply(dropped);
    host.pagesLayer.focus({ preventScroll: true });
  }

  function onCancel(event: PointerEvent): void {
    if (press && event.pointerId === press.pointerId) finish();
  }

  let unlistenKey: (() => void) | null = null;

  function onEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !press?.slots) return;
    event.preventDefault();
    finish();
  }

  function finish(): void {
    indicator.remove();
    unlistenKey?.();
    unlistenKey = null;
    if (!press) return;
    delete grip.dataset.dragging;
    if (grip.hasPointerCapture?.(press.pointerId)) grip.releasePointerCapture(press.pointerId);
    grip.removeEventListener('pointermove', onMove);
    grip.removeEventListener('pointerup', onUp);
    grip.removeEventListener('pointercancel', onCancel);
    grip.removeEventListener('lostpointercapture', onCancel);
    press = null;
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
      target: shown,
      lastX: event.clientX,
      slots: null,
      slot: null,
      plan: null,
    };
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
    // The pill can leave the page under a press (a collaborator's edit, view mode), and then
    // its pointerup never comes: losing the capture ends the press.
    grip.addEventListener('lostpointercapture', onCancel);
    unlistenKey = host.listeners.onDocument('keydown', onEscape);
    try {
      grip.setPointerCapture?.(event.pointerId);
    } catch {
      // The listeners above still see the press on the grip.
    }
  });
  grip.addEventListener('mousedown', guard);
  // A press without a drag, or a script's `click()`: open or close the column menu.
  grip.addEventListener('click', (event) => {
    guard(event);
    if (dragged) {
      dragged = false;
      return;
    }
    toggleMenu('pointer');
  });
  // In suggesting mode a column move has no tracked form: the grip says so. The grip stays
  // available, because it also opens the menu.
  const markGrip = () => {
    const label = host.label('table.columnGrip');
    const reason =
      host.read().editingMode === 'suggest'
        ? host.explainRefusal(SUGGESTING_COLUMN_MOVE_REFUSAL)
        : null;
    if (reason) grip.setAttribute('aria-description', reason);
    else grip.removeAttribute('aria-description');
    grip.dataset.tooltip = reason ? `${label} ${reason}` : label;
  };
  grip.addEventListener('pointerenter', markGrip);
  grip.addEventListener('focus', markGrip);
  // The keyboard path: Enter, Space, or Down opens the menu; Left or Right moves the column.
  grip.addEventListener('keydown', (event) => {
    if (!shown) return;
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      guard(event);
      if (event.key !== 'ArrowDown' || !menu.isOpen()) toggleMenu('keyboard');
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    guard(event);
    const target = shown;
    const plan = planMoveColumn(
      moveInput(target.rtl),
      { tableId: target.tableId, cellIds: [] },
      event.key === 'ArrowLeft' ? 'left' : 'right',
      target.gridColumnId
    );
    // A refusal reaches the reader through the surface's refusal notice.
    apply(plan);
    // The column keeps its id, so the grip follows it to its new place and keeps focus.
    hovered = null;
    update();
    grip.focus({ preventScroll: true });
  });

  insert.addEventListener('pointerdown', (event) => {
    guard(event);
    // An open menu's capture-phase close schedules a hide; this press keeps the pill.
    clearHideTimer();
  });
  insert.addEventListener('mousedown', guard);
  const markInsert = () =>
    markTableChromeControl(
      insert,
      shown ? host.handlePlan(hitOf(shown), { type: 'insertColumn', where: 'right' }) : null,
      host.explainRefusal
    );
  insert.addEventListener('pointerenter', markInsert);
  insert.addEventListener('focus', markInsert);
  // `click` also fires for Enter and Space, so the keyboard reaches the same edit.
  insert.addEventListener('click', (event) => {
    guard(event);
    run({ type: 'insertColumn', where: 'right' });
  });
  pill.addEventListener('pointerenter', () => clearHideTimer());

  /** Open the column menu over the shown column, or close it when it is open. */
  function toggleMenu(trigger: 'pointer' | 'keyboard'): void {
    if (menu.isOpen()) {
      // The focus was in the menu, and the press does not move it: it goes back to the grip.
      menu.close(true);
      return;
    }
    const target = shown;
    if (!target || host.read().editingMode === 'view') return;
    clearHideTimer();
    // The column is the selection while its menu is open, so the menu rows act on it.
    selectColumn(target, false);
    menu.open(
      grip,
      {
        kind: 'column',
        tableId: target.tableId,
        trigger,
        label: host.label('table.columnOptions'),
      },
      () => menuRows(target)
    );
  }

  /** The engine's own column menu, for a host that renders none. */
  function menuRows(target: Shown): HandleMenuRow[] {
    const plan = (command: TableHandleCommand) => () => host.handlePlan(hitOf(target), command);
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
      plan: plan(command),
      run: () => run(command),
    });
    const left = { type: 'moveColumn', direction: 'left' } as const;
    const right = { type: 'moveColumn', direction: 'right' } as const;
    return [
      item('table.insertColumnLeft', 'table.insertColumnLeft', 'view_column', {
        type: 'insertColumn',
        where: 'left',
      }),
      item('table.insertColumnRight', 'table.insertColumnRight', 'view_column', {
        type: 'insertColumn',
        where: 'right',
      }),
      item('table.moveColumnLeft', 'table.moveColumnLeft', 'arrow_back', left, {
        separatorBefore: true,
      }),
      item('table.moveColumnRight', 'table.moveColumnRight', 'arrow_forward', right),
      {
        id: 'table.selectColumn',
        label: host.label('table.selectColumn'),
        icon: 'view_column',
        separatorBefore: true,
        plan: () => null,
        run: () => selectColumn(target),
      },
      item(
        'table.deleteColumn',
        'table.deleteColumn',
        'view_column',
        { type: 'deleteColumn' },
        {
          destructive: true,
          separatorBefore: true,
        }
      ),
    ];
  }

  // ── Hover and paint ─────────────────────────────────────────────────────────────────────

  // A split w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) takes its first
  // non-repeated occurrence. Remember only the most recent lookup per
  // immutable page, including misses on pages before the caret.
  const caretColumns = new WeakMap<
    readonly TableInteractionOccurrence[],
    { id: string; target: Target | null }
  >();
  function columnForParagraph(
    rows: readonly TableInteractionOccurrence[],
    id: string
  ): Target | null {
    for (const occ of rows) {
      if (occ.row.isHeaderRepeat) continue;
      const cell = occ.row.cells.find((entry) =>
        entry.blocks.some((block) => block.kind === 'paragraph' && block.paragraphId === id)
      );
      if (!cell?.gridColumnId) continue;
      return {
        tableId: occ.table.tableId,
        gridColumnId: cell.gridColumnId,
        pageIndex: occ.pageIndex,
      };
    }
    return null;
  }

  /** The caret's column, so the keyboard can reach a transparent pill without a pointer. */
  function caretTarget(layout: SemanticLayout, selection: SemanticSelection): Target | null {
    const id = selection.head.paragraphId;
    // The part's node index answers for body text without the layout's table index.
    if (!paragraphMaybeInTableCell(host.session().part(), id)) return null;
    if (!tableContextAt(layout, id)) return null;
    for (let i = 0; i < layout.pages.length; i++) {
      const rows = tableOccurrencesOnPage(layout, i);
      if (!rows.length) continue;
      let known = caretColumns.get(rows);
      if (known?.id !== id) {
        known = { id, target: columnForParagraph(rows, id) };
        caretColumns.set(rows, known);
      }
      if (known.target) return known.target;
    }
    return null;
  }

  function update(): void {
    const { layout, selection, editingMode } = host.read();
    if (press?.slots) return;
    const focused =
      pill.contains(pill.ownerDocument.activeElement) ||
      menu.isOpen() ||
      menu.owns(pill.ownerDocument.activeElement);
    const kept = focused && shown ? place(layout, shown) : null;
    // The focused column is gone, deleted here or by a collaborator: focus returns to the page.
    if (focused && (!kept || editingMode === 'view')) {
      menu.close(false);
      host.pagesLayer.focus({ preventScroll: true });
    }
    const target =
      editingMode === 'view'
        ? null
        : kept && shown
          ? shown
          : (hovered ?? caretTarget(layout, selection));
    const placed = target ? place(layout, target) : null;
    if (!target || !placed) {
      shown = null;
      menu.close(false);
      pill.remove();
      return;
    }
    shown = {
      tableId: target.tableId,
      gridColumnId: target.gridColumnId,
      pageIndex: placed.occ.pageIndex,
      rowId: placed.rowId,
      rtl: visualRtlOf(placed.table),
    };
    pill.dataset.hover = String(target === hovered || focused);
    pill.dataset.armed = String(target === hovered && armed);
    paint(placed);
  }

  /** Stand the pill above the column's top border, centered on the column. */
  function paint(placed: Placed): void {
    const scale = host.scale();
    const offsetX = host.pageOffsetX(placed.occ.pageIndex);
    const { table, column } = placed;
    const left = table.columnEdges[column] ?? 0;
    const right = table.columnEdges[column + 1] ?? table.box.width;
    pill.dataset.tableId = placed.table.tableId;
    pill.dataset.gridColumnId = shown!.gridColumnId;
    for (const button of [grip, insert]) {
      button.dataset.tableId = placed.table.tableId;
      button.dataset.gridColumnId = shown!.gridColumnId;
    }
    const names: [HTMLButtonElement, TableInteractionLabelKey][] = [
      [grip, 'table.columnGrip'],
      [insert, 'table.insertColumnRight'],
    ];
    for (const [button, key] of names) {
      button.setAttribute('aria-label', host.label(key));
      button.dataset.tooltip = host.label(key);
    }
    // The availability follows the shown column and the mode, not the last pointer visit.
    markGrip();
    // The "+" plan is a dry run over every row, so it runs only for a "+" in reach: focused or
    // under the pointer. A pill that follows the caret through typing does not plan it.
    if (insert.matches(':focus, :hover')) markInsert();
    else markTableChromeControl(insert, null, host.explainRefusal);
    // Attached before it is measured, so the first paint already keeps clear of its neighbors.
    if (pill.parentNode !== layer) layer.append(pill);
    const tableLeft = (placed.origin.x + table.box.x + offsetX) * scale;
    const tableRight = tableLeft + table.box.width * scale;
    // Centered on the column, but inside the table's side edges: the row pill hangs outside
    // one side edge and the table grip outside the other top corner, so a narrow edge column
    // moves the pill inward and it never meets either.
    const half = pill.offsetWidth / 2;
    // A row pill moved inward at a narrow page margin reaches past the table edge: keep clear
    // of its inner side too.
    const rowPill = rowPillIn(layer);
    const rowPillX = rowPill
      ? rowPillInnerX(tableLeft, tableRight, shown!.rtl, rowPill.offsetWidth, layer.clientWidth)
      : null;
    const [rowSide, gripSide] = shown!.rtl
      ? [Math.min(tableRight, rowPillX ?? tableRight), tableLeft - TABLE_GRIP_GAP_PX]
      : [Math.max(tableLeft, rowPillX ?? tableLeft), tableRight + TABLE_GRIP_GAP_PX];
    const low = (shown!.rtl ? gripSide : rowSide) + PILL_GAP_PX + half;
    const high = (shown!.rtl ? rowSide : gripSide) - PILL_GAP_PX - half;
    const center = tableLeft + ((left + right) / 2) * scale;
    const centerX = high >= low ? Math.min(Math.max(center, low), high) : center;
    const tableTop = (placed.origin.y + table.box.y) * scale;
    const pageTop = (host.read().layout.pages[placed.occ.pageIndex]?.box.y ?? 0) * scale;
    pill.style.left = `${centerX}px`;
    pillHeight = pill.offsetHeight;
    const bottomY = columnPillBottomY(tableTop, pageTop, pillHeight);
    pillOverlap = Math.max(0, bottomY - tableTop);
    pill.style.top = `${bottomY}px`;
  }

  /**
   * The pointer is over the seen pill while it lets presses through. The pill keeps its
   * column, so it never moves away from a pointer on its way to a button. It takes the pointer
   * above the table's top edge. A pill moved down onto the first row lets presses on the text
   * under it through.
   */
  function overSeenPill(event: PointerEvent): boolean {
    if (!hovered || pill.dataset.hover !== 'true' || !pill.isConnected) return false;
    const box = pill.getBoundingClientRect();
    const inside =
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (!inside || box.width === 0) return false;
    clearHideTimer();
    if (!armed && event.clientY <= box.bottom - pillOverlap + EDGE_GRACE_PX) {
      armed = true;
      update();
    }
    return true;
  }

  /** Whether the fragment of `occ` lies inside the hovered table's fragment on its page. */
  function insideHovered(layout: SemanticLayout, occ: TableInteractionOccurrence): boolean {
    const outer = hovered ? place(layout, hovered) : null;
    if (!outer || outer.occ.pageIndex !== occ.pageIndex) return false;
    return tableFragmentWithin(
      { origin: occ.pageContentBox, box: occ.table.box },
      { origin: outer.origin, box: outer.table.box }
    );
  }

  function onPointerMove(event: PointerEvent): void {
    const over = event.target as Node | null;
    if (press || pill.contains(over) || menu.owns(over)) return;
    const { layout, editingMode, selection } = host.read();
    if (editingMode === 'view') return;
    const rect = host.pagesLayer.getBoundingClientRect();
    const scale = host.scale();
    const x = (event.clientX - rect.left) / scale;
    const y = (event.clientY - rect.top) / scale;
    const onSurface = pointerOnSurface(host.pagesLayer, event);
    const pageIndex = onSurface ? pageAtY(layout, y) : -1;
    let best: {
      table: TableFragmentRecord;
      occ: TableInteractionOccurrence;
      column: number;
      /** Near or above the table's top edge, where the pill takes the pointer. */
      outside: boolean;
    } | null = null;
    if (pageIndex >= 0) {
      const offsetX = host.pageOffsetX(pageIndex);
      for (const [table, occ] of fragmentsOnPage(layout, pageIndex)) {
        const localX = x - occ.pageContentBox.x - offsetX - table.box.x;
        const localY = y - occ.pageContentBox.y - table.box.y;
        if (localX < 0 || localX > table.box.width || localY > table.box.height) continue;
        const keeps = hovered?.tableId === table.tableId && hovered.pageIndex === pageIndex;
        // A host style that makes the pill taller keeps it in reach.
        const reach = Math.max(COLUMN_REACH_PX, COLUMN_PILL_GAP_PX + pillHeight + EDGE_GRACE_PX);
        if (localY < -(keeps ? reach : COLUMN_BAND_PX) / scale) continue;
        // The reach above a footer can overlap the last body row. Do not cover
        // its dividers with a footer control until the pointer enters the footer.
        if (localY < 0 && !sameStoryPart(host.session(), table.tableId, selection.head.paragraphId))
          continue;
        let column = -1;
        for (let index = 0; index < table.columnEdges.length - 1; index += 1) {
          if (localX >= table.columnEdges[index]! && localX <= table.columnEdges[index + 1]!) {
            column = index;
            break;
          }
        }
        if (column < 0) continue;
        if (!best || occ.nestingDepth > best.occ.nestingDepth)
          best = { table, occ, column, outside: localY < EDGE_GRACE_PX / scale };
      }
    }
    // A pill keeps its column under the pointer, unless the pointer is in a table nested
    // deeper inside the hovered one, whose own pill is under this one. Another table under
    // the pill, such as a page header table above a continued fragment, does not take it.
    const nestedUnder =
      best !== null && best.occ.nestingDepth > hoveredDepth && insideHovered(layout, best.occ);
    if (onSurface && !nestedUnder && overSeenPill(event)) return;
    const found = best ? columnAt(best.table, best.column) : null;
    if (best && found) {
      clearHideTimer();
      if (
        hovered?.gridColumnId === found.gridColumnId &&
        hovered.tableId === best.table.tableId &&
        hovered.pageIndex === best.occ.pageIndex &&
        armed === best.outside
      )
        return;
      // Deeper over the cells the pill is seen but lets a press through, so text under it stays
      // reachable. Near or above the top edge, on the way up to the pill, it takes the pointer.
      armed = best.outside;
      hoveredDepth = best.occ.nestingDepth;
      hovered = {
        tableId: best.table.tableId,
        gridColumnId: found.gridColumnId,
        pageIndex: best.occ.pageIndex,
      };
      update();
      return;
    }
    if (!menu.isOpen()) scheduleHide();
  }

  const unlistenMove = host.listeners.onDocument('pointermove', onPointerMove);

  return {
    update,
    destroy() {
      // The menu first: closing it schedules a hide, which the clear below then cancels.
      menu.destroy();
      clearHideTimer();
      finish();
      unlistenMove();
      pill.remove();
    },
  };
}
