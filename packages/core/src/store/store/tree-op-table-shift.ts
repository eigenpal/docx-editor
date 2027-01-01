// Delete selected table cells and shift the cells around them: left, or up.
//
// Shift left removes the selected cells (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65) from their
// rows (`w:tr`, CT_Row, §17.4.78). The cells to their right move left, and the row ends early:
// `w:gridAfter` (§17.4.14) grows by the grid columns removed, and `w:wAfter` (§17.4.85) by
// their widths, so the table grid (`w:tblGrid`, §17.4.48) stays. A row that loses every cell
// is deleted. A vertical merge (`w:vMerge`, §17.4.84) that no longer lines up is undone.
//
// Shift up keeps every cell where it is and moves cell content up the selected columns, by as
// many rows as the selection holds. The bottom cells of those columns become empty. Cells keep
// their properties. Shift up needs the same cell layout in every row from the selection down:
// a merged cell, a cell that crosses the selection's edge, or a skipped grid column refuses it.
//
// Content that moves keeps its node ids, so a peer's typing in it follows it. A cell whose
// content moves away gives way to a fresh cell, as in a merge: kept, it would read to a replica
// as removing the content after it moved.

import { containingCell } from '../package/bookmark-columns.ts';
import {
  affectsCellRanges,
  crossesCellGaps,
  affectsPermissionColumns,
  cutsTableRange,
} from './table-range-markers.ts';
import { affectsColumnBookmark } from '../package/bookmark-list.ts';
import { createNodeIdAllocator, replaceNode, type EditOptions } from '../package/ooxml-edit.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
  OoxmlTableCellNode,
  OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import { usedParaIds } from '../package/para-id.ts';
import {
  wmlFreshNamespaceContextAt,
  type WmlFreshNamespaceContext,
} from '../package/wml-namespace.ts';
import { readTwipsMeasure } from '../units.ts';
import type { TableTopologyLimits } from './table-constraints.ts';
import { paragraphIdsWithin } from './tree-op-blocks.ts';
import { fromEdit, TEXT_DEPS } from './tree-op-nodes.ts';
import type { PlacedCell } from './tree-op-table-cell-properties.ts';
import {
  cellBlocks,
  cellHasRevision,
  cellPropertiesFor,
  declaredDxaWidth,
  leafWith,
  readMergeableTable,
  type MergeableTable,
} from './tree-op-table-cell-shape.ts';
import { patchTrPrChild } from './tree-op-table-properties.ts';
import { isWmlElement, wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import {
  copySafePropertyContainer,
  emptyParagraph,
  freshTableCell,
  freshWmlElement,
  SAFE_TCPR_LEAVES,
  tableWithDeclaredWmlBinding,
} from './tree-op-tables.ts';
import type { TreeDocOp, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

type ShiftOp = Extract<TreeDocOp, { op: 'shiftTableCells' }>;
type Planned<T> =
  | { readonly ok: true; readonly plan: T }
  | { readonly ok: false; readonly reason: TreeOpRejection };

interface ShiftPlan {
  readonly table: MergeableTable;
  readonly selected: readonly PlacedCell[];
}

function readCellIds(op: ShiftOp): readonly string[] | null {
  const ids: unknown = op.cellIds;
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) return null;
    seen.add(id);
  }
  return ids as readonly string[];
}

function planShift(part: OoxmlPart, op: ShiftOp, limits?: TableTopologyLimits): Planned<ShiftPlan> {
  if (op.direction !== 'left' && op.direction !== 'up') return { ok: false, reason: 'invalidArgs' };
  const ids = readCellIds(op);
  if (!ids) return { ok: false, reason: 'invalidArgs' };
  const read = readMergeableTable(part, op.tableId, limits);
  if (!read.ok) return read;
  const { table } = read;
  if (ids.length > table.index.placed.length) return { ok: false, reason: 'invalidArgs' };
  const selected: PlacedCell[] = [];
  for (const id of ids) {
    const entry = table.index.byId.get(id);
    if (!entry) return { ok: false, reason: 'invalidArgs' };
    // A selected cell inside a vertical merge would split the merge it belongs to.
    if (entry.vMergeKind !== 'none') return { ok: false, reason: 'cells-cannot-shift' };
    selected.push(entry);
  }
  const affected = op.direction === 'left' ? rowsOf(table, selected) : upRegion(table, selected);
  if (!affected) return { ok: false, reason: 'cells-cannot-shift' };
  if (affected.some((entry) => cellHasRevision(table, entry)))
    return { ok: false, reason: 'cell-has-revision' };
  // A shift can remove an edge marker or move another cell into the
  // saved columns. A shift in unrelated rows leaves both untouched.
  const moving = op.direction === 'left' ? selected : affected;
  let firstRow = Infinity;
  let lastRow = -1;
  let firstColumn = Infinity;
  let lastColumn = -1;
  for (const cell of moving) {
    firstRow = Math.min(firstRow, cell.rowIndex);
    lastRow = Math.max(lastRow, cell.rowIndex);
    firstColumn = Math.min(firstColumn, cell.startCol);
    lastColumn = Math.max(lastColumn, cell.endCol);
  }
  let movingIds: Set<string> | undefined;
  if (
    // Shifting up also moves every lower cell in those columns. A
    // permission in another column may start or end in a moved cell.
    affectsCellRanges(
      part,
      op.tableId,
      moving.map(({ cell }) => cell)
    ) ||
    (op.direction === 'left'
      ? removesRowMarker(part, table, selected)
      : crossesCellGaps(part, table.topology, moving)) ||
    affectsPermissionColumns(
      part,
      table.topology,
      firstColumn,
      op.direction === 'left' ? Infinity : lastColumn,
      { firstRow, lastRow }
    ) ||
    affectsColumnBookmark(part, op.tableId, (range, pair) => {
      if (range.firstRow > lastRow || range.lastRow < firstRow) return false;
      if (firstColumn <= range.last && (op.direction === 'left' || lastColumn >= range.first))
        return true;
      movingIds ??= new Set(moving.map((cell) => cell.cell.id));
      for (const id of [pair.startNodeId, pair.endNodeId]) {
        const cell = containingCell(part, id, range.table);
        if (cell && movingIds.has(cell.cell.id)) return true;
      }
      return false;
    })
  )
    return { ok: false, reason: 'unsupported' };
  return { ok: true, plan: { table, selected } };
}

// The final cell takes its row and any markers between cells with it.
function removesRowMarker(part: OoxmlPart, table: MergeableTable, selected: readonly PlacedCell[]) {
  const counts = new Map<number, number>();
  for (const { rowIndex } of selected) {
    const count = (counts.get(rowIndex) ?? 0) + 1;
    const { cells, row } = table.topology.rows[rowIndex]!;
    if (count === cells.length && cutsTableRange(part, [row])) return true;
    counts.set(rowIndex, count);
  }
  return false;
}

/** Every cell of the rows that hold a selected cell: what a left shift rewrites. */
function rowsOf(table: MergeableTable, selected: readonly PlacedCell[]): PlacedCell[] {
  const rows = new Set(selected.map((entry) => entry.rowIndex));
  return [...rows].flatMap((row) => [...(table.index.byRow.get(row) ?? [])]);
}

interface UpRegion {
  readonly rowFrom: number;
  readonly rowTo: number;
  readonly colFrom: number;
  readonly colTo: number;
  /** For each row from `rowFrom` to the last row, its cells inside the columns, left to right. */
  readonly rows: readonly (readonly PlacedCell[])[];
}

function upRegionOf(table: MergeableTable, selected: readonly PlacedCell[]): UpRegion | null {
  const rowFrom = Math.min(...selected.map((entry) => entry.rowIndex));
  const rowTo = Math.max(...selected.map((entry) => entry.rowIndex));
  const colFrom = Math.min(...selected.map((entry) => entry.startCol));
  const colTo = Math.max(...selected.map((entry) => entry.endCol));
  const chosen = new Set(selected.map((entry) => entry.cell.id));
  const lastRow = table.topology.rows.length - 1;
  const rows: PlacedCell[][] = [];
  let slots: string | null = null;
  for (let row = rowFrom; row <= lastRow; row += 1) {
    const inside: PlacedCell[] = [];
    let covered = 0;
    for (const entry of table.index.byRow.get(row) ?? []) {
      if (entry.endCol < colFrom || entry.startCol > colTo) continue;
      if (entry.startCol < colFrom || entry.endCol > colTo || entry.vMergeKind !== 'none')
        return null;
      // The selection is a rectangle: in its rows, every cell inside the columns is selected.
      if (row <= rowTo && !chosen.has(entry.cell.id)) return null;
      inside.push(entry);
      covered += entry.span;
    }
    if (covered !== colTo - colFrom + 1) return null;
    const shape = inside.map((entry) => `${entry.startCol}:${entry.span}`).join(',');
    if (slots !== null && shape !== slots) return null;
    slots = shape;
    rows.push(inside);
  }
  if (rows.slice(0, rowTo - rowFrom + 1).flat().length !== selected.length) return null;
  return { rowFrom, rowTo, colFrom, colTo, rows };
}

function upRegion(table: MergeableTable, selected: readonly PlacedCell[]): PlacedCell[] | null {
  return upRegionOf(table, selected)?.rows.flat() ?? null;
}

export function validateShiftTableCells(
  part: OoxmlPart,
  op: ShiftOp,
  limits?: TableTopologyLimits
): TreeOpRejection | null {
  const planned = planShift(part, op, limits);
  return planned.ok ? null : planned.reason;
}

interface Built {
  readonly table: OoxmlElement;
  readonly dirty: string[];
  readonly created: string[];
  readonly deleted: string[];
  readonly caret: string | null;
}

export function applyShiftTableCells(
  part: OoxmlPart,
  op: ShiftOp,
  options?: EditOptions,
  limits?: TableTopologyLimits
): TreeOpResult {
  const planned = planShift(part, op, limits);
  if (!planned.ok) return { ok: false, reason: planned.reason };
  const { table, selected } = planned.plan;
  const wml = wmlFreshNamespaceContextAt(part, table.topology.table);
  const nextId = createNodeIdAllocator(part);
  const built =
    op.direction === 'left'
      ? shiftLeft(table, selected, nextId, wml)
      : shiftUp(part, table, upRegionOf(table, selected)!, nextId, wml);
  return fromEdit(replaceNode(part, table.topology.table.id, built.table, options), {
    dirty: [table.topology.table.id, ...built.dirty],
    created: built.created,
    deleted: built.deleted,
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
    ...(built.caret ? { caret: { paragraphId: built.caret } } : {}),
  });
}

function firstParagraphId(cell: OoxmlTableCellNode | undefined): string | null {
  return cell?.children.find((child) => child.kind === 'paragraph')?.id ?? null;
}

function shiftLeft(
  table: MergeableTable,
  selected: readonly PlacedCell[],
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): Built {
  const { topology } = table;
  const byRow = new Map<number, PlacedCell[]>();
  for (const entry of selected)
    byRow.set(entry.rowIndex, [...(byRow.get(entry.rowIndex) ?? []), entry]);
  const removed = new Set(selected.map((entry) => entry.cell.id));
  const deleted: string[] = [];
  const dirty: string[] = [];
  let caret: string | null = null;
  const rowsAfter = new Map<string, OoxmlTableRowNode | null>();
  for (const [rowIndex, cells] of byRow) {
    const row = topology.rows[rowIndex]!.row as OoxmlTableRowNode;
    for (const entry of cells) deleted.push(entry.cell.id, ...paragraphIdsWithin(entry.cell));
    const left = row.children.filter(
      (child) => child.kind !== 'tableCell' || !removed.has(child.id)
    );
    if (!left.some((child) => child.kind === 'tableCell')) {
      rowsAfter.set(row.id, null);
      deleted.push(row.id);
      continue;
    }
    const span = cells.reduce((sum, entry) => sum + entry.span, 0);
    const widths = cells.map((entry) => declaredDxaWidth(entry.cell));
    const width = widths.every((value) => value !== null)
      ? widths.reduce<number>((sum, value) => sum + value!, 0)
      : null;
    rowsAfter.set(row.id, rowEndingEarly(row, left, span, width, nextId, wml));
    dirty.push(row.id);
    if (caret === null) {
      // The caret goes to the cell that moved into the first removed cell's place, or to the
      // row's last cell when nothing was to its right.
      const first = cells.reduce((a, b) => (a.startCol <= b.startCol ? a : b));
      const next = (table.index.byRow.get(rowIndex) ?? []).find(
        (entry) => entry.startCol > first.startCol && !removed.has(entry.cell.id)
      );
      const kept = left.filter((child) => child.kind === 'tableCell') as OoxmlTableCellNode[];
      caret = firstParagraphId(next?.cell ?? kept.at(-1));
    }
  }
  const children: OoxmlNode[] = [];
  for (const child of topology.table.children) {
    if (child.kind !== 'tableRow' || !rowsAfter.has(child.id)) children.push(child);
    else if (rowsAfter.get(child.id)) children.push(rowsAfter.get(child.id)!);
  }
  const unmerged = withAlignedVMerges(children, nextId, wml);
  dirty.push(...unmerged.dirty);
  return {
    table: Object.freeze({ ...topology.table, children: unmerged.children }) as OoxmlElement,
    dirty,
    created: [],
    deleted,
    caret,
  };
}

/** A row that ends `span` grid columns earlier: `w:gridAfter` and `w:wAfter` grow. */
function rowEndingEarly(
  row: OoxmlTableRowNode,
  children: readonly OoxmlNode[],
  span: number,
  width: number | null,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlTableRowNode {
  const existing = children.find((child) => isWmlElement(child, 'trPr')) as
    OoxmlElement | undefined;
  let trPr = existing ?? freshWmlElement('trPr', nextId, wml, []);
  const after = wmlChildNamed(trPr, 'gridAfter');
  const count = Number.parseInt(after ? (wmlAttributeValue(after, 'val') ?? '0') : '0', 10);
  const gridAfter = leafWith(
    after,
    'gridAfter',
    [['val', String((count > 0 ? count : 0) + span)]],
    nextId,
    wml
  );
  trPr = patchedTrPr(trPr, gridAfter);
  const wAfter = wmlChildNamed(trPr, 'wAfter');
  const wAfterType = wAfter ? wmlAttributeValue(wAfter, 'type') : 'dxa';
  if (width !== null && (wAfterType === undefined || wAfterType === 'dxa')) {
    const before = wAfter ? (readTwipsMeasure(wmlAttributeValue(wAfter, 'w')) ?? 0) : 0;
    trPr = patchedTrPr(
      trPr,
      leafWith(
        wAfter,
        'wAfter',
        [
          ['w', String(before + width)],
          ['type', 'dxa'],
        ],
        nextId,
        wml
      )
    );
  }
  let next: OoxmlNode[];
  if (existing) {
    next = children.map((child) => (child === existing ? trPr : child));
  } else {
    // CT_Row: `w:tblPrEx`, then `w:trPr`, then the cells.
    const at = children.findIndex((child) => !isWmlElement(child, 'tblPrEx'));
    next = [...children];
    next.splice(at < 0 ? next.length : at, 0, trPr);
  }
  return Object.freeze({ ...row, children: next }) as OoxmlTableRowNode;
}

function patchedTrPr(trPr: OoxmlElement, leaf: OoxmlElement): OoxmlElement {
  const result = patchTrPrChild(trPr, leaf);
  return result.ok ? result.container : trPr;
}

interface Slot {
  readonly cell: OoxmlTableCellNode;
  readonly start: number;
  readonly span: number;
  readonly vMerge: 'none' | 'restart' | 'continue';
}

function slotsOf(row: OoxmlElement): Slot[] {
  const slots: Slot[] = [];
  const trPr = row.children.find((child) => isWmlElement(child, 'trPr')) as
    OoxmlElement | undefined;
  const before = trPr && wmlChildNamed(trPr, 'gridBefore');
  let at = Math.max(
    0,
    Number.parseInt(before ? (wmlAttributeValue(before, 'val') ?? '0') : '0', 10) || 0
  );
  for (const child of row.children) {
    if (child.kind !== 'tableCell') continue;
    const tcPr = wmlChildNamed(child, 'tcPr');
    const spanLeaf = tcPr && wmlChildNamed(tcPr, 'gridSpan');
    const span = Math.max(
      1,
      Number.parseInt(spanLeaf ? (wmlAttributeValue(spanLeaf, 'val') ?? '1') : '1', 10) || 1
    );
    const vLeaf = tcPr && wmlChildNamed(tcPr, 'vMerge');
    const vMerge = !vLeaf
      ? 'none'
      : wmlAttributeValue(vLeaf, 'val') === 'restart'
        ? 'restart'
        : 'continue';
    slots.push({ cell: child as OoxmlTableCellNode, start: at, span, vMerge });
    at += span;
  }
  return slots;
}

/**
 * Undo each vertical merge that no longer lines up: a continuation with no merged cell of the
 * same columns above it, and a restart with no continuation below it.
 */
function withAlignedVMerges(
  children: readonly OoxmlNode[],
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): { readonly children: OoxmlNode[]; readonly dirty: string[] } {
  const rows = children.filter((child) => child.kind === 'tableRow');
  const grid = rows.map(slotsOf);
  const at = (row: number, slot: Slot) =>
    grid[row]?.find((other) => other.start === slot.start && other.span === slot.span);
  const clear = new Set<string>();
  grid.forEach((slots, row) => {
    for (const slot of slots) {
      if (slot.vMerge === 'continue') {
        const above = at(row - 1, slot);
        if (!above || above.vMerge === 'none' || clear.has(above.cell.id)) clear.add(slot.cell.id);
      }
    }
  });
  grid.forEach((slots, row) => {
    for (const slot of slots) {
      if (slot.vMerge !== 'restart') continue;
      const below = at(row + 1, slot);
      if (!below || below.vMerge !== 'continue' || clear.has(below.cell.id))
        clear.add(slot.cell.id);
    }
  });
  if (clear.size === 0) return { children: [...children], dirty: [] };
  const dirty: string[] = [];
  const next = children.map((child) => {
    if (child.kind !== 'tableRow') return child;
    const cells = child.children.map((cell) => {
      if (cell.kind !== 'tableCell' || !clear.has(cell.id)) return cell;
      dirty.push(cell.id);
      const tcPr = cellPropertiesFor(
        wmlChildNamed(cell, 'tcPr'),
        {
          span: slotsOf(child).find((slot) => slot.cell.id === cell.id)!.span,
          vMerge: 'none',
          widthTwips: null,
        },
        nextId,
        wml
      );
      return Object.freeze({
        ...cell,
        children: cell.children.map((part) => (isWmlElement(part, 'tcPr') ? tcPr : part)),
      }) as OoxmlTableCellNode;
    });
    return Object.freeze({ ...child, children: cells }) as OoxmlTableRowNode;
  });
  return { children: next, dirty };
}

function shiftUp(
  part: OoxmlPart,
  table: MergeableTable,
  region: UpRegion,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): Built {
  const { topology } = table;
  const tableNode = tableWithDeclaredWmlBinding(topology.table, part, wml);
  const used = new Set(usedParaIds(part.root));
  const height = region.rowTo - region.rowFrom + 1;
  const replacements = new Map<string, OoxmlTableCellNode>();
  const created: string[] = [];
  const deleted: string[] = [];
  const dirty: string[] = [];
  region.rows.forEach((inside, offset) => {
    const source = region.rows[offset + height];
    inside.forEach((entry, index) => {
      const own = entry.cell;
      const tcPr = wmlChildNamed(own, 'tcPr');
      let blocks: OoxmlNode[];
      if (source) {
        blocks = cellBlocks(source[index]!.cell);
      } else {
        const paragraph = emptyParagraph(part, tableNode, nextId, `${own.id}:shift`, used, wml);
        created.push(paragraph.id);
        blocks = [paragraph];
      }
      if (offset < height) {
        // A selected cell keeps its id: its own content goes, the content below arrives.
        deleted.push(...paragraphIdsWithin(own));
        replacements.set(
          own.id,
          Object.freeze({
            ...own,
            children: [...(tcPr ? [tcPr] : []), ...blocks],
          }) as OoxmlTableCellNode
        );
        dirty.push(own.id);
        return;
      }
      // Its content moves up, so a fresh cell with its properties takes its place. Its span
      // stays: every row of the region has the same cell layout.
      const copied = tcPr ? copySafePropertyContainer(tcPr, SAFE_TCPR_LEAVES, nextId, wml) : null;
      const fresh = freshTableCell(
        nextId,
        [...(copied ? [copied] : []), ...blocks],
        wml
      ) as OoxmlTableCellNode;
      created.push(fresh.id);
      deleted.push(own.id);
      replacements.set(own.id, fresh);
    });
  });
  const rowIds = new Set(region.rows.map((inside) => topology.rows[inside[0]!.rowIndex]!.row.id));
  const children = tableNode.children.map((child) => {
    if (child.kind !== 'tableRow' || !rowIds.has(child.id)) return child;
    return Object.freeze({
      ...child,
      children: child.children.map((cell) => replacements.get(cell.id) ?? cell),
    }) as OoxmlTableRowNode;
  });
  const first = replacements.get(region.rows[0]![0]!.cell.id);
  return {
    table: Object.freeze({ ...tableNode, children }) as OoxmlElement,
    dirty: [...rowIds, ...dirty],
    created,
    deleted,
    caret: firstParagraphId(first),
  };
}
