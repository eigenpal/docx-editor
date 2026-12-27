// The grip outside a table's top-right corner: a press selects the whole table, and a drag
// moves it. When the host registered a table menu renderer (`setTableMenuChrome`), the press
// also opens the table menu. The row and column handles share its sheet. A table is a `w:tbl`
// (`CT_Tbl`, ECMA-376 Part 1, 17.4.37).
//
// Its own sheet, not the table furniture's: that layer is cleared on every hover change, and
// this handle has to outlive those while the caret is in the table. A visually right-to-left
// table (`w:bidiVisual`, 17.4.1) has the grip outside its top-left corner, which is where its
// first row starts.

import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import type { TableInteractionLabelKey } from '@docx-editor.dev/core/contracts/editor';
import { caretAt } from '../layout/semantic-interaction.ts';
import {
  tableContextAt,
  wholeTableCellSelection,
  type CellSelection,
} from '../layout/semantic-cell-selection.ts';
import { pageAtY } from '../layout/semantic-hit-test.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  TableFragmentRecord,
} from '../layout/semantic-records.ts';
import {
  findTableInteractionAt,
  tableInteractionIndex,
  tableOccurrencesOnPage,
} from '../layout/semantic-table-interaction.ts';
import type { ExecResult } from '../contracts/editor.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import { paragraphMaybeInTableCell } from './caret-table-candidate.ts';
import { historyShortcutOf } from './history-shortcut.ts';
import { hostTimers } from './host-realm.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { createTableDrag, TABLE_DRAG_THRESHOLD_PX } from './surface-table-drag.ts';
import { tableStepPlan } from './surface-table-keyboard-move.ts';
import { createTableColumnHandle } from './surface-table-column-handle.ts';
import { createTableRowHandle } from './surface-table-row-handle.ts';
import { icon } from './surface-table-handle-menu.ts';
import { createTableGripMenu } from './surface-table-grip-menu.ts';
import type { TableMenuRequests } from './table-menu-chrome.ts';
import { pointerOnSurface } from './surface-table-pointer.ts';
import { partOfTableIn } from './surface-table-story.ts';
import { sameStoryPart } from './surface-scope.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import type { TableHandleCommand, TableInsertHit } from './surface-table-hover-plans.ts';

const HOVER_HIDE_MS = 120;
/** CSS pixels, not points, so the gap to the table stays the same at every zoom. */
const HANDLE_SIZE_PX = 16;
const HANDLE_GAP_PX = 2;
/** A press that travels farther than this is a drag, not a click that opens the menu. */
const CLICK_SLOP_PX = TABLE_DRAG_THRESHOLD_PX;

export interface SurfaceTableSelectHandleHost {
  readonly pagesLayer: HTMLElement;
  readonly layer: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  scale(): number;
  pageOffsetX(pageIndex: number): number;
  read(): {
    readonly layout: SemanticLayout;
    readonly selection: SemanticSelection;
    readonly editingMode: SurfaceEditingMode;
    /** The author, which a suggested row move records. */
    readonly author?: string | undefined;
  };
  label(key: TableInteractionLabelKey): string;
  setCellSelection(cells: CellSelection): void;
  session(): TreeDocxSessionView;
  applyTableCommandPlan(plan: TableCommandPlan): ExecResult;
  /** The plan of a row or column handle command, read only. */
  handlePlan(hit: TableInsertHit, command: TableHandleCommand): TableCommandPlan | null;
  /** An engine refusal reason in the reader's language. */
  explainRefusal(reason: string): string;
  /** Undo or redo, for a history shortcut pressed while a handle has the focus. */
  history(kind: 'undo' | 'redo'): void;
  /** The host's table menu renderers, asked when a grip opens its menu. */
  readonly tableMenus?: TableMenuRequests | undefined;
}

export interface SurfaceTableSelectHandle {
  update(): void;
  destroy(): void;
}

interface Target {
  readonly tableId: string;
  readonly pageIndex: number;
}

interface OutermostTable {
  readonly table: TableFragmentRecord;
  readonly origin: LayoutBox;
}

function containsTable(block: TableFragmentRecord, tableId: string): boolean {
  if (block.tableId === tableId) return true;
  return block.rows.some((row) =>
    row.cells.some((cell) =>
      cell.blocks.some((child) => child.kind === 'table' && containsTable(child, tableId))
    )
  );
}

/** The top-level table on a page that holds `tableId`, itself or nested, with its story's origin. */
function outermostTableOnPage(
  layout: SemanticLayout,
  tableId: string,
  pageIndex: number
): OutermostTable | null {
  const page = layout.pages[pageIndex];
  if (!page) return null;
  const find = (blocks: readonly BlockFragmentRecord[]): TableFragmentRecord | null =>
    blocks.find(
      (block): block is TableFragmentRecord =>
        block.kind === 'table' && containsTable(block, tableId)
    ) ?? null;
  const inBody = find(page.fragments);
  if (inBody) return { table: inBody, origin: page.contentBox };
  for (const story of [page.header, page.footer]) {
    const found = story ? find(story.fragments) : null;
    if (found && story) return { table: found, origin: story.box };
  }
  return null;
}

export function createSurfaceTableSelectHandle(
  host: SurfaceTableSelectHandleHost
): SurfaceTableSelectHandle {
  const { layer } = host;
  const timers = hostTimers(() => layer);
  let hovered: Target | null = null;
  let hideTimer: number | null = null;
  let shownTableId: string | null = null;
  // Positioned tables move by their anchor properties, which the editor does not edit yet.
  let shownFloating = false;
  // Sheet top-left corner of the shown table fragment: a drag carries this corner.
  let shownCorner: { x: number; y: number } | null = null;
  const drag = createTableDrag({
    pagesLayer: host.pagesLayer,
    layer,
    listeners: host.listeners,
    frames: timers,
    scale: () => host.scale(),
    pageOffsetX: (pageIndex) => host.pageOffsetX(pageIndex),
    layout: () => host.read().layout,
    partOf: (tableId) => partOfTableIn(host.session(), tableId),
    applyTableCommandPlan: (plan) => host.applyTableCommandPlan(plan),
  });
  // The row controls share this sheet: they also have to outlive the furniture's hover repaints.
  const rowHandle = createTableRowHandle({ ...host, frames: timers });
  const columnHandle = createTableColumnHandle({ ...host, frames: timers });

  const button = layer.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'docx-table-select-handle';
  button.append(icon(layer.ownerDocument, 'drag_indicator'));
  button.style.position = 'absolute';
  button.style.pointerEvents = 'auto';
  const guard = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const menu = createTableGripMenu({
    layer,
    listeners: host.listeners,
    requests: host.tableMenus,
    explain: host.explainRefusal,
    onClose: () => update(),
    home: () => host.pagesLayer.focus({ preventScroll: true }),
  });
  // Where the last press started: a click that ends far from it was a drag.
  let pressAt: { readonly x: number; readonly y: number } | null = null;
  // Whether the last press dragged the table: its click then neither selects nor opens.
  let pressDragged = false;
  button.addEventListener('pointerdown', (event) => {
    guard(event);
    pressAt = { x: event.clientX, y: event.clientY };
    pressDragged = false;
    const mode = host.read().editingMode;
    if (!shownTableId || shownFloating || mode === 'view') return;
    clearHideTimer();
    drag.press(
      event,
      shownTableId,
      button,
      mode === 'suggest' ? 'refuse' : 'move',
      shownCorner ?? undefined
    );
  });
  button.addEventListener('mousedown', guard);
  // A press without a drag, Enter, or Space: select the table, and open its menu when the host
  // renders one. A second press closes the menu.
  button.addEventListener('click', (event) => {
    guard(event);
    const start = pressAt;
    pressAt = null;
    if (pressDragged && event.detail > 0) return;
    if (start && event.detail > 0) {
      const travel = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      if (travel > CLICK_SLOP_PX) return;
    }
    const trigger = event.detail === 0 ? 'keyboard' : 'pointer';
    if (menu.isOpen()) {
      // The focus was in the menu, and the press does not move it: it goes back to the grip.
      menu.close(true);
      return;
    }
    const tableId = shownTableId;
    const cells = tableId ? wholeTableCellSelection(host.read().layout, tableId) : null;
    if (!tableId || !cells) return;
    host.setCellSelection(cells);
    const label = host.label('table.tableOptions');
    if (
      host.read().editingMode !== 'view' &&
      menu.open(button, { kind: 'table', tableId, trigger, label }, null)
    )
      return;
    host.pagesLayer.focus({ preventScroll: true });
  });
  button.addEventListener('pointerenter', () => clearHideTimer());
  // With the handle focused, Up and Down move the table one block, as a drag would move it.
  button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    guard(event);
    const tableId = shownTableId;
    if (!tableId || shownFloating || host.read().editingMode === 'view') return;
    const direction = event.key === 'ArrowUp' ? 'up' : 'down';
    const plan = tableStepPlan(partOfTableIn(host.session(), tableId), tableId, direction);
    // A refusal, such as a step past locked content or a move in suggesting mode, says why:
    // `applyTableCommandPlan` is the chrome path, which publishes and reports it once.
    host.applyTableCommandPlan(plan);
    // The table keeps its node id, so the handle follows it and keeps focus.
    button.focus({ preventScroll: true });
  });

  function clearHideTimer(): void {
    if (hideTimer === null) return;
    timers.clearTimeout(hideTimer);
    hideTimer = null;
  }

  function caretTarget(layout: SemanticLayout, selection: SemanticSelection): Target | null {
    // The part's node index answers for body text without the layout's table index.
    if (!paragraphMaybeInTableCell(host.session().part(), selection.head.paragraphId)) return null;
    const tableId = tableContextAt(layout, selection.head.paragraphId)?.tableId;
    const pageIndex =
      tableId === undefined ? undefined : caretAt(layout, selection.head)?.pageIndex;
    return tableId === undefined || pageIndex === undefined ? null : { tableId, pageIndex };
  }

  function update(): void {
    rowHandle.update();
    columnHandle.update();
    const { layout, selection, editingMode } = host.read();
    if (menu.isOpen() && editingMode === 'view') menu.close(false);
    const caretParagraphId = selection.head.paragraphId;
    // A hover names a table on a page. After an edit moves that table (a drag to another
    // page, a page break above it, a collaborator's edit), the hover names nothing; the
    // caret's table then decides.
    const hoveredFound = hovered
      ? outermostTableOnPage(layout, hovered.tableId, hovered.pageIndex)
      : null;
    if (hovered && !hoveredFound) {
      hovered = null;
      clearHideTimer();
    }
    const useHover =
      editingMode !== 'view' &&
      hovered !== null &&
      hoveredFound !== null &&
      sameStoryPart(host.session(), hovered.tableId, caretParagraphId);
    const target =
      editingMode === 'view' ? null : useHover ? hovered : caretTarget(layout, selection);
    const found = !target
      ? null
      : useHover
        ? hoveredFound
        : outermostTableOnPage(layout, target.tableId, target.pageIndex);
    if (menu.isOpen() && found?.table.tableId !== shownTableId) menu.close(false);
    if (!target || !found) {
      shownTableId = null;
      shownCorner = null;
      // A drag that lost its handle cannot end with a drop; end it where it stands.
      if (drag.dragging()) drag.cancel();
      button.remove();
      return;
    }
    const { table, origin } = found;
    const scale = host.scale();
    const offsetX = host.pageOffsetX(target.pageIndex);
    shownTableId = table.tableId;
    shownFloating = table.floatingWrap !== undefined;
    button.dataset.tableId = table.tableId;
    button.dataset.draggable = String(!shownFloating && editingMode === 'edit');
    // A press, Enter, or Space selects the table; with a host menu for tables it also opens
    // the menu. The tooltip also names the drag.
    const hasMenu = menu.available('table');
    if (hasMenu) button.setAttribute('aria-haspopup', 'menu');
    else button.removeAttribute('aria-haspopup');
    if (hasMenu && !menu.isOpen()) button.setAttribute('aria-expanded', 'false');
    if (!hasMenu) button.removeAttribute('aria-expanded');
    // With a menu, a press opens the table options, so the name says so.
    const name = host.label(hasMenu ? 'table.tableOptions' : 'table.selectTable');
    button.setAttribute('aria-label', name);
    button.title = `${host.label('table.dragTable')}. ${name}`;
    shownCorner = { x: origin.x + table.box.x + offsetX, y: origin.y + table.box.y };
    // Outside the corner where the first row ends, so it never covers the first column's
    // handle: top-right, or top-left in a visually right-to-left table.
    const rtl = table.rows.some((row) =>
      row.cells.some((cell) => cell.logicalGridColumn !== undefined)
    );
    const left = (origin.x + table.box.x + offsetX) * scale;
    const right = left + table.box.width * scale;
    button.dataset.corner = rtl ? 'left' : 'right';
    button.style.left = `${rtl ? left - HANDLE_SIZE_PX - HANDLE_GAP_PX : right + HANDLE_GAP_PX}px`;
    button.style.top = `${(origin.y + table.box.y) * scale - HANDLE_SIZE_PX - HANDLE_GAP_PX}px`;
    if (button.parentNode !== layer) layer.append(button);
  }

  function onPointerMove(event: PointerEvent): void {
    // Read from the event, not from enter/leave state: a button moved or removed under a
    // still pointer gets no `pointerleave`.
    const over = button.contains(event.target as Node | null);
    // A drag of the table closes its menu, as a drag of a row or a column closes theirs.
    if (drag.dragging()) pressDragged = true;
    if (drag.dragging() && menu.isOpen()) menu.close(false);
    if (over || drag.dragging() || menu.isOpen()) return;
    const { layout } = host.read();
    const rect = host.pagesLayer.getBoundingClientRect();
    const scale = host.scale();
    const x = (event.clientX - rect.left) / scale;
    const y = (event.clientY - rect.top) / scale;
    const pageIndex = pointerOnSurface(host.pagesLayer, event) ? pageAtY(layout, y) : -1;
    // Only a w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) on the hovered page can be hit: in its
    // body, or in its w:hdr or w:ftr (CT_HdrFtr, §17.10.4, §17.10.3). A page without one
    // skips the document-wide index, so a text drag over such pages reads no other page.
    const hit =
      pageIndex >= 0 && tableOccurrencesOnPage(layout, pageIndex).length > 0
        ? findTableInteractionAt(
            tableInteractionIndex(layout),
            x,
            y,
            layout,
            host.pageOffsetX(pageIndex),
            pageIndex
          )
        : null;
    if (hit) {
      clearHideTimer();
      if (hovered?.tableId === hit.tableId && hovered.pageIndex === hit.pageIndex) return;
      hovered = { tableId: hit.tableId, pageIndex: hit.pageIndex };
      update();
      return;
    }
    if (!hovered || hideTimer !== null) return;
    timers.migrate();
    hideTimer = timers.setTimeout(() => {
      hideTimer = null;
      hovered = null;
      update();
    }, HOVER_HIDE_MS);
  }

  const unlisten = host.listeners.onDocument('pointermove', onPointerMove);
  // A handle or its menu has the focus after a keyboard move or a menu row, outside the pages
  // that own the editor keymap. Undo and redo still have to reach the document from there.
  const onLayerKeyDown = (event: KeyboardEvent) => {
    const kind = historyShortcutOf(event);
    if (!kind) return;
    event.preventDefault();
    event.stopPropagation();
    host.history(kind);
  };
  layer.addEventListener('keydown', onLayerKeyDown);

  return {
    update,
    destroy() {
      clearHideTimer();
      menu.destroy();
      drag.destroy();
      rowHandle.destroy();
      columnHandle.destroy();
      unlisten();
      layer.removeEventListener('keydown', onLayerKeyDown);
      layer.remove();
    },
  };
}
