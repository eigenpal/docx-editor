// Moving table rows and grid columns inside their table, keeping every node id.
//
// A row is a `w:tr` (`CT_Row`, ECMA-376 Part 1, 17.4.78) and a column is one or more
// `w:gridCol` (`CT_TblGridCol`, 17.4.16) with the `w:tc` (`CT_Tc`, 17.4.65) each row places
// over it. A move reorders siblings with `moveChild`, which journals one move per node, so a
// peer's concurrent typing inside a moved row or cell survives: a delete and re-insert would
// mint new ids and drop it.
//
// A move never cuts a merge. A vertical merge (`w:vMerge`, 17.4.84) continues into a row
// whose cell says `continue`, so the boundary above that row is not a place where rows can
// part. A horizontal span (`w:gridSpan`, 17.4.17) covers several grid columns, so the
// boundaries it covers are not places where columns can part. The planner widens the
// selection to whole merge groups; the store refuses anything that still cuts one.

import {
  applyEdits,
  createNodeIdAllocator,
  findNode,
  insertChildren,
  moveChild,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
  OoxmlTableNode,
  OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import type { MoveTableColumnsOp, MoveTableRowsOp } from './table-placement-op-types.ts';
import { fromEdit, TEXT_DEPS } from './tree-op-nodes.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import { mapTopologyRejection } from './tree-op-tables.ts';
import {
  arrivedRangeEnd,
  followingRangeEnd,
  placeRangeEnd,
  trackedRowMove,
} from './tree-op-tracked-row-move.ts';
import { invalidRevisionAttribution, type RevisionAttributionInput } from './tree-op-types.ts';
import { readEditableTableTopology, type EditableTableTopology } from './tree-op-table-topology.ts';
import {
  buildRowGridSlots,
  rowHasVerticalMerge,
  rowHidesCellInWrapper,
  subtreeHolds,
} from './tree-op-table-vmerge.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import type { TreeOpEffect, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

/** The canonical table node itself, not the healed view the topology reads. */
export function liveTable(part: OoxmlPart, tableId: string): OoxmlTableNode | null {
  const node = findNode(part, tableId);
  return node?.kind === 'table' ? node : null;
}

/**
 * Whether a row-holding wrapper (a row-level `w:sdt` or `w:customXml`) sits among the rows.
 * The topology lists direct rows only, so such a wrapper would make two rows read as
 * neighbours when they are not, and a move would land on the wrong side of it.
 */
export function tableHidesRows(table: OoxmlElement): boolean {
  return table.children.some((child) => child.kind !== 'tableRow' && subtreeHolds(child, 'row'));
}

/**
 * Row boundaries a move may use, by index: boundary `b` sits above row `b`, and
 * `rows.length` is the end of the table. A boundary is closed when row `b` continues a
 * vertical merge from the row above it.
 */
export function openRowBoundaries(topology: EditableTableTopology): readonly boolean[] {
  const open: boolean[] = [true];
  for (let index = 1; index < topology.rows.length; index += 1) {
    open.push(!rowHasVerticalMerge(topology.rows[index]!.row, 'continue'));
  }
  open.push(true);
  return open;
}

function readSkip(row: OoxmlElement, localName: string): number {
  const trPr = wmlChildNamed(row, 'trPr');
  const raw = trPr && wmlChildNamed(trPr, localName);
  const value = raw && wmlAttributeValue(raw, 'val');
  return value && /^\d{1,7}$/.test(value) ? Number(value) : 0;
}

/**
 * Grid boundaries a column move may use, by index: boundary `c` sits left of grid column
 * `c`, and `gridColumns.length` is the far edge. A boundary is closed when a cell of any row
 * spans across it. `null` when a row does not cover the grid exactly with its own cells
 * (skipped columns, a wrapped cell, a short or long row), so no column can move safely.
 */
export function openColumnBoundaries(topology: EditableTableTopology): readonly boolean[] | null {
  const count = topology.gridColumns.length;
  if (count === 0) return null;
  const open = Array.from({ length: count + 1 }, () => true);
  for (const { row } of topology.rows) {
    if (rowHidesCellInWrapper(row)) return null;
    if (readSkip(row, 'gridBefore') > 0 || readSkip(row, 'gridAfter') > 0) return null;
    const slots = buildRowGridSlots(row);
    let cursor = 0;
    for (const slot of slots) {
      if (slot.startCol !== cursor || slot.span <= 0) return null;
      for (let inner = slot.startCol + 1; inner < slot.startCol + slot.span; inner += 1) {
        if (inner <= count) open[inner] = false;
      }
      cursor = slot.startCol + slot.span;
    }
    if (cursor !== count) return null;
  }
  return open;
}

interface ResolvedRowMove {
  readonly table: OoxmlTableNode;
  readonly ids: readonly string[];
  readonly rows: readonly OoxmlTableRowNode[];
  readonly from: number;
  readonly to: number;
  readonly before: number;
  readonly tracking: RowMoveTracking;
  /** The arrived range end that follows the rows, when they are a pending move's destination. */
  readonly arrivedEnd: OoxmlElement | null;
}

/**
 * How a row move tracks: not at all, in the moved form with a copy left at the source, as the
 * author's own proposed rows, or as the destination rows of the author's own pending move.
 */
export type RowMoveTracking = 'none' | 'copy' | 'own' | 'arrived';

/**
 * Content a copy cannot duplicate: each carries an identity that must stay unique in the
 * package (a bookmark or comment id, a note reference, a drawing's `wp:docPr` id, a field's
 * state, a control's `w:id`), or a revision the copy would restate under another author.
 */
const NOT_COPYABLE = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'footnoteReference',
  'endnoteReference',
  'drawing',
  'pict',
  'object',
  'fldChar',
  'fldSimple',
  'instrText',
  'sdt',
  'customXml',
  'permStart',
  'permEnd',
  'tbl',
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'customXmlInsRangeStart',
  'customXmlInsRangeEnd',
  'customXmlDelRangeStart',
  'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart',
  'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeStart',
  'customXmlMoveToRangeEnd',
  'cellIns',
  'cellDel',
  'cellMerge',
  'rPrChange',
  'pPrChange',
  'trPrChange',
  'tcPrChange',
  'tblPrExChange',
  'numberingChange',
]);

/** Inline containers whose runs the moved form wraps in place (`tree-op-tracked-row-move.ts`). */
const INLINE_PARENTS = new Set(['p', 'hyperlink', 'smartTag', 'dir', 'bdo']);

/**
 * A revision of another author that the moved form keeps, as other DOCX applications do: an
 * insertion of run content (`w:ins`, 17.13.5.18), or a run formatting change (`w:rPrChange`,
 * 17.13.5.31). The source copy keeps it, so it stays pending. An insertion of the moving author,
 * a deletion, and a paragraph mark or row revision are not kept: the move refuses them.
 */
function keptRevision(node: OoxmlElement, parent: string, grandparent: string, author: string) {
  const other = (wmlAttributeValue(node, 'author') ?? author) !== author;
  if (node.localName === 'ins') return other && INLINE_PARENTS.has(parent);
  return node.localName === 'rPrChange' && other && parent === 'rPr' && grandparent === 'r';
}

/** Where the walk of a row stands. */
interface WalkAt {
  readonly node: OoxmlNode;
  readonly parent: string;
  readonly grandparent: string;
  /** Inside a cell: a `w:sdt` here, outside a paragraph, is a block control. */
  readonly cell: boolean;
  /** Inside a paragraph: a `w:sdt` here is an inline control. */
  readonly inline: boolean;
  /** Inside control properties, whose extensions (`w14:checkbox`, `w15:*`) carry no ids. */
  readonly properties: boolean;
}

/**
 * Bounded walk: an exhausted budget reads as "not copyable", fail-closed. A block content
 * control in a cell (`w:sdt`, `CT_SdtBlock`, 17.5.2.29) is copyable: the copy takes control ids
 * of its own (`tree-op-tracked-row-move.ts`).
 */
function copyable(row: OoxmlNode, author: string): boolean {
  const stack: WalkAt[] = [
    { node: row, parent: '', grandparent: '', cell: false, inline: false, properties: false },
  ];
  let budget = 20_000;
  while (stack.length > 0) {
    if ((budget -= 1) < 0) return false;
    const { node, parent, grandparent, cell, inline, properties } = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (node.namespaceUri !== WML_NAMESPACE_URI && node !== row) {
      // Foreign markup (`mc:AlternateContent`, `w14:*` extensions) may carry its own ids.
      const benign = properties || node.localName === 'ligatures' || node.localName === 'numForm';
      if (!benign) return false;
    }
    const blockControl = node.kind === 'contentControl' && cell && !inline;
    if (
      NOT_COPYABLE.has(node.localName) &&
      !blockControl &&
      !keptRevision(node, parent, grandparent, author)
    )
      return false;
    for (const child of node.children)
      stack.push({
        node: child,
        parent: node.localName,
        grandparent: parent,
        cell: cell || node.kind === 'tableCell',
        inline: inline || node.kind === 'paragraph',
        properties: properties || node.kind === 'contentControlProperties',
      });
  }
  return true;
}

function rowRevisionAuthor(row: OoxmlTableRowNode): string | null | false {
  const trPr = wmlChildNamed(row, 'trPr');
  if (trPr && wmlChildNamed(trPr, 'del')) return false;
  const ins = trPr && wmlChildNamed(trPr, 'ins');
  return ins ? (wmlAttributeValue(ins, 'author') ?? false) : null;
}

export function trackingOf(
  rows: readonly OoxmlTableRowNode[],
  revision: RevisionAttributionInput | undefined
): RowMoveTracking | TreeOpRejection {
  if (revision === undefined) return 'none';
  if (invalidRevisionAttribution(revision)) return 'invalid-property-value';
  const authors = rows.map(rowRevisionAuthor);
  // Rows the author proposed already: the proposal just moves, and rejecting it still
  // removes them, wherever they are.
  if (authors.every((author) => author === revision.author)) return 'own';
  if (authors.some((author) => author !== null)) return 'unsupported-revision';
  return rows.every((row) => copyable(row, revision.author)) ? 'copy' : 'unsupported-revision';
}

function resolveRowMove(
  part: OoxmlPart,
  op: MoveTableRowsOp
): ResolvedRowMove | { readonly rejection: TreeOpRejection } {
  if (typeof op.tableId !== 'string' || !Array.isArray(op.rowIds) || op.rowIds.length === 0) {
    return { rejection: 'invalidArgs' };
  }
  if (op.beforeRowId !== null && typeof op.beforeRowId !== 'string') {
    return { rejection: 'invalidArgs' };
  }
  const result = readEditableTableTopology(part.root, op.tableId);
  if (!result.ok) return { rejection: mapTopologyRejection(result.reason) };
  const table = liveTable(part, op.tableId);
  if (!table) return { rejection: 'unknown-table' };
  if (tableHidesRows(table)) return { rejection: 'row-hides-cell' };
  const rows = result.topology.rows;
  const from = rows.findIndex((entry) => entry.row.id === op.rowIds[0]);
  if (from === -1) return { rejection: 'unknown-row' };
  const to = from + op.rowIds.length - 1;
  // The rows move as one contiguous run, named in table order.
  for (let index = 0; index < op.rowIds.length; index += 1) {
    const entry = rows[from + index];
    if (!entry || entry.row.id !== op.rowIds[index]) return { rejection: 'invalidArgs' };
    if (!table.children.some((child) => child.id === entry.row.id)) {
      return { rejection: 'row-hides-cell' };
    }
  }
  const before =
    op.beforeRowId === null
      ? rows.length
      : rows.findIndex((entry) => entry.row.id === op.beforeRowId);
  if (before === -1) return { rejection: 'unknown-row' };
  // A destination inside the run, or right after it, leaves every row where it is.
  if (before >= from && before <= to + 1) return { rejection: 'invalidArgs' };
  const open = openRowBoundaries(result.topology);
  if (!open[from] || !open[to + 1] || !open[before]) return { rejection: 'table-has-merge' };
  const moved = rows.slice(from, to + 1).map((entry) => entry.row);
  let tracking = trackingOf(moved, op.revision);
  const arrivedEnd =
    tracking === 'unsupported-revision' && op.revision
      ? arrivedRangeEnd(part, table, moved, op.revision.author)
      : null;
  if (arrivedEnd) tracking = 'arrived';
  if (tracking !== 'none' && tracking !== 'copy' && tracking !== 'own' && tracking !== 'arrived') {
    return { rejection: tracking };
  }
  return {
    arrivedEnd,
    table,
    ids: rows.map((entry) => entry.row.id),
    rows: moved,
    from,
    to,
    before,
    tracking,
  };
}

export function validateMoveTableRows(
  part: OoxmlPart,
  op: MoveTableRowsOp
): TreeOpRejection | null {
  const resolved = resolveRowMove(part, op);
  return 'rejection' in resolved ? resolved.rejection : null;
}

export function applyMoveTableRows(
  part: OoxmlPart,
  op: MoveTableRowsOp,
  options?: EditOptions
): TreeOpResult {
  const resolved = resolveRowMove(part, op);
  if ('rejection' in resolved) return { ok: false, reason: resolved.rejection };
  const { table, ids, from, to, before } = resolved;
  // Every move names a row that stays as its anchor, so none needs an "append" form: up
  // puts each moved row before the destination row, down puts each row the run passes
  // before the run's first row.
  const moves: [string, string][] =
    before < from
      ? ids.slice(from, to + 1).map((id) => [id, ids[before]!])
      : ids.slice(to + 1, before).map((id) => [id, ids[from]!]);
  const edits: ((current: OoxmlPart) => OoxmlEditResult)[] = moves.map(
    ([id, anchor]) =>
      (current) =>
        moveChild(current, table.id, id, anchor, options)
  );
  const created: string[] = [];
  const deleted: string[] = [];
  if (resolved.arrivedEnd) {
    const lastRow = ids[to]!;
    edits.push(...followingRangeEnd(resolved.arrivedEnd, () => table.id, lastRow, options));
  }
  if (resolved.tracking === 'copy') {
    const tracked = trackedMoveEdits(part, resolved, op.revision!, options);
    // The control id space is spent: a copy cannot take ids of its own.
    if (!tracked) return { ok: false, reason: 'unsupported-revision' };
    edits.push(...tracked.edits);
    created.push(...tracked.created);
    deleted.push(...tracked.deleted);
  }
  const effect: TreeOpEffect = {
    dirty: [table.id, ...ids.slice(Math.min(from, before), Math.max(to + 1, before))],
    created,
    deleted,
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  };
  return fromEdit(applyEdits(part, edits, options), effect);
}

/**
 * The tracked half of a row move, in the moved-paragraph form: the moved rows take `w:moveTo`
 * marks and wrappers where they arrive, and copies with `w:moveFrom` marks and wrappers stay at
 * the source (`trackedRowMove`). The copy, not the moved rows, takes the fresh ids, so a peer
 * typing in a moved row keeps typing in it.
 */
function trackedMoveEdits(
  part: OoxmlPart,
  move: ResolvedRowMove,
  revision: RevisionAttributionInput,
  options: EditOptions | undefined
): {
  edits: ((current: OoxmlPart) => OoxmlEditResult)[];
  created: string[];
  deleted: readonly string[];
} | null {
  const { table, ids, rows, from, to, before } = move;
  const tracked = trackedRowMove(part, table, rows, revision, {
    nextId: createNodeIdAllocator(part),
    revisionIds: options?.revisionIds ?? nextRevisionId(part),
  });
  if (!tracked) return null;
  const edits = rows.map((row) => tracked.markArrived(row.id, options));
  // The source slot: after the row above the run when the run went up (that row stayed),
  // before the row below it when the run went down (that row passed it).
  edits.push((current) => {
    const live = findNode(current, table.id) as OoxmlTableNode;
    let index =
      before < from
        ? live.children.findIndex((child) => child.id === ids[from - 1]) + 1
        : live.children.findIndex((child) => child.id === ids[to + 1]);
    // A range end right after the row above closes a range over that row: the copies follow it,
    // so they do not join another move.
    while (index < live.children.length && closesRange(live.children[index]!)) index += 1;
    return insertChildren(current, table.id, index, tracked.copies, options);
  });
  const lastMoved = rows[rows.length - 1]!.id;
  const lastCopy = tracked.copies[tracked.copies.length - 1]!.id;
  edits.push((current) => placeRangeEnd(current, table.id, lastMoved, tracked.toEnd, options));
  edits.push((current) => placeRangeEnd(current, table.id, lastCopy, tracked.fromEnd, options));
  return { edits, created: [...tracked.created], deleted: tracked.deleted };
}

const RANGE_ENDS = new Set([
  'moveFromRangeEnd',
  'moveToRangeEnd',
  'bookmarkEnd',
  'commentRangeEnd',
  'customXmlInsRangeEnd',
  'customXmlDelRangeEnd',
  'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeEnd',
]);
const closesRange = (node: OoxmlNode): boolean =>
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  RANGE_ENDS.has(node.localName);

interface ResolvedColumnMove {
  readonly topology: EditableTableTopology;
  readonly gridId: string;
  readonly from: number;
  readonly to: number;
  readonly before: number;
}

function resolveColumnMove(
  part: OoxmlPart,
  op: MoveTableColumnsOp
): ResolvedColumnMove | { readonly rejection: TreeOpRejection } {
  if (
    typeof op.tableId !== 'string' ||
    !Array.isArray(op.gridColumnIds) ||
    op.gridColumnIds.length === 0
  ) {
    return { rejection: 'invalidArgs' };
  }
  if (op.beforeGridColumnId !== null && typeof op.beforeGridColumnId !== 'string') {
    return { rejection: 'invalidArgs' };
  }
  const result = readEditableTableTopology(part.root, op.tableId);
  if (!result.ok) return { rejection: mapTopologyRejection(result.reason) };
  const { topology } = result;
  const table = liveTable(part, op.tableId);
  const grid = table && wmlChildNamed(table, 'tblGrid');
  if (!table || !grid || !topology.grid || grid.id !== topology.grid.id) {
    return { rejection: 'unknown-grid-column' };
  }
  // `w:hMerge` is the legacy horizontal merge; its cells do not say how far they reach.
  for (const { cells } of topology.rows) {
    for (const cell of cells) {
      const tcPr = wmlChildNamed(cell, 'tcPr');
      if (tcPr && wmlChildNamed(tcPr, 'hMerge')) return { rejection: 'table-has-merge' };
    }
  }
  const columns = topology.gridColumns;
  const from = columns.findIndex((column) => column.id === op.gridColumnIds[0]);
  if (from === -1) return { rejection: 'unknown-grid-column' };
  const to = from + op.gridColumnIds.length - 1;
  for (let index = 0; index < op.gridColumnIds.length; index += 1) {
    if (columns[from + index]?.id !== op.gridColumnIds[index]) return { rejection: 'invalidArgs' };
  }
  const before =
    op.beforeGridColumnId === null
      ? columns.length
      : columns.findIndex((column) => column.id === op.beforeGridColumnId);
  if (before === -1) return { rejection: 'unknown-grid-column' };
  if (before >= from && before <= to + 1) return { rejection: 'invalidArgs' };
  // The grid the topology read must be the live one, column for column.
  if (!columns.every((column) => grid.children.some((child) => child.id === column.id))) {
    return { rejection: 'unknown-grid-column' };
  }
  const open = openColumnBoundaries(topology);
  if (!open) return { rejection: 'row-hides-cell' };
  if (!open[from] || !open[to + 1] || !open[before]) return { rejection: 'table-has-merge' };
  return { topology, gridId: grid.id, from, to, before };
}

export function validateMoveTableColumns(
  part: OoxmlPart,
  op: MoveTableColumnsOp
): TreeOpRejection | null {
  const resolved = resolveColumnMove(part, op);
  return 'rejection' in resolved ? resolved.rejection : null;
}

/**
 * The child moves that carry grid range `[from, to]` to boundary `before`, among siblings
 * whose grid start positions are `starts` (every boundary used is open, so each one is the
 * start of a sibling or the far edge `count`). Same anchor rule as rows: left moves the run
 * before the destination; right moves the passed siblings before the run.
 */
function spanMoves(
  ids: readonly string[],
  starts: readonly number[],
  count: number,
  from: number,
  to: number,
  before: number
): [string, string][] {
  const at = (column: number) => (column >= count ? ids.length : starts.indexOf(column));
  if (before < from) {
    const anchor = ids[at(before)]!;
    return ids.slice(at(from), at(to + 1)).map((id) => [id, anchor]);
  }
  const anchor = ids[at(from)]!;
  return ids.slice(at(to + 1), at(before)).map((id) => [id, anchor]);
}

export function applyMoveTableColumns(
  part: OoxmlPart,
  op: MoveTableColumnsOp,
  options?: EditOptions
): TreeOpResult {
  const resolved = resolveColumnMove(part, op);
  if ('rejection' in resolved) return { ok: false, reason: resolved.rejection };
  const { topology, gridId, from, to, before } = resolved;
  const edits: ((current: OoxmlPart) => ReturnType<typeof moveChild>)[] = [];
  const columnIds = topology.gridColumns.map((column) => column.id);
  const count = columnIds.length;
  const columnStarts = columnIds.map((_, index) => index);
  for (const [id, anchor] of spanMoves(columnIds, columnStarts, count, from, to, before)) {
    edits.push((current) => moveChild(current, gridId, id, anchor, options));
  }
  const dirty = [topology.table.id, gridId];
  for (const { row, cells } of topology.rows) {
    const starts = buildRowGridSlots(row).map((slot) => slot.startCol);
    const ids = cells.map((cell) => cell.id);
    for (const [id, anchor] of spanMoves(ids, starts, count, from, to, before)) {
      edits.push((current) => moveChild(current, row.id, id, anchor, options));
    }
    dirty.push(row.id);
  }
  return fromEdit(applyEdits(part, edits, options), {
    dirty,
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  });
}
