// Moving the first rows of a table up, or its last rows down, out of the table and past the
// next block, keeping every node id.
//
// A row is a `w:tr` (`CT_Row`, ECMA-376 Part 1, 17.4.78). Rows leave their table (`w:tbl`,
// `CT_Tbl`, 17.4.37) one block at a time: each move passes one paragraph (`w:p`, 17.3.1.22)
// or one block content control (`w:sdt`, 17.5.2.29). On the far side the rows form a new table
// that copies the source's `w:tblPr` (17.4.59) and `w:tblGrid` (17.4.48), or join the table
// there, because two tables that touch read back as one table. A story never ends with a
// table, so rows that pass the last block of their story get an empty paragraph after them.
//
// Rows move with `moveNodeTo`, one journaled move each, so a peer's concurrent typing inside a
// moved row follows it into its new table.

import {
  applyEdits,
  createNodeIdAllocator,
  insertChildren,
  moveChild,
  moveNodeTo,
  removeNode,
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
import { usedParaIds, w14PrefixInScopeAt } from '../package/para-id.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import { cutsTableRange, fixedTableMarker } from './table-range-markers.ts';
import type { MoveTableRowsOutOp } from './table-placement-op-types.ts';
import {
  BLOCK_CONTAINERS,
  emptyParagraph,
  insertedMarkProperties,
} from './tree-op-insert-table.ts';
import {
  liveTable,
  openRowBoundaries,
  tableHidesRows,
  trackingOf,
  type RowMoveTracking,
} from './tree-op-move-table-rows.ts';
import {
  cloneWithNewIds,
  effectiveContentLockAt,
  fromEdit,
  isBoundAt,
  parentOf,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import {
  arrivedRangeEnd,
  followingRangeEnd,
  placeRangeEnd,
  trackedRowMove,
} from './tree-op-tracked-row-move.ts';
import { readEditableTableTopology } from './tree-op-table-topology.ts';
import { mapTopologyRejection } from './tree-op-tables.ts';
import { wmlChildNamed } from './tree-op-table-shared.ts';
import type { TreeOpEffect, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

/** Blocks a row can pass. Range markers and other inline-level siblings are stepped over. */
const PASSABLE = new Set(['p', 'sdt']);

const isWml = (node: OoxmlNode | undefined, localName: string): node is OoxmlElement =>
  node !== undefined &&
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  node.localName === localName;

/** A block of a story container: what a table can sit beside. */
const isBlock = (node: OoxmlNode): boolean =>
  isWml(node, 'p') || isWml(node, 'tbl') || isWml(node, 'sdt') || isWml(node, 'customXml');

/** The index of the next block from `index` in `step` direction, or -1. */
function nextBlock(children: readonly OoxmlNode[], index: number, step: 1 | -1): number {
  for (let at = index + step; at >= 0 && at < children.length; at += step) {
    if (isBlock(children[at]!)) return at;
  }
  return -1;
}

interface ResolvedRowsOut {
  readonly table: OoxmlTableNode;
  readonly parent: OoxmlElement;
  readonly rows: readonly OoxmlTableRowNode[];
  /** Every row of the table moves, so the table itself moves (or joins its neighbour). */
  readonly whole: boolean;
  /** The block the rows pass. */
  readonly passed: OoxmlElement;
  /** The table beyond the passed block that the rows join, if any. */
  readonly join: OoxmlTableNode | null;
  /** A table beyond the passed block that the rows cannot join, so a paragraph parts them. */
  readonly separate: boolean;
  /** The rows pass the last block of the story, so an empty paragraph must follow them. */
  readonly closeStory: boolean;
  readonly tracking: RowMoveTracking;
  /** The arrived range end that follows the rows, when they are a pending move's destination. */
  readonly arrivedEnd: OoxmlElement | null;
}

function gridWidth(table: OoxmlTableNode): number {
  const grid = wmlChildNamed(table, 'tblGrid');
  return grid ? grid.children.filter((child) => isWml(child, 'gridCol')).length : 0;
}

/** A table the rows can join: same grid width, editable, and its rows are all direct rows. */
function joinable(part: OoxmlPart, source: OoxmlTableNode, candidate: OoxmlNode): boolean {
  if (candidate.kind !== 'table') return false;
  if (gridWidth(candidate) === 0 || gridWidth(candidate) !== gridWidth(source)) return false;
  if (tableHidesRows(candidate) || !readEditableTableTopology(part.root, candidate.id).ok) {
    return false;
  }
  return !isBoundAt(part, candidate.id) && !effectiveContentLockAt(part, candidate.id).content;
}

function resolveRowsOut(
  part: OoxmlPart,
  op: MoveTableRowsOutOp
): ResolvedRowsOut | { readonly rejection: TreeOpRejection } {
  if (typeof op.tableId !== 'string' || !Array.isArray(op.rowIds) || op.rowIds.length === 0) {
    return { rejection: 'invalidArgs' };
  }
  if (op.direction !== 'up' && op.direction !== 'down') return { rejection: 'invalidArgs' };
  const result = readEditableTableTopology(part.root, op.tableId);
  if (!result.ok) return { rejection: mapTopologyRejection(result.reason) };
  const table = liveTable(part, op.tableId);
  if (!table) return { rejection: 'unknown-table' };
  if (tableHidesRows(table)) return { rejection: 'row-hides-cell' };
  const parent = parentOf(part, table.id);
  if (!parent || !BLOCK_CONTAINERS.has(parent.localName)) return { rejection: 'not-a-block' };
  if (isBoundAt(part, table.id)) return { rejection: 'bound' };
  if (effectiveContentLockAt(part, table.id).content) return { rejection: 'locked' };
  // A copied `w:tblPrChange` would restate a pending revision under a second id.
  const tblPr = wmlChildNamed(table, 'tblPr');
  if (tblPr && wmlChildNamed(tblPr, 'tblPrChange')) return { rejection: 'unsupported-revision' };

  const rows = result.topology.rows;
  const count = op.rowIds.length;
  const from = op.direction === 'up' ? 0 : rows.length - count;
  if (from < 0) return { rejection: 'invalidArgs' };
  for (let index = 0; index < count; index += 1) {
    const entry = rows[from + index];
    if (!entry || entry.row.id !== op.rowIds[index]) return { rejection: 'invalidArgs' };
    if (!table.children.some((child) => child.id === entry.row.id)) {
      return { rejection: 'row-hides-cell' };
    }
  }
  const open = openRowBoundaries(result.topology);
  if (!open[from] || !open[from + count]) return { rejection: 'table-has-merge' };
  const moved = rows.slice(from, from + count).map((entry) => entry.row);
  let tracking = trackingOf(moved, op.revision);
  const arrivedEnd =
    tracking === 'unsupported-revision' && op.revision
      ? arrivedRangeEnd(part, table, moved, op.revision.author)
      : null;
  if (arrivedEnd) tracking = 'arrived';
  if (
    tracking !== 'none' &&
    tracking !== 'copy' &&
    tracking !== 'replace' &&
    tracking !== 'locked' &&
    tracking !== 'own' &&
    tracking !== 'arrived'
  ) {
    return { rejection: tracking };
  }

  const step = op.direction === 'up' ? -1 : 1;
  const siblings = parent.children;
  const at = siblings.findIndex((child) => child.id === table.id);
  const passedAt = nextBlock(siblings, at, step);
  const passed = passedAt === -1 ? undefined : siblings[passedAt];
  if (!passed || ![...PASSABLE].some((name) => isWml(passed, name))) {
    return { rejection: 'no-block-beside-table' };
  }
  // Moving past a paragraph must not put paired markers in different
  // tables or move rows across an edge in the paragraph.
  if (cutsTableRange(part, moved) || cutsTableRange(part, [passed]))
    return { rejection: 'unsupported' };
  const edge = step > 0 ? moved[0]! : moved.at(-1)!;
  const edgeAt = table.children.findIndex((child) => child.id === edge.id);
  const leaving = step > 0 ? table.children.slice(edgeAt) : table.children.slice(0, edgeAt + 1);
  // A transfer of every row may remove the table itself. In that case
  // even a marker on the far edge of the source would disappear.
  const source = count === rows.length ? table.children : leaving;
  if (
    fixedTableMarker(
      part,
      source.filter((node) => node.kind !== 'tableRow')
    ) ||
    fixedTableMarker(part, siblings.slice(Math.min(at, passedAt) + 1, Math.max(at, passedAt)))
  )
    return { rejection: 'unsupported' };
  const beyondAt = nextBlock(siblings, passedAt, step);
  const beyond = beyondAt === -1 ? undefined : siblings[beyondAt];
  const join = beyond && joinable(part, table, beyond) ? (beyond as OoxmlTableNode) : null;
  if (join) {
    // A transfer passes any markers between the paragraph and the
    // destination. Moving down inserts after the table's leading markers
    // and before the first row. Moving up appends after all children.
    const between = siblings.slice(Math.min(passedAt, beyondAt) + 1, Math.max(passedAt, beyondAt));
    if (cutsTableRange(part, between)) return { rejection: 'unsupported' };
    if (step > 0) {
      const first = join.children.findIndex(isRow);
      if (cutsTableRange(part, first < 0 ? join.children : join.children.slice(0, first)))
        return { rejection: 'unsupported' };
    }
  }
  return {
    table,
    parent,
    rows: moved,
    whole: count === rows.length && table.children.filter(isRow).length === count,
    passed: passed as OoxmlElement,
    join,
    separate: !join && beyond !== undefined && isWml(beyond, 'tbl'),
    closeStory: op.direction === 'down' && beyond === undefined,
    tracking,
    arrivedEnd,
  };
}

const isRow = (node: OoxmlNode): boolean => isWml(node, 'tr');

/**
 * The table the rows would join beyond the passed block, with the tracked form the move takes
 * (`none` without `op.revision`), or `null` when they would form a table of their own or the
 * move is refused. The planner reads it to place joining rows below the header rows
 * (`w:tblHeader`, 17.4.49) of that table.
 */
export function rowsOutJoin(
  part: OoxmlPart,
  op: MoveTableRowsOutOp
): { readonly tableId: string; readonly tracking: RowMoveTracking } | null {
  const resolved = resolveRowsOut(part, op);
  if ('rejection' in resolved || !resolved.join) return null;
  return { tableId: resolved.join.id, tracking: resolved.tracking };
}

export function validateMoveTableRowsOut(
  part: OoxmlPart,
  op: MoveTableRowsOutOp
): TreeOpRejection | null {
  const resolved = resolveRowsOut(part, op);
  return 'rejection' in resolved ? resolved.rejection : null;
}

type Edit = (current: OoxmlPart) => OoxmlEditResult;

const childIndex = (current: OoxmlPart, parentId: string, childId: string): number => {
  const parent = parentOf(current, childId);
  return parent?.id === parentId ? parent.children.findIndex((child) => child.id === childId) : -1;
};

/** A table shell for the moved rows: fresh ids, the source's properties and grid. */
function tableShell(source: OoxmlTableNode, nextId: () => string): OoxmlTableNode {
  const kept = source.children.filter((child) => isWml(child, 'tblPr') || isWml(child, 'tblGrid'));
  return {
    ...source,
    id: nextId(),
    children: kept.map((child) => cloneWithNewIds(child, nextId)),
  } as OoxmlTableNode;
}

export function applyMoveTableRowsOut(
  part: OoxmlPart,
  op: MoveTableRowsOutOp,
  options?: EditOptions
): TreeOpResult {
  const resolved = resolveRowsOut(part, op);
  if ('rejection' in resolved) return { ok: false, reason: resolved.rejection };
  const { table, parent, rows, passed, join, tracking } = resolved;
  const up = op.direction === 'up';
  const nextId = createNodeIdAllocator(part);
  const revisionIds = options?.revisionIds ?? nextRevisionId(part);
  const wml = wmlFreshNamespaceContextAt(part, parent);
  const usedParagraphIds = new Set(usedParaIds(part.root));
  const blank = (side: string) => {
    const paragraph = emptyParagraph(
      w14PrefixInScopeAt(part, parent),
      `${table.id}:${side}`,
      usedParagraphIds,
      nextId,
      wml
    );
    // A proposed move proposes the paragraph it adds, so rejecting it leaves no empty line.
    return op.revision
      ? {
          ...paragraph,
          children: [
            insertedMarkProperties({ id: revisionIds(), revision: op.revision }, nextId, wml),
          ],
        }
      : paragraph;
  };

  const edits: Edit[] = [];
  const created: string[] = [];
  const copies = tracking === 'copy' || tracking === 'replace' || tracking === 'locked';
  const tracked = copies
    ? trackedRowMove(part, table, rows, op.revision!, {
        nextId,
        revisionIds,
        form: tracking === 'copy' ? 'moved' : tracking,
      })
    : null;
  // The control id space is spent: a copy cannot take ids of its own.
  if (copies && !tracked) return { ok: false, reason: 'unsupported-revision' };
  // The source table keeps nothing when every row leaves untracked.
  const emptied = resolved.whole && !tracked;
  let destination: string;

  if (join) {
    destination = join.id;
    rows.forEach((row, offset) => {
      edits.push((current) => {
        const live = liveTable(current, join.id)!;
        const firstRow = live.children.findIndex(isRow);
        const index = up
          ? live.children.length
          : (firstRow === -1 ? live.children.length : firstRow) + offset;
        return moveNodeTo(current, row.id, join.id, index, options);
      });
    });
    if (emptied) edits.push((current) => removeNode(current, table.id, options));
  } else if (emptied) {
    // The whole table passes the block: one reorder, and the table keeps its id.
    destination = table.id;
    edits.push((current) =>
      up
        ? moveChild(current, parent.id, table.id, passed.id, options)
        : moveChild(current, parent.id, passed.id, table.id, options)
    );
  } else {
    const shell = tableShell(table, nextId);
    destination = shell.id;
    created.push(shell.id, ...shell.children.map((child) => child.id));
    edits.push((current) => {
      const index = childIndex(current, parent.id, passed.id);
      return insertChildren(current, parent.id, up ? index : index + 1, [shell], options);
    });
    rows.forEach((row, offset) => {
      edits.push((current) =>
        moveNodeTo(current, row.id, shell.id, shell.children.length + offset, options)
      );
    });
  }

  if (resolved.separate) {
    // The table beyond cannot take the rows, so a paragraph keeps the two tables apart.
    const separator = blank('separate');
    created.push(separator.id);
    edits.push((current) => {
      const index = childIndex(current, parent.id, destination);
      return insertChildren(current, parent.id, up ? index : index + 1, [separator], options);
    });
  }

  if (resolved.closeStory && !join) {
    const closing = blank('close');
    created.push(closing.id);
    edits.push((current) => {
      const index = childIndex(current, parent.id, destination);
      return insertChildren(current, parent.id, index + 1, [closing], options);
    });
  }

  if (resolved.arrivedEnd) {
    const lastRow = rows[rows.length - 1]!.id;
    edits.push(...followingRangeEnd(resolved.arrivedEnd, () => destination, lastRow, options));
  }

  if (tracked) {
    // The new table that takes the rows is not itself tracked; its rows record the move.
    edits.push(...rows.map((row) => tracked.markArrived(row.id, options)));
    // The copies stay where the rows were: the top of the source table or its end.
    edits.push((current) => {
      const live = liveTable(current, table.id)!;
      const firstRow = live.children.findIndex(isRow);
      const index = up ? (firstRow === -1 ? live.children.length : firstRow) : live.children.length;
      return insertChildren(current, table.id, index, tracked.copies, options);
    });
    const lastMoved = rows[rows.length - 1]!.id;
    const lastCopy = tracked.copies[tracked.copies.length - 1]!.id;
    const { toEnd, fromEnd } = tracked;
    if (toEnd)
      edits.push((current) => placeRangeEnd(current, destination, lastMoved, toEnd, options));
    if (fromEnd)
      edits.push((current) => placeRangeEnd(current, table.id, lastCopy, fromEnd, options));
    created.push(...tracked.created);
  }

  const effect: TreeOpEffect = {
    dirty: [
      ...new Set([
        parent.id,
        ...(emptied && join ? [] : [table.id]),
        destination,
        ...rows.map((row) => row.id),
      ]),
    ],
    created,
    deleted: [...(emptied && join ? [table.id] : []), ...(tracked?.deleted ?? [])],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  };
  return fromEdit(applyEdits(part, edits, options), effect);
}
