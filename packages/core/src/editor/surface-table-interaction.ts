// Table interaction furniture for the paginated surface.
//
// A contenteditable=false sibling layer over painted pages. Geometry and targets come only
// from semantic layout records — never from painted table DOM.

import type { ExecResult } from '../contracts/editor.ts';
import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import { readTwipsMeasure, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  pointerResizeTopology,
  tableResizeMinimums,
  validateTableResizeGrid,
} from '../store/store/table-resize-grid.ts';
import { readEditableTableTopology } from '../store/store/tree-op-table-topology.ts';
import { wmlAttributeValue, wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import {
  MAX_TABLE_COLUMN_WIDTH_TWIPS,
  MAX_TABLE_WIDTH_TWIPS,
  MIN_TABLE_COLUMN_WIDTH_TWIPS,
  MIN_TABLE_ROW_HEIGHT_TWIPS,
} from '../store/store/table-constraints.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { sameStoryPart } from './surface-scope.ts';
import { findTableOnPage, partOfTableIn } from './surface-table-story.ts';
import type { CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import { hostTimers } from './host-realm.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import {
  planTableCommand,
  planTableRowHeightResize,
  type TableCommandPlan,
} from './table-command-plan.ts';
import { pageAtY } from '../layout/semantic-hit-test.ts';
import { rowHeightForResizePt } from '../layout/table-row-record-fields.ts';
import {
  findTableInteractionAt,
  tableInteractionIndex,
  tableInteractionTargetIdentity,
  type TableDividerHit,
  type TableInteractionHit,
  type TableInteractionIndex,
} from '../layout/semantic-table-interaction.ts';
import type {
  TableColumnDividerResizeTarget,
  TableRightEdgeResizeTarget,
} from '@docx-editor.dev/core/contracts/editor';
import {
  findTableOccurrence,
  tableColumnDividerResizeTargetFrom,
  tableRightEdgeResizeTargetFrom,
  tableRowOccurrenceTargetFrom,
  type TableOccurrenceRef,
  type TableRowOccurrenceTarget,
} from '../layout/table-interaction-targets.ts';
import type { TableInteractionLabelKey } from './table-chrome.ts';
import {
  tableHandlePlan,
  type TableHandleCommand,
  type TableInsertHit,
} from './surface-table-hover-plans.ts';
import {
  createTableChromeRefusal,
  type TableChromeRefusalHost,
} from './surface-table-chrome-refusal.ts';

// The guide follows the rendered w:gridCol (CT_TblGridCol, 17.4.16) or
// w:trHeight (CT_Height, 17.4.80) boundary. ECMA-376 specifies neither
// the hover delay nor the hit radius. Keep both constant across zoom levels.
const HOVER_GUIDE_MS = 300;
const GRID_RADIUS_PX = 3;
// At 100% zoom the former 4 pt search radius was about 5 CSS pixels.
// Make the entire target draggable on printed borders at every zoom.
const BORDER_RADIUS_PX = 5;
const PT_TO_TWIPS = 20;

// A thick w:sz (CT_Border, ECMA-376 Part 1 §17.3.4, ST_EighthPointMeasure,
// §17.18.23) can extend past the usual target. Keep the guide on the grid
// line and include the painted part under the pointer in the same handle.
function handleRadiusPx(hit: TableDividerHit, scale: number): number {
  return Math.max(
    hit.painted ? BORDER_RADIUS_PX : GRID_RADIUS_PX,
    (hit.strokeReachPt ?? 0) * scale
  );
}

/** i18n keys for core-owned table insertion furniture — canonical in table-chrome.ts. @public */
export type { TableInteractionLabelKey } from './table-chrome.ts';

export interface SurfaceTableInteractionInput {
  readonly layout: SemanticLayout;
  readonly storeRevision: number;
  readonly selection: SemanticSelection;
  readonly cellSelection: CellSelection | null;
  readonly editingMode: SurfaceEditingMode;
  readonly themeColors: readonly import('../binding/document-theme.ts').DocumentThemeColorEntry[];
}

export interface SurfaceTableInteractionHost {
  readonly pagesLayer: HTMLElement;
  readonly furnitureLayer: HTMLElement;
  /** Document-level listeners that follow the pages to another window. */
  readonly listeners: SurfaceHostListeners;
  scale(): number;
  pageOffsetX(pageIndex: number): number;
  read(): SurfaceTableInteractionInput;
  session(): TreeDocxSessionView;
  applyTableCommandPlan(plan: TableCommandPlan): ExecResult;
  label(key: TableInteractionLabelKey): string;
  /** Where a refusal from table chrome goes: `lastRejection`, and the reader's language. */
  readonly refusal: TableChromeRefusalHost;
}

export interface SurfaceTableInteraction {
  update(): void;
  /** Repaint visible insertion furniture labels from the current resolver. */
  refreshLabels(): void;
  /** Drop a border drag in progress: the surface is moving to another window. */
  cancelDrag(): void;
  /** Apply a plan from table chrome, and explain a refusal to the reader. */
  applyChromePlan(plan: TableCommandPlan): ExecResult;
  /** The plan of a row or column handle command, read only. */
  handlePlan(
    hit: TableInsertHit,
    command: TableHandleCommand,
    author?: string
  ): TableCommandPlan | null;
  /** An engine refusal reason in the reader's language. */
  explainRefusal(reason: string): string;
  destroy(): void;
}

interface DragState {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startEdgePt: number;
  readonly leftTwips: number;
  readonly rightTwips: number;
  readonly tableWidthTwips: number;
  /** Grid twips per laid-out twip: a stated table width can stretch or shrink the grid. */
  readonly gridScale: number;
  /** Painted width of each grid column at drag start; the drag starts from these widths. */
  readonly layoutWidthsTwips: readonly number[] | null;
  readonly rowHeightTwips: number;
  readonly target: TableDividerHit;
  readonly ref: TableOccurrenceRef;
  readonly resizeTarget:
    TableColumnDividerResizeTarget | TableRightEdgeResizeTarget | TableRowOccurrenceTarget;
  readonly captureElement: HTMLElement;
  readonly minDeltaTwips: number;
  readonly maxDeltaTwips: number;
  readonly vertical: boolean;
  cancelled: boolean;
}

interface LastPointerSheet {
  readonly x: number;
  readonly y: number;
  readonly pageIndex: number;
}

// A vertical guide spans the table fragment. Crossing a row changes the drag
// target, but the same grid edge keeps its guide and any pending hover delay.
function sameGuide(a: TableDividerHit, b: TableDividerHit): boolean {
  if (a.kind !== b.kind || a.tableId !== b.tableId || a.pageIndex !== b.pageIndex) return false;
  if (a.kind === 'columnDivider' && b.kind === 'columnDivider') {
    return (
      a.edgeX === b.edgeX &&
      a.leftGridColumnId === b.leftGridColumnId &&
      a.rightGridColumnId === b.rightGridColumnId &&
      a.isHeaderRepeat === b.isHeaderRepeat
    );
  }
  if (a.kind === 'rightEdge' && b.kind === 'rightEdge') {
    return (
      a.edgeX === b.edgeX &&
      a.gridColumnId === b.gridColumnId &&
      a.isHeaderRepeat === b.isHeaderRepeat
    );
  }
  return tableInteractionTargetIdentity(a) === tableInteractionTargetIdentity(b);
}

function layoutWidthsOf(drag: DragState): { layoutWidthsTwips?: readonly number[] } {
  return drag.layoutWidthsTwips ? { layoutWidthsTwips: drag.layoutWidthsTwips } : {};
}

function clientToSheet(
  host: SurfaceTableInteractionHost,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const rect = host.pagesLayer.getBoundingClientRect();
  const scale = host.scale();
  return {
    x: (clientX - rect.left) / scale,
    y: (clientY - rect.top) / scale,
  };
}

function plannerMode(input: SurfaceTableInteractionInput): { editable: boolean; viewing: boolean } {
  const viewing = input.editingMode === 'view';
  return { editable: !viewing, viewing };
}

function occurrenceRef(
  layout: SemanticLayout,
  hit: Extract<
    TableInteractionHit,
    { kind: 'columnDivider' | 'rightEdge' | 'rowDivider' | 'insertRow' | 'insertColumn' }
  >
): TableOccurrenceRef | null {
  if (hit.kind === 'insertColumn') {
    return findTableOccurrence(layout, hit.tableId, hit.rowId, hit.isHeaderRepeat);
  }
  if ('rowId' in hit) {
    return findTableOccurrence(layout, hit.tableId, hit.rowId, hit.isHeaderRepeat);
  }
  return null;
}

/** Grid twips per laid-out twip of a table whose painted columns match its grid. */
function gridScaleOf(
  columnEdges: readonly number[] | undefined,
  gridColumns: number,
  gridTwips: number
): number {
  if (!columnEdges || columnEdges.length !== gridColumns + 1 || !(gridTwips > 0)) return 1;
  const laidOutTwips = (columnEdges.at(-1)! - columnEdges[0]!) * PT_TO_TWIPS;
  return laidOutTwips > 0 ? gridTwips / laidOutTwips : 1;
}

/**
 * Whether the table has a fixed layout (`w:tblLayout` `w:type="fixed"`, CT_TblLayoutType,
 * ST_TblLayoutType, 17.4.52). A fixed table paints its `w:gridCol` widths, so a column drag
 * starts from the grid and not from the painted widths.
 */
function hasFixedLayout(table: OoxmlElement): boolean {
  const tblPr = wmlChildNamed(table, 'tblPr');
  const layout = tblPr ? wmlChildNamed(tblPr, 'tblLayout') : undefined;
  return layout !== undefined && wmlAttributeValue(layout, 'type') === 'fixed';
}

/**
 * Painted width of each grid column in twips, in grid order. An autofit table (`w:tblLayout`,
 * 17.4.52) can paint columns at other widths than its `w:gridCol` (17.4.16) values, so a column
 * drag starts from these. A visual right-to-left table paints grid column 0 at the right. Keep
 * narrow columns at their painted widths. The drag limits apply to the final pair.
 */
function layoutGridWidthsTwips(
  table: TableOccurrenceRef['table'],
  gridColumns: number
): readonly number[] | null {
  const edges = table.columnEdges;
  if (gridColumns === 0 || edges.length !== gridColumns + 1) return null;
  const physical = edges
    .slice(1)
    .map((edge, index) => Math.max(1, Math.round((edge - edges[index]!) * PT_TO_TWIPS)));
  const rtl = table.rows.some((row) =>
    row.cells.some((cell) => cell.logicalGridColumn !== undefined)
  );
  return rtl ? physical.reverse() : physical;
}

/**
 * The least height a row drag commits. A row already shorter than the minimum, such as an
 * authored spacer row, keeps its height as the floor: dragging it up must not make it taller.
 */
function rowHeightFloor(startTwips: number): number {
  return Math.min(MIN_TABLE_ROW_HEIGHT_TWIPS, startTwips);
}

// ECMA-376 Part 1 w:gridCol (CT_TblGridCol, 17.4.16) widths can start below
// the editor minimum, especially under w:gridSpan (CT_DecimalNumber, 17.4.17).
// Keep the original edge until a legal width lies between it and the pointer.
// Preview and commit use the same signed displacement in grid twips.
function columnDeltaTwips(drag: DragState, movePt: number): number {
  const requested = Math.round(movePt * PT_TO_TWIPS * drag.gridScale);
  const { minDeltaTwips: min, maxDeltaTwips: max } = drag;
  if ((min > 0 && requested < min) || (max < 0 && requested > max)) return 0;
  return Math.min(max, Math.max(min, requested));
}

export function createSurfaceTableInteraction(
  host: SurfaceTableInteractionHost
): SurfaceTableInteraction {
  const layer = host.furnitureLayer;
  layer.className = 'docx-table-furniture';
  layer.setAttribute('contenteditable', 'false');
  layer.style.position = 'absolute';
  layer.style.left = '0';
  layer.style.top = '0';
  layer.style.pointerEvents = 'none';

  const timers = hostTimers(() => layer);
  let guideTimer: number | null = null;
  let hoverHandle: HTMLElement | null = null;
  let hoverHit: TableDividerHit | null = null;
  let index: TableInteractionIndex | null = null;
  let indexedLayoutRevision: number | null = null;
  let indexedStoreRevision: number | null = null;
  let paintedScale: number | null = null;
  let drag: DragState | null = null;
  let lastMoveClientX = 0;
  let lastMoveClientY = 0;
  let lastPointerSheet: LastPointerSheet | null = null;
  // Table chrome has no command caller to return a refusal to, so this explains it. The live
  // region sits beside the furniture layer, which `clearFurniture` empties.
  const chromeRefusal = createTableChromeRefusal(() => layer.parentElement, host.refusal);
  const applyChromePlan = (plan: TableCommandPlan): ExecResult => {
    const result = host.applyTableCommandPlan(plan);
    chromeRefusal.report(plan, result);
    return result;
  };

  function cancelGuide(): void {
    if (guideTimer !== null) {
      timers.clearTimeout(guideTimer);
      guideTimer = null;
    }
  }

  // The furniture holds resize handles and previews only. The row and column handles, with
  // their "+", live on the table select handle's sheet.
  function clearFurniture(): void {
    cancelGuide();
    hoverHandle = null;
    layer.replaceChildren();
  }

  /**
   * A story-local point to CSS pixels on the sheet.
   *
   * `origin` is the box the coordinates are relative to. It defaults to the page's content
   * box, which is right for the body and wrong for every other story: a header's fragments
   * are laid out from the header's own box, so drawing their chrome against the page origin
   * puts every handle down in the body.
   */
  function cssPoint(
    pageIndex: number,
    contentX: number,
    contentY: number,
    origin?: { readonly x: number; readonly y: number }
  ): { left: number; top: number } {
    const input = host.read();
    const page = input.layout.pages[pageIndex];
    if (!page) return { left: 0, top: 0 };
    const from = origin ?? page.contentBox;
    const scale = host.scale();
    const offsetX = host.pageOffsetX(pageIndex);
    return {
      left: (from.x + contentX + offsetX) * scale,
      top: (from.y + contentY) * scale,
    };
  }

  function paintPreview(edgePt: number, hit: TableDividerHit): void {
    const input = host.read();
    const found = findTableOnPage(input.layout, hit.tableId, hit.pageIndex);
    if (!found) return;
    const { table, origin } = found;
    const preview = layer.ownerDocument.createElement('div');
    preview.className = 'docx-table-resize-preview';
    preview.style.position = 'absolute';
    preview.style.pointerEvents = 'none';
    const vertical = hit.kind !== 'rowDivider';
    const pos = cssPoint(
      hit.pageIndex,
      vertical ? table.box.x + edgePt : table.box.x,
      vertical ? table.box.y : table.box.y + edgePt,
      origin
    );
    preview.style.left = `${pos.left}px`;
    preview.style.top = `${pos.top}px`;
    preview.style.width = vertical ? '2px' : `${table.box.width * host.scale()}px`;
    preview.style.height = vertical ? `${table.box.height * host.scale()}px` : '2px';
    layer.append(preview);
  }

  // Check a table once as the pointer crosses its rows. Layout replaces the fragment
  // when its geometry changes. A store edit can also change the grid without reflow.
  const resizeGrids = new WeakMap<
    TableOccurrenceRef['table'],
    {
      revision: number;
      grid: ReturnType<typeof readResizeGrid>;
    }
  >();

  function readResizeGrid(table: TableOccurrenceRef['table']) {
    const topo = readEditableTableTopology(
      partOfTableIn(host.session(), table.tableId).root,
      table.tableId
    );
    if (!topo.ok) return null;
    const topology = pointerResizeTopology(topo.topology);
    if (validateTableResizeGrid(topology, true)) return null;
    const { gridColumns } = topology;
    if (table.columnEdges.length !== gridColumns.length + 1) return null;
    const layoutWidthsTwips = hasFixedLayout(topology.table)
      ? null
      : layoutGridWidthsTwips(table, gridColumns.length);
    const widths: number[] = [];
    const indices = new Map<string, number>();
    let tableWidthTwips = 0;
    for (const [index, column] of gridColumns.entries()) {
      const stored = readTwipsMeasure(wmlAttributeValue(column, 'w'));
      if (stored === null || stored < 0) return null;
      const width = layoutWidthsTwips?.[index] ?? stored;
      widths.push(width);
      indices.set(column.id, index);
      tableWidthTwips += width;
    }
    // The store requires the complete autofit width snapshot to fit the table limit.
    if (layoutWidthsTwips && tableWidthTwips > MAX_TABLE_WIDTH_TWIPS) return null;
    const minimums = tableResizeMinimums(topology, widths);
    return { gridColumns, indices, widths, minimums, tableWidthTwips, layoutWidthsTwips };
  }

  function resizeGridFor(table: TableOccurrenceRef['table'], revision: number) {
    let entry = resizeGrids.get(table);
    if (entry?.revision !== revision) {
      entry = { revision, grid: readResizeGrid(table) };
      resizeGrids.set(table, entry);
    }
    return entry.grid;
  }

  // ECMA-376 Part 1 w:tblGrid (CT_TblGrid, 17.4.48) and w:gridCol (CT_TblGridCol,
  // 17.4.16). Use the same w:gridSpan (CT_DecimalNumber, 17.4.17) limits as commit,
  // including autofit (w:tblLayout, CT_TblLayoutType, 17.4.52).
  function resizeWidths(
    hit: Extract<TableInteractionHit, { kind: 'columnDivider' | 'rightEdge' }>,
    table: TableOccurrenceRef['table'],
    revision: number
  ) {
    const grid = resizeGridFor(table, revision);
    if (!grid) return null;
    const left = grid.indices.get(
      hit.kind === 'rightEdge' ? hit.gridColumnId : hit.leftGridColumnId
    );
    const right = hit.kind === 'rightEdge' ? null : grid.indices.get(hit.rightGridColumnId);
    if (left === undefined || right === undefined) return null;
    const leftTwips = grid.widths[left]!;
    const rightTwips = right === null ? 0 : grid.widths[right]!;
    const rtl = right !== null && right < left;
    // An inner drag trades width with the next column. The outer edge changes
    // w:tblW (CT_TblWidth, 17.4.63) by the same amount as the last column.
    const minDeltaTwips = Math.max(
      grid.minimums[left]![rtl ? 'start' : 'end'] - leftTwips,
      hit.kind === 'rightEdge'
        ? MIN_TABLE_COLUMN_WIDTH_TWIPS - grid.tableWidthTwips
        : rightTwips - MAX_TABLE_COLUMN_WIDTH_TWIPS
    );
    const maxDeltaTwips = Math.min(
      MAX_TABLE_COLUMN_WIDTH_TWIPS - leftTwips,
      right === null
        ? MAX_TABLE_WIDTH_TWIPS - grid.tableWidthTwips
        : rightTwips - grid.minimums[right]![rtl ? 'end' : 'start']
    );
    if (minDeltaTwips >= maxDeltaTwips) return null;
    return { ...grid, leftTwips, rightTwips, minDeltaTwips, maxDeltaTwips };
  }

  // The cursor and drag work on entry. Only the full guide waits. Reuse
  // the handle so a change in border width cannot restart the delay.
  function guideHandle(): HTMLElement {
    if (hoverHandle) return hoverHandle;
    const handle = layer.ownerDocument.createElement('div');
    hoverHandle = handle;
    handle.style.position = 'absolute';
    handle.style.pointerEvents = 'auto';
    handle.addEventListener('pointerdown', onDividerPointerDown);
    layer.append(handle);
    guideTimer = timers.setTimeout(() => {
      guideTimer = null;
      handle.dataset.active = 'true';
    }, HOVER_GUIDE_MS);
    return handle;
  }

  function dismissHover(): void {
    if (drag || !hoverHit) return;
    hoverHit = null;
    clearFurniture();
  }

  function paintHover(hit: TableDividerHit, input: SurfaceTableInteractionInput): void {
    if (drag || input.editingMode === 'view') return;
    const found = findTableOnPage(input.layout, hit.tableId, hit.pageIndex);
    if (!found || hit.isHeaderRepeat) return clearFurniture();
    const { table, origin } = found;
    if (hit.kind !== 'rowDivider' && !resizeWidths(hit, table, input.storeRevision))
      return clearFurniture();
    const handle = guideHandle();
    const radius = handleRadiusPx(hit, host.scale());
    if (hit.kind !== 'rowDivider') {
      handle.className =
        hit.kind === 'rightEdge'
          ? 'docx-table-edge-handle-right layout-table-edge-handle-right'
          : 'docx-table-divider-handle layout-table-resize-handle';
      handle.style.cursor = 'col-resize';
      const pos = cssPoint(hit.pageIndex, table.box.x + hit.edgeX, table.box.y, origin);
      handle.style.left = `${pos.left - radius}px`;
      handle.style.top = `${pos.top}px`;
      handle.style.width = `${2 * radius}px`;
      handle.style.height = `${table.box.height * host.scale()}px`;
    } else {
      handle.className = 'docx-table-row-divider-handle layout-table-row-resize-handle';
      handle.style.cursor = 'row-resize';
      const pos = cssPoint(hit.pageIndex, table.box.x, table.box.y + hit.edgeY, origin);
      handle.style.left = `${pos.left}px`;
      handle.style.top = `${pos.top - radius}px`;
      handle.style.width = `${table.box.width * host.scale()}px`;
      handle.style.height = `${2 * radius}px`;
    }
  }

  function onDividerPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const input = host.read();
    if (input.editingMode === 'view') return;
    if (!hoverHit) return;
    event.preventDefault();
    event.stopPropagation();
    const target = hoverHit;
    const ref = occurrenceRef(input.layout, target);
    if (!ref) return;
    const grid =
      target.kind === 'rowDivider' ? null : resizeWidths(target, ref.table, input.storeRevision);
    if (target.kind !== 'rowDivider' && !grid) return;
    let rowHeightTwips = 0;
    let resizeTarget:
      TableColumnDividerResizeTarget | TableRightEdgeResizeTarget | TableRowOccurrenceTarget;
    if (target.kind === 'columnDivider') {
      resizeTarget = tableColumnDividerResizeTargetFrom(
        target.sourceRevision,
        ref,
        target.leftGridColumnId,
        target.rightGridColumnId
      );
    } else if (target.kind === 'rightEdge') {
      resizeTarget = tableRightEdgeResizeTargetFrom(
        target.sourceRevision,
        ref,
        target.gridColumnId
      );
    } else {
      const topo = readEditableTableTopology(
        partOfTableIn(host.session(), target.tableId).root,
        target.tableId
      );
      if (!topo.ok) return;
      rowHeightTwips = Math.max(20, Math.round(rowHeightForResizePt(ref.row) * PT_TO_TWIPS));
      resizeTarget = tableRowOccurrenceTargetFrom(target.sourceRevision, ref);
    }

    const captureElement = event.currentTarget as HTMLElement;
    cancelGuide();
    delete captureElement.dataset.active;
    captureElement.setPointerCapture(event.pointerId);
    lastMoveClientX = event.clientX;
    lastMoveClientY = event.clientY;

    drag = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startEdgePt: target.kind === 'rowDivider' ? target.edgeY : target.edgeX,
      leftTwips: grid?.leftTwips ?? 0,
      rightTwips: grid?.rightTwips ?? 0,
      tableWidthTwips: grid?.tableWidthTwips ?? 0,
      gridScale:
        grid && target.kind === 'columnDivider' && !grid.layoutWidthsTwips
          ? gridScaleOf(ref.table.columnEdges, grid.widths.length, grid.tableWidthTwips)
          : 1,
      layoutWidthsTwips: grid?.layoutWidthsTwips ?? null,
      rowHeightTwips,
      target,
      ref,
      resizeTarget,
      captureElement,
      minDeltaTwips: grid?.minDeltaTwips ?? 0,
      maxDeltaTwips: grid?.maxDeltaTwips ?? 0,
      vertical: target.kind === 'rowDivider',
      cancelled: false,
    };
    for (const child of [...layer.children]) {
      if (child !== captureElement) child.remove();
    }
    paintPreview(target.kind === 'rowDivider' ? target.edgeY : target.edgeX, target);
  }

  function cancelDrag(): void {
    if (!drag) return;
    try {
      if (drag.captureElement.hasPointerCapture(drag.pointerId)) {
        drag.captureElement.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // ignore release failures in test hosts
    }
    drag.cancelled = true;
    drag = null;
    clearFurniture();
    hoverHit = null;
  }

  function commitDrag(): void {
    if (!drag || drag.cancelled) {
      drag = null;
      clearFurniture();
      return;
    }
    const activeDrag = drag;
    drag = null;
    hoverHit = null;
    try {
      if (activeDrag.captureElement.hasPointerCapture(activeDrag.pointerId)) {
        activeDrag.captureElement.releasePointerCapture(activeDrag.pointerId);
      }
    } catch {
      // ignore release failures in test hosts
    }

    const input = host.read();
    const mode = plannerMode(input);
    const movePt =
      (activeDrag.vertical
        ? lastMoveClientY - activeDrag.startClientY
        : lastMoveClientX - activeDrag.startClientX) / host.scale();
    const moveTwips = activeDrag.vertical
      ? Math.round(movePt * PT_TO_TWIPS)
      : columnDeltaTwips(activeDrag, movePt);
    if (moveTwips === 0) {
      clearFurniture();
      return;
    }

    let plan: TableCommandPlan;
    if (activeDrag.target.kind === 'rowDivider') {
      plan = planTableRowHeightResize(
        {
          part: partOfTableIn(host.session(), activeDrag.target.tableId),
          layout: input.layout,
          storeRevision: input.storeRevision,
          selection: input.selection,
          cellSelection: input.cellSelection,
          themeColors: input.themeColors,
          ...mode,
        },
        activeDrag.resizeTarget as TableRowOccurrenceTarget,
        Math.max(rowHeightFloor(activeDrag.rowHeightTwips), activeDrag.rowHeightTwips + moveTwips)
      );
    } else if (activeDrag.target.kind === 'rightEdge') {
      const columnWidthTwips = activeDrag.leftTwips + moveTwips;
      const tableWidthTwips = activeDrag.tableWidthTwips + moveTwips;
      plan = planTableCommand({
        command: {
          type: 'commitTableRightEdgeResize',
          target: activeDrag.resizeTarget as TableRightEdgeResizeTarget,
          columnWidthTwips,
          tableWidthTwips,
          ...layoutWidthsOf(activeDrag),
        },
        part: partOfTableIn(host.session(), activeDrag.target.tableId),
        layout: input.layout,
        storeRevision: input.storeRevision,
        selection: input.selection,
        cellSelection: input.cellSelection,
        themeColors: input.themeColors,
        ...mode,
      });
    } else if (activeDrag.target.kind === 'columnDivider') {
      plan = planTableCommand({
        command: {
          type: 'commitTableColumnDividerResize',
          target: activeDrag.resizeTarget as TableColumnDividerResizeTarget,
          leftWidthTwips: activeDrag.leftTwips + moveTwips,
          rightWidthTwips: activeDrag.rightTwips - moveTwips,
          ...layoutWidthsOf(activeDrag),
        },
        part: partOfTableIn(host.session(), activeDrag.target.tableId),
        layout: input.layout,
        storeRevision: input.storeRevision,
        selection: input.selection,
        cellSelection: input.cellSelection,
        themeColors: input.themeColors,
        ...mode,
      });
    } else {
      clearFurniture();
      return;
    }

    applyChromePlan(plan);
    clearFurniture();
  }

  function hitAtLastPointer(input: SurfaceTableInteractionInput): TableDividerHit | null {
    if (!lastPointerSheet) return null;
    index ??= tableInteractionIndex(input.layout);
    const pageOffsetX = host.pageOffsetX(lastPointerSheet.pageIndex);
    const hit = findTableInteractionAt(
      index,
      lastPointerSheet.x,
      lastPointerSheet.y,
      input.layout,
      pageOffsetX,
      lastPointerSheet.pageIndex,
      GRID_RADIUS_PX / host.scale(),
      {
        paintedRadiusPt: BORDER_RADIUS_PX / host.scale(),
        follow: hoverHandle ? hoverHit : null,
        dividersOnly: true,
        pixelPt: 1 / host.scale(),
        includeTable: (id) => sameStoryPart(host.session(), id, input.selection.head.paragraphId),
        resolveColumn: (table, column) =>
          resizeGridFor(table, input.storeRevision)?.gridColumns[column]?.id,
      }
    );
    return hit?.kind === 'columnDivider' || hit?.kind === 'rightEdge' || hit?.kind === 'rowDivider'
      ? hit
      : null;
  }

  function refreshHoverAfterRelayout(input: SurfaceTableInteractionInput): void {
    if (!hoverHit || drag || input.editingMode === 'view') return;
    const offered = hitAtLastPointer(input);
    if (!offered || !sameGuide(offered, hoverHit)) {
      dismissHover();
      return;
    }
    hoverHit = offered;
    paintHover(offered, input);
  }

  function onPointerMove(event: PointerEvent): void {
    const input = host.read();
    if (drag && event.pointerId === drag.pointerId) {
      lastMoveClientX = event.clientX;
      lastMoveClientY = event.clientY;
      let deltaPt =
        (drag.vertical ? event.clientY - drag.startClientY : event.clientX - drag.startClientX) /
        host.scale();
      // A preview stops at the same width or height limit as the committed edit.
      if (drag.target.kind === 'rowDivider') {
        deltaPt = Math.max(
          deltaPt,
          (rowHeightFloor(drag.rowHeightTwips) - drag.rowHeightTwips) / PT_TO_TWIPS
        );
      } else {
        deltaPt = columnDeltaTwips(drag, deltaPt) / (PT_TO_TWIPS * drag.gridScale);
      }
      for (const child of [...layer.children]) {
        if (child !== drag.captureElement) child.remove();
      }
      paintPreview(drag.startEdgePt + deltaPt, drag.target);
      return;
    }
    if (drag) return;
    if (input.editingMode === 'view' || event.buttons !== 0) {
      dismissHover();
      return;
    }
    // Include the sibling selection controls. At low zoom they can overlap
    // a divider. Ignore toolbars and menus outside this editor surface.
    const surface = host.pagesLayer.parentElement ?? host.pagesLayer;
    if (!event.composedPath().includes(surface)) {
      dismissHover();
      return;
    }
    const sheet = clientToSheet(host, event.clientX, event.clientY);
    const pageIndex = pageAtY(input.layout, sheet.y);
    lastPointerSheet = pageIndex >= 0 ? { x: sheet.x, y: sheet.y, pageIndex } : null;
    const offered = hitAtLastPointer(input);
    if (!offered) {
      dismissHover();
      return;
    }
    const previous = hoverHit;
    hoverHit = offered;
    if (previous && sameGuide(previous, offered)) {
      if (
        previous.sourceRevision === offered.sourceRevision &&
        handleRadiusPx(previous, host.scale()) === handleRadiusPx(offered, host.scale())
      )
        return;
    } else {
      clearFurniture();
    }
    paintHover(offered, input);
  }

  function onPointerUp(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (host.read().editingMode === 'view') {
      cancelDrag();
      return;
    }
    commitDrag();
  }

  function onPointerCancel(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.pointerId) return;
    cancelDrag();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    cancelDrag();
  }

  // A move over the pages bubbles on to the document. Search once, at the pages, so a host that
  // stops the event there keeps the handles. Only the document hears a move over the sibling
  // handles or outside the pages, including most of a captured drag.
  function onDocumentPointerMove(event: PointerEvent): void {
    if (!event.composedPath().includes(host.pagesLayer)) onPointerMove(event);
  }

  host.pagesLayer.addEventListener('pointermove', onPointerMove);
  const unlisten = [
    host.listeners.onDocument('pointermove', onDocumentPointerMove),
    host.listeners.onDocument('pointerup', onPointerUp),
    host.listeners.onDocument('pointerout', (event) => {
      if (!event.relatedTarget) dismissHover();
    }),
    host.listeners.onDocument('scroll', dismissHover, true),
    host.listeners.onWindow('blur', dismissHover),
    host.listeners.onDocument('pointercancel', onPointerCancel),
    // A drag can start before the pages have keyboard focus.
    host.listeners.onDocument('keydown', onKeyDown, true),
  ];

  return {
    applyChromePlan,
    handlePlan: (hit, command, author) =>
      tableHandlePlan(host.session(), host.read(), hit, command, author),
    explainRefusal: (reason) => chromeRefusal.explain(reason),
    update() {
      const input = host.read();
      const previousLayoutRevision = indexedLayoutRevision;
      const previousStoreRevision = indexedStoreRevision;
      const scale = host.scale();
      const rescaled = paintedScale !== null && paintedScale !== scale;
      paintedScale = scale;
      index = null;
      indexedLayoutRevision = input.layout.revision;
      indexedStoreRevision = input.storeRevision;
      if (input.editingMode === 'view') {
        cancelDrag();
        hoverHit = null;
        clearFurniture();
      } else if (rescaled) {
        // The pointer is over another point of the page now. A press must not resize a divider
        // that moved away from it.
        dismissHover();
      } else if (
        previousLayoutRevision !== null &&
        (previousLayoutRevision !== input.layout.revision ||
          previousStoreRevision !== input.storeRevision)
      ) {
        if (hoverHit !== null) {
          refreshHoverAfterRelayout(input);
        }
      }
      layer.style.width = host.pagesLayer.style.width;
      layer.style.height = host.pagesLayer.style.height;
    },
    cancelDrag,
    refreshLabels() {
      // The furniture has no labelled controls; the handles repaint their names on update.
    },
    destroy() {
      cancelDrag();
      clearFurniture();
      host.pagesLayer.removeEventListener('pointermove', onPointerMove);
      for (const remove of unlisten) remove();
      chromeRefusal.dispose();
      layer.remove();
    },
  };
}
