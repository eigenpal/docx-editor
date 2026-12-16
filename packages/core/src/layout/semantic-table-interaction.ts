// Semantic table interaction geometry and hit index over layout records.
//
// Furniture reads ONLY these records — never painted DOM — to place handles and map pointer
// targets to canonical ids. Each index is a pure WeakMap cache of one layout's captured
// geometry; `sourceRevision` is always `layout.revision` at build time.

import type {
  BlockFragmentRecord,
  LayoutBox,
  PageRecord,
  SemanticLayout,
  TableFragmentRecord,
  TableRowFragmentRecord,
} from './semantic-records.ts';
import { pageAtY } from './semantic-hit-test.ts';
import { isCarriedHeadRow } from './table-carried-head-row.ts';
import { dividerStrokeReach, hasDividerStroke } from './table-divider-strokes.ts';

/** Cumulative column boundary positions in table-local points. */
export function columnEdgesFromWidths(columnWidthsPt: readonly number[]): readonly number[] {
  const edges: number[] = [0];
  let x = 0;
  for (const width of columnWidthsPt) {
    x += width;
    edges.push(x);
  }
  return edges;
}

/** Assign authored row ordinals; header repeats reuse the original row's index. */
export function annotateRowIndex(
  record: TableRowFragmentRecord,
  ordinals: Map<string, number>
): TableRowFragmentRecord {
  let rowIndex = ordinals.get(record.id);
  if (rowIndex === undefined) {
    if (record.isHeaderRepeat) {
      rowIndex = 0;
    } else {
      rowIndex = ordinals.size;
      ordinals.set(record.id, rowIndex);
    }
  }
  return { ...record, rowIndex };
}

/** Attach nesting depth and resolved column edges to a table fragment. */
export function annotateTableFragmentGeometry(
  fragment: Omit<TableFragmentRecord, 'nestingDepth' | 'columnEdges'> & {
    readonly nestingDepth?: number;
    readonly columnEdges?: readonly number[];
  },
  columnWidthsPt: readonly number[],
  nestingDepth: number,
  rowOrdinals: Map<string, number>
): TableFragmentRecord {
  return {
    ...fragment,
    nestingDepth,
    columnEdges: fragment.columnEdges ?? columnEdgesFromWidths(columnWidthsPt),
    rows: fragment.rows.map((row) => annotateRowIndex(row, rowOrdinals)),
  };
}

export interface TableInteractionOccurrence {
  readonly pageIndex: number;
  readonly table: TableFragmentRecord;
  readonly row: TableRowFragmentRecord;
  readonly rowOrdinal: number;
  readonly nestingDepth: number;
  readonly editable: boolean;
  readonly pageContentBox: LayoutBox;
}

export type TableInteractionHit =
  | {
      readonly kind: 'rowDivider';
      readonly pageIndex: number;
      readonly sourceRevision: number;
      readonly tableId: string;
      readonly rowId: string;
      readonly isHeaderRepeat: boolean;
      readonly nestingDepth: number;
      readonly edgeY: number;
      readonly painted: boolean;
      readonly strokeReachPt?: number;
    }
  | {
      readonly kind: 'columnDivider';
      readonly pageIndex: number;
      readonly sourceRevision: number;
      readonly tableId: string;
      readonly rowId: string;
      readonly leftGridColumnId: string;
      readonly rightGridColumnId: string;
      readonly isHeaderRepeat: boolean;
      readonly nestingDepth: number;
      readonly edgeX: number;
      readonly painted: boolean;
      readonly strokeReachPt?: number;
      readonly sheetY: number;
    }
  | {
      readonly kind: 'rightEdge';
      readonly pageIndex: number;
      readonly sourceRevision: number;
      readonly tableId: string;
      readonly rowId: string;
      readonly gridColumnId: string;
      readonly isHeaderRepeat: boolean;
      readonly nestingDepth: number;
      readonly edgeX: number;
      readonly painted: boolean;
      readonly strokeReachPt?: number;
      readonly sheetY: number;
    }
  | {
      readonly kind: 'insertRow';
      readonly pageIndex: number;
      readonly sourceRevision: number;
      readonly tableId: string;
      readonly rowId: string;
      readonly isHeaderRepeat: boolean;
      readonly nestingDepth: number;
    }
  | {
      readonly kind: 'insertColumn';
      readonly pageIndex: number;
      readonly sourceRevision: number;
      readonly tableId: string;
      readonly rowId: string;
      readonly gridColumnId: string;
      readonly isHeaderRepeat: boolean;
      readonly nestingDepth: number;
    }
  | {
      readonly kind: 'tableBody';
      readonly pageIndex: number;
      readonly sourceRevision: number;
      readonly tableId: string;
      readonly nestingDepth: number;
      readonly editable: boolean;
    };

export type TableDividerHit = Extract<
  TableInteractionHit,
  { kind: 'columnDivider' | 'rightEdge' | 'rowDivider' }
>;

export interface TableInteractionIndex {
  /** Store revision stamped on the layout when geometry was captured. */
  readonly sourceRevision: number;
  readonly occurrences: readonly TableInteractionOccurrence[];
}

const indexCache = new WeakMap<SemanticLayout, TableInteractionIndex>();

interface MergedTableColumns {
  /** Grid column index to its `w:gridCol` id, read from the cells that start there. */
  readonly ids: ReadonlyMap<number, string>;
  /** In RTL a merged cell's physical start can name the wrong grid boundary. */
  readonly rtl: boolean;
}

const mergedTablesCache = new WeakMap<
  TableInteractionIndex,
  ReadonlyMap<string, MergedTableColumns>
>();

/** Tables with merged cells, with the grid column ids their dividers resize. */
function tablesWithMergedCells(
  index: TableInteractionIndex
): ReadonlyMap<string, MergedTableColumns> {
  const cached = mergedTablesCache.get(index);
  if (cached) return cached;
  const merged = new Map<string, { ids: Map<number, string>; rtl: boolean; merged: boolean }>();
  for (const occurrence of index.occurrences) {
    let entry = merged.get(occurrence.table.tableId);
    if (!entry) {
      entry = { ids: new Map(), rtl: false, merged: false };
      merged.set(occurrence.table.tableId, entry);
    }
    for (const cell of occurrence.row.cells) {
      if (cell.logicalGridColumn !== undefined) entry.rtl = true;
      if (cell.gridSpan > 1 || cell.vMergeContinue || (cell.rowSpan ?? 1) > 1) entry.merged = true;
      if (cell.gridColumnId !== undefined) entry.ids.set(cell.gridColumn, cell.gridColumnId);
    }
  }
  const result = new Map<string, MergedTableColumns>();
  for (const [tableId, entry] of merged) {
    if (entry.merged) result.set(tableId, { ids: entry.ids, rtl: entry.rtl });
  }
  mergedTablesCache.set(index, result);
  return result;
}

/** Whether a cell edge of this row falls on grid boundary `edgeIndex`. */
function rowHasBoundaryAt(row: TableRowFragmentRecord, edgeIndex: number): boolean {
  return (
    row.cells.some((cell) => cell.gridColumn === edgeIndex) ||
    row.cells.some((cell) => cell.gridColumn + cell.gridSpan === edgeIndex)
  );
}

const DEFAULT_DIVIDER_RADIUS_PT = 4;
const INSERT_ROW_BAND_PX = 6;
/** Matches `paintInsertControl` column furniture offset above the table top. */
const INSERT_COLUMN_BAND_PX = 14;

const HIT_SPECIFICITY: Record<TableInteractionHit['kind'], number> = {
  rowDivider: 4,
  columnDivider: 4,
  rightEdge: 4,
  // The row "+" is in the row controls beside the grip, so near the top-left corner the
  // column "+" wins.
  insertRow: 2,
  insertColumn: 3,
  tableBody: 0,
};

function visitTableBlocks(
  blocks: readonly BlockFragmentRecord[],
  pageIndex: number,
  pageContentBox: LayoutBox,
  nestingDepth: number,
  visit: (occ: TableInteractionOccurrence) => void
): void {
  for (const block of blocks) {
    if (block.kind !== 'table') continue;
    const depth = block.nestingDepth ?? nestingDepth;
    for (const row of block.rows) {
      visit({
        pageIndex,
        table: block,
        row,
        rowOrdinal: row.rowIndex,
        nestingDepth: depth,
        editable: !row.isHeaderRepeat,
        pageContentBox,
      });
      for (const cell of row.cells) {
        visitTableBlocks(cell.blocks, pageIndex, pageContentBox, depth + 1, visit);
      }
    }
  }
}

// A w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) can appear on several pages
// through w:tblHeader (CT_OnOff, §17.4.49). Reuse occurrences only with
// the same immutable page, including its body and furniture origins, at
// the same position. The layout still supplies the current revision.
const pageOccurrences = new WeakMap<
  PageRecord,
  { index: number; rows: readonly TableInteractionOccurrence[] }
>();

export function tableOccurrencesOnPage(
  layout: SemanticLayout,
  pageIndex: number
): readonly TableInteractionOccurrence[] {
  const page = layout.pages[pageIndex];
  if (!page) return [];
  const cached = pageOccurrences.get(page);
  if (cached?.index === pageIndex) return cached.rows;
  const occurrences: TableInteractionOccurrence[] = [];
  const take = (occ: TableInteractionOccurrence): void => {
    // A carried head row has zero height: no band to resize or insert beside.
    if (isCarriedHeadRow(occ.row)) return;
    occurrences.push(occ);
  };
  visitTableBlocks(page.fragments, pageIndex, page.contentBox, 0, take);
  // The HEADER and FOOTER stories. A table in one was never indexed, so hovering it
  // offered no row or column handles at all — the table was there and inert.
  //
  // Each story carries its OWN origin. A story's fragments are laid out relative to its own
  // box, not the page content box, so indexing them against the body's origin would place
  // every handle at the wrong point on the page rather than fixing anything.
  for (const story of [page.header, page.footer]) {
    if (!story) continue;
    visitTableBlocks(story.fragments, pageIndex, story.box, 0, take);
  }

  pageOccurrences.set(page, { index: pageIndex, rows: occurrences });
  return occurrences;
}

/** Build or retrieve the cached interaction index for one published layout. */
export function tableInteractionIndex(layout: SemanticLayout): TableInteractionIndex {
  const cached = indexCache.get(layout);
  if (cached) return cached;

  const occurrences: TableInteractionOccurrence[] = [];
  for (let pageIndex = 0; pageIndex < layout.pages.length; pageIndex += 1) {
    for (const row of tableOccurrencesOnPage(layout, pageIndex)) occurrences.push(row);
  }

  const index: TableInteractionIndex = Object.freeze({
    sourceRevision: layout.revision,
    occurrences: Object.freeze(occurrences),
  });
  indexCache.set(layout, index);
  return index;
}

/** True when the index was built from this layout revision. */
export function isInteractionIndexFresh(
  index: TableInteractionIndex,
  layout: SemanticLayout
): boolean {
  return index.sourceRevision === layout.revision;
}

/** Page-content coordinates to sheet-space points (contentBox is already sheet-relative). */
export function pageContentToSheet(
  pageIndex: number,
  x: number,
  y: number,
  layout: SemanticLayout
): { readonly x: number; readonly y: number } {
  const page = layout.pages[pageIndex];
  if (!page) return { x, y };
  return {
    x: page.contentBox.x + x,
    y: page.contentBox.y + y,
  };
}

/** Sheet-space points to page-content coordinates (semantic, without paint offset). */
export function sheetToPageContent(
  layout: SemanticLayout,
  sheetX: number,
  sheetY: number,
  pageOffsetX: (pageIndex: number) => number = () => 0,
  scale = 1
): { readonly pageIndex: number; readonly x: number; readonly y: number } | null {
  const scaledX = sheetX / scale;
  const scaledY = sheetY / scale;
  const pageIndex = pageAtY(layout, scaledY);
  if (pageIndex < 0) return null;
  const page = layout.pages[pageIndex]!;
  return {
    pageIndex,
    x: scaledX - page.contentBox.x - pageOffsetX(pageIndex),
    y: scaledY - page.contentBox.y,
  };
}

/** Stable identity for hover furniture refresh within one table. */
export function tableInteractionHitIdentity(hit: TableInteractionHit): string {
  const revision = hit.sourceRevision;
  switch (hit.kind) {
    case 'rowDivider':
      return `${revision}:${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}:${hit.edgeY}`;
    case 'columnDivider':
      return `${revision}:${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}:${hit.leftGridColumnId}:${hit.rightGridColumnId}:${hit.edgeX}`;
    case 'rightEdge':
      return `${revision}:${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}:${hit.gridColumnId}:${hit.edgeX}`;
    case 'insertRow':
      return `${revision}:${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}`;
    case 'insertColumn':
      return `${revision}:${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.gridColumnId}:${hit.isHeaderRepeat}`;
    case 'tableBody':
      return `${revision}:${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.nestingDepth}:${hit.editable}`;
  }
}

/** Canonical target identity ignoring captured revision (for relayout refresh). */
export function tableInteractionTargetIdentity(hit: TableInteractionHit): string {
  switch (hit.kind) {
    case 'rowDivider':
      return `${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}:${hit.edgeY}`;
    case 'columnDivider':
      return `${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}:${hit.leftGridColumnId}:${hit.rightGridColumnId}:${hit.edgeX}`;
    case 'rightEdge':
      return `${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}:${hit.gridColumnId}:${hit.edgeX}`;
    case 'insertRow':
      return `${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.isHeaderRepeat}`;
    case 'insertColumn':
      return `${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.rowId}:${hit.gridColumnId}:${hit.isHeaderRepeat}`;
    case 'tableBody':
      return `${hit.kind}:${hit.pageIndex}:${hit.tableId}:${hit.nestingDepth}:${hit.editable}`;
  }
}

/** Resolve a retained insertion target against a fresh interaction index. */
export function resolveTableInteractionInsertHit(
  index: TableInteractionIndex,
  prior: Extract<TableInteractionHit, { kind: 'insertRow' | 'insertColumn' }>
): Extract<TableInteractionHit, { kind: 'insertRow' | 'insertColumn' }> | null {
  if (prior.kind === 'insertRow') {
    for (const occ of index.occurrences) {
      if (occ.pageIndex !== prior.pageIndex) continue;
      if (occ.table.tableId !== prior.tableId) continue;
      if (occ.row.id !== prior.rowId) continue;
      if (occ.row.isHeaderRepeat !== prior.isHeaderRepeat) continue;
      if (!occ.editable) return null;
      return {
        kind: 'insertRow',
        pageIndex: occ.pageIndex,
        sourceRevision: index.sourceRevision,
        tableId: occ.table.tableId,
        rowId: occ.row.id,
        isHeaderRepeat: occ.row.isHeaderRepeat,
        nestingDepth: occ.nestingDepth,
      };
    }
    return null;
  }

  for (const occ of index.occurrences) {
    if (occ.pageIndex !== prior.pageIndex) continue;
    if (occ.table.tableId !== prior.tableId) continue;
    if (occ.row.id !== prior.rowId) continue;
    if (occ.row.isHeaderRepeat !== prior.isHeaderRepeat) continue;
    if (!occ.editable) continue;
    for (let col = 0; col < occ.table.columnEdges.length - 1; col += 1) {
      const gridColumnId = gridColumnIdAt(occ.row, col);
      if (gridColumnId !== prior.gridColumnId) continue;
      return {
        kind: 'insertColumn',
        pageIndex: occ.pageIndex,
        sourceRevision: index.sourceRevision,
        tableId: occ.table.tableId,
        rowId: occ.row.id,
        gridColumnId,
        isHeaderRepeat: occ.row.isHeaderRepeat,
        nestingDepth: occ.nestingDepth,
      };
    }
  }
  return null;
}

function gridColumnIdAt(row: TableRowFragmentRecord, columnIndex: number): string | null {
  for (const cell of row.cells) {
    if (cell.gridColumn === columnIndex) return cell.gridColumnId ?? null;
  }
  return null;
}

function tableLocalPoint(
  layout: SemanticLayout,
  occ: TableInteractionOccurrence,
  sheetX: number,
  sheetY: number,
  pageOffsetX: number,
  dividerRadiusPt: number
): { readonly x: number; readonly y: number } | null {
  const page = layout.pages[occ.pageIndex];
  if (!page) return null;
  // The OCCURRENCE's origin, not the page's content box. A table in a header is laid out
  // relative to the header's box, and the occurrence carries that box for exactly this
  // conversion. Using the page's origin for every occurrence had two failures at once: the
  // real header table was never hit, and a point in the BODY at the same story-local offset
  // matched it — so a column handle for the header appeared over body text and dragging it
  // resized the header.
  const origin = occ.pageContentBox;
  const contentX = sheetX - origin.x - pageOffsetX;
  const contentY = sheetY - origin.y;
  const table = occ.table;
  const localX = contentX - table.box.x;
  const localY = contentY - table.box.y;
  if (
    localX < -dividerRadiusPt ||
    localY < -INSERT_COLUMN_BAND_PX ||
    localY > table.box.height + Math.max(INSERT_ROW_BAND_PX, dividerRadiusPt)
  ) {
    return null;
  }
  // The w:end border (CT_Border, ECMA-376 Part 1 §§17.4.12 and 17.4.13)
  // can extend outside the table. Include only the painted part there.
  if (
    localX > table.box.width + dividerRadiusPt &&
    !dividerStrokeReach(table, table.columnEdges.length - 1, table.box.width, localY, localX, 0)
  )
    return null;
  return { x: localX, y: localY };
}

// A w:gridCol (CT_TblGridCol, ECMA-376 Part 1 §17.4.16) inside every
// w:gridSpan (CT_DecimalNumber, §17.4.17) has no cell starting there. The
// editing surface can still resolve its id from w:tblGrid (CT_TblGrid, §17.4.48).
interface TableHitOptions {
  /** A thin CSS border still occupies one pixel on screen. */
  readonly pixelPt?: number;
  /** Allow more room on either side of a printed rule, without claiming adjacent text at invisible edges. */
  readonly paintedRadiusPt?: number;
  /** Keep the current divider at a crossing while the pointer follows its line. */
  readonly follow?: TableDividerHit | null;
  /** Skip table bodies and insertion controls when looking for a resize handle. */
  readonly dividersOnly?: boolean;
  readonly resolveColumn?: (table: TableFragmentRecord, index: number) => string | undefined;
  /** A control outside the active story must not outrank a divider inside it. */
  readonly includeTable?: (tableId: string) => boolean;
}

// A w:vMerge continuation (CT_VMerge, ECMA-376 Part 1 §17.4.84) shares
// the cell above. The row boundary through the middle of that cell is hidden.
function rowEndsAt(
  table: TableFragmentRecord,
  row: TableRowFragmentRecord,
  x: number,
  pixelPt: number
): boolean {
  const below = table.rows[table.rows.indexOf(row) + 1];
  // The vertical border continues through a junction with a merged cell.
  // Allow for the border and the pointer rounding to the same CSS pixel.
  return !below?.cells.some(
    (cell) =>
      cell.vMergeContinue &&
      x >= table.columnEdges[cell.gridColumn]! - pixelPt &&
      x <= table.columnEdges[cell.gridColumn + cell.gridSpan]! + pixelPt
  );
}

function dividerHit(
  index: TableInteractionIndex,
  occ: TableInteractionOccurrence,
  localX: number,
  localY: number,
  dividerRadiusPt: number,
  options?: TableHitOptions,
  follow?: TableDividerHit
): TableDividerHit | null {
  if (occ.row.isHeaderRepeat) return null;
  const { table, row } = occ;
  const rowTop = row.box.y - table.box.y;
  const rowBottom = rowTop + row.box.height;
  if (localY < rowTop) return null;
  const pixelPt = options?.pixelPt ?? 0;
  const paintedRadius = options?.paintedRadiusPt ?? dividerRadiusPt;
  const rowStroke = dividerStrokeReach(table, row, rowBottom, localX, localY, pixelPt);
  if (!rowStroke && localY > rowBottom + paintedRadius) return null;

  // Only actual cell edges can compete with the bottom of the row. A grid line
  // hidden inside a span must neither show a handle nor block a horizontal one.
  const rowDistance = Math.abs(localY - rowBottom);
  // Do not widen a handle over the fixed left or top edge. A stroke
  // directly under the pointer still wins at the corner itself.
  const rowPainted =
    rowStroke > 0 ||
    (localX > pixelPt && rowDistance <= paintedRadius && hasDividerStroke(table, row, localX));
  const merged = tablesWithMergedCells(index).get(table.tableId);
  // A split w:tr (CT_Row, §17.4.78) can span pages even with w:cantSplit
  // (CT_OnOff, §17.4.6). Writing one fragment's height as the entire row's
  // exact w:trHeight (CT_Height, §17.4.80) would clip the other fragments.
  const onRow =
    !row.isContinuation &&
    !row.hasContinuation &&
    localX >= 0 &&
    localX <= table.box.width &&
    (rowDistance <= dividerRadiusPt || rowPainted) &&
    (!merged || rowEndsAt(table, row, localX, pixelPt));
  let nearest = onRow ? rowDistance : Infinity;
  let strokeReachPt = onRow ? rowStroke : 0;
  let painted = false;
  let boundary = -1;
  const keepRow = onRow && follow?.kind === 'rowDivider' && follow.rowId === row.id;
  if (!keepRow && localY <= rowBottom && !merged?.rtl) {
    for (let i = 1; i < table.columnEdges.length; i++) {
      const edgeX = table.columnEdges[i]!;
      const distance = Math.abs(localX - edgeX);
      const stroke = dividerStrokeReach(table, i, edgeX, localY, localX, pixelPt);
      // Prefer a painted rule over a nearby invisible grid edge. At the
      // intersection of two painted rules, the nearer divider wins.
      const keepColumn = onRow && follow && 'edgeX' in follow && follow.edgeX === edgeX;
      if (!keepColumn) {
        if (!stroke && (distance > paintedRadius || strokeReachPt)) continue;
        if (Boolean(stroke) === Boolean(strokeReachPt) && distance > nearest) continue;
      }
      if (!rowHasBoundaryAt(row, i)) continue;
      const columnPainted = stroke > 0 || (localY > pixelPt && hasDividerStroke(table, i, localY));
      if (!columnPainted && distance > dividerRadiusPt) continue;
      painted = columnPainted;
      strokeReachPt = stroke;
      nearest = distance;
      boundary = i;
      if (keepColumn) break;
    }
  }
  const common = {
    pageIndex: occ.pageIndex,
    sourceRevision: index.sourceRevision,
    tableId: table.tableId,
    rowId: row.id,
    isHeaderRepeat: row.isHeaderRepeat,
    nestingDepth: occ.nestingDepth,
  };
  if (boundary >= 0) {
    const idAt = (i: number) =>
      (merged ? merged.ids.get(i) : gridColumnIdAt(row, i)) ?? options?.resolveColumn?.(table, i);
    const edgeX = table.columnEdges[boundary]!;
    const sheetY = occ.pageContentBox.y + table.box.y + localY;
    const column = {
      ...common,
      painted,
      edgeX,
      sheetY,
      ...(strokeReachPt ? { strokeReachPt } : {}),
    };
    const left = idAt(boundary - 1);
    if (boundary === table.columnEdges.length - 1) {
      // The store resizes the last stored column. In RTL that is the left edge.
      if (left && !row.cells.some((cell) => cell.logicalGridColumn !== undefined))
        return { ...column, kind: 'rightEdge', gridColumnId: left };
    } else {
      const right = idAt(boundary);
      if (left && right) {
        return {
          ...column,
          kind: 'columnDivider',
          leftGridColumnId: left,
          rightGridColumnId: right,
        };
      }
    }
  }
  if (!onRow) return null;
  return {
    ...common,
    kind: 'rowDivider',
    edgeY: rowBottom,
    painted: rowPainted,
    ...(rowStroke ? { strokeReachPt: rowStroke } : {}),
  };
}

/**
 * Deepest-first table interaction hit at a sheet-space point.
 *
 * Returns the innermost nested table when several overlap.
 */
export function findTableInteractionAt(
  index: TableInteractionIndex,
  sheetX: number,
  sheetY: number,
  layout: SemanticLayout,
  pageOffsetX = 0,
  pageIndexHint?: number,
  dividerRadiusPt = DEFAULT_DIVIDER_RADIUS_PT,
  options?: TableHitOptions
): TableInteractionHit | null {
  const pageIndex = pageIndexHint ?? pageAtY(layout, sheetY);
  const offsetX = pageIndex >= 0 ? pageOffsetX : 0;

  let best: TableInteractionHit | null = null;
  let bestDepth = -1;
  let bestSpecificity = -1;
  let bestDistance = Infinity;

  const consider = (
    hit: TableInteractionHit | null,
    distance = Infinity,
    following = false
  ): void => {
    if (!hit) return;
    const specificity =
      HIT_SPECIFICITY[hit.kind] + (following ? 2 : 'strokeReachPt' in hit ? 1 : 0);
    if (
      hit.nestingDepth < bestDepth ||
      (hit.nestingDepth === bestDepth &&
        (specificity < bestSpecificity ||
          (specificity === bestSpecificity && distance >= bestDistance)))
    ) {
      return;
    }
    bestDepth = hit.nestingDepth;
    bestSpecificity = specificity;
    bestDistance = distance;
    best = hit;
  };

  let previous: TableInteractionOccurrence | undefined;
  let local: ReturnType<typeof tableLocalPoint> = null;
  let follow: TableDividerHit | undefined;
  for (const occ of index.occurrences) {
    if (pageIndex >= 0 && occ.pageIndex !== pageIndex) continue;
    if (occ.table !== previous?.table || occ.pageContentBox !== previous.pageContentBox) {
      previous = occ;
      local = tableLocalPoint(
        layout,
        occ,
        sheetX,
        sheetY,
        offsetX,
        options?.paintedRadiusPt ?? dividerRadiusPt
      );
      if (local && options?.includeTable && !options.includeTable(occ.table.tableId)) local = null;
      follow = undefined;
      const prior = options?.follow;
      if (local && prior?.tableId === occ.table.tableId && prior.pageIndex === occ.pageIndex) {
        // At crossings, favor the line the pointer follows within one pixel.
        // Recheck each row so a w:gridSpan (CT_DecimalNumber, §17.4.17)
        // that hides the divider still ends the guide.
        const offset = prior.kind === 'rowDivider' ? local.y - prior.edgeY : local.x - prior.edgeX;
        if (Math.abs(offset) <= (options?.pixelPt ?? 0)) follow = prior;
      }
    }
    if (!local) continue;
    const divider = dividerHit(index, occ, local.x, local.y, dividerRadiusPt, options, follow);
    let distance = Infinity;
    if (divider?.kind === 'rowDivider') {
      distance = Math.abs(local.y - divider.edgeY);
      if (divider.strokeReachPt) {
        // A column starting below a horizontal rule must not interrupt that
        // rule. In a row shorter than a handle the top and bottom targets
        // overlap. Use the actual distance there to keep the column reachable.
        const below = occ.table.rows[occ.table.rows.indexOf(occ.row) + 1];
        if (!below || below.box.height >= 2 * dividerRadiusPt) distance = 0;
      }
    } else if (divider && 'edgeX' in divider) {
      distance = Math.abs(local.x - divider.edgeX);
    }
    // A w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) inside a w:tc (CT_Tc,
    // §17.4.65) can touch the outer divider. Only an inner divider takes
    // precedence during resize. Table selection still uses the innermost table.
    if (divider || options?.dividersOnly) {
      const following =
        divider &&
        follow &&
        (divider.kind === 'rowDivider'
          ? follow.kind === 'rowDivider' && divider.rowId === follow.rowId
          : follow.kind !== 'rowDivider' && divider.edgeX === follow.edgeX);
      consider(divider, distance, !!following);
      continue;
    }
    consider({
      kind: 'tableBody',
      pageIndex: occ.pageIndex,
      sourceRevision: index.sourceRevision,
      tableId: occ.table.tableId,
      nestingDepth: occ.nestingDepth,
      editable: occ.editable,
    });

    if (!occ.editable) continue;

    const rowTop = occ.row.box.y - occ.table.box.y;
    if (
      local.x <= INSERT_ROW_BAND_PX &&
      Math.abs(local.y - (rowTop + occ.row.box.height / 2)) <=
        occ.row.box.height / 2 + INSERT_ROW_BAND_PX
    ) {
      consider({
        kind: 'insertRow',
        pageIndex: occ.pageIndex,
        sourceRevision: index.sourceRevision,
        tableId: occ.table.tableId,
        rowId: occ.row.id,
        isHeaderRepeat: occ.row.isHeaderRepeat,
        nestingDepth: occ.nestingDepth,
      });
    }

    for (let col = 0; col < occ.table.columnEdges.length - 1; col += 1) {
      const left = occ.table.columnEdges[col]!;
      const right = occ.table.columnEdges[col + 1]!;
      const midX = (left + right) / 2;
      if (Math.abs(local.x - midX) > (right - left) / 2 + 2) continue;
      if (local.y > INSERT_COLUMN_BAND_PX) continue;
      const gridColumnId = gridColumnIdAt(occ.row, col);
      if (!gridColumnId) continue;
      consider({
        kind: 'insertColumn',
        pageIndex: occ.pageIndex,
        sourceRevision: index.sourceRevision,
        tableId: occ.table.tableId,
        rowId: occ.row.id,
        gridColumnId,
        isHeaderRepeat: occ.row.isHeaderRepeat,
        nestingDepth: occ.nestingDepth,
      });
      break;
    }
  }

  return best;
}
