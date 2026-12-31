/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * An undo of an added row, column, table, or picture takes it out, also when another
 * participant listed it again.
 *
 * An undo removes the listing entries its step wrote. For an added row (`w:tr`, CT_Row, ECMA-376
 * Part 1 §17.4.78) those are the row's entry in the table and each cell's entry in the row.
 * When another participant moved that row, or deleted it and undid the deletion, their entry
 * lists the row. The undo then took out only the cells, and a row with no cells stayed on every
 * replica. In the same way an added column left cells (`w:tc`, CT_Tc, §17.4.65) with no
 * paragraph and one grid column (`w:gridCol`, CT_TblGridCol, §17.4.16) too many, and an added
 * table (`w:tbl`, CT_Tbl, §17.4.37) stayed with no rows.
 *
 * A picture is the same. An added `w:drawing` (CT_Drawing, §17.3.3.9) that another participant
 * moved stayed with no placement. A wrap change replaces `wp:inline` (CT_Inline, §20.4.2.8) with
 * a new `wp:anchor` (CT_Anchor, §20.4.2.3), or the reverse. When another participant changed the
 * wrap again and undid it, the undo of the first change left that anchor with no position next
 * to the old placement. No replica could read the part then, and the session stopped.
 *
 * So the undo also marks such a node deleted. The result is the same as when nobody listed the
 * node again: it goes with everything in it, and the redo shows it again where it is listed.
 * The mark is the ordinary `deleted` key, so every version reads it.
 *
 * The other participant's entry can also arrive after the undo. Only the replica that undid
 * knows that the node must stay out, so it keeps the nodes until the redo and marks each one
 * that is listed again. A paragraph's shared text lists a picture as an embed, and a child array
 * lists every other node. A replica that reloaded has no history and marks none.
 *
 * The mark can replace the deletion of a participant who then leaves. Their deletion still
 * stands, so the redo leaves such a node deleted while someone else's entry lists it. When they
 * undo it, this replica takes its mark off. If this replica has left by then, the node stays
 * deleted until they redo and undo their deletion once more.
 */
import * as Y from 'yjs';
import { embeddedId } from './history-removed-content.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import {
  isElementRecord,
  isNodeMap,
  NODE_CHILDREN_FIELD,
  NODE_DELETED_FIELD,
  type ElementRecord,
} from './schema.ts';
import { TOMBSTONE_ORIGIN } from './tombstone-guard.ts';
import { listedBy, type SuggestedColumn } from './undo-column-copies.ts';
import { fieldOf, itemsAddedIn, mapEntry, sameId } from './yjs-items.ts';

/** The table and picture nodes a step created, kept through undo and redo. */
const CREATED_NODES = 'docx-created-nodes';

/** The kinds that an undo leaves as an empty shell when someone else's entry lists the node. */
const WITHDRAWN_KINDS: ReadonlySet<string> = new Set([
  'table',
  'tableRow',
  'tableCell',
  'drawing',
  'inlineDrawing',
  'anchoredDrawing',
]);

interface Step {
  readonly meta: Map<unknown, unknown>;
  readonly insertions?: unknown;
}

interface Withdrawn {
  /** The deletion this replica wrote, or null while the node needs none. */
  mark: Y.ID | null;
  /** The deletions of others that the mark replaced and that stand: the clock, by client. */
  readonly over: Map<number, number>;
  /** False after a redo that left the node deleted, because a deletion in `over` stands. */
  out: boolean;
}

/**
 * The nodes each undo manager's undos took out and no redo put back. A new edit drops the redo
 * and keeps the nodes here: the undo still stands, also when a late entry lists one again.
 */
const withdrawnBy = new WeakMap<object, Map<LogicalId, Withdrawn>>();

/** The table and picture nodes `step` created: a redo creates none, so its step carries the list. */
export function createdNodes(
  registry: DocumentRegistry,
  step: Step | undefined,
  created: Iterable<string>
): readonly LogicalId[] {
  const nodes = new Set((step?.meta.get(CREATED_NODES) as LogicalId[] | undefined) ?? []);
  for (const id of created) {
    const record = registry.record(id as LogicalId);
    if (record && isElementRecord(record) && isWithdrawnKind(record)) nodes.add(id as LogicalId);
  }
  return [...nodes];
}

function isWithdrawnKind(record: ElementRecord): boolean {
  return WITHDRAWN_KINDS.has(record.kind) || record.localName === 'gridCol';
}

/**
 * `nodes`, with the cells that rows added later copied from a suggested column among them. A
 * decision that is undone can list those cells again, and they go with the column.
 */
export function withCopiedCells(
  nodes: readonly LogicalId[],
  columns: readonly SuggestedColumn[]
): readonly LogicalId[] {
  if (columns.length === 0) return nodes;
  const all = new Set(nodes);
  const inserted = columns.filter(({ own }) => own.every(({ cell }) => all.has(cell)));
  for (const { copies } of inserted) for (const { cell } of copies) all.add(cell);
  return [...all];
}

/** Keep the list on the step that an undo or redo pushed. */
export function carryCreatedNodes(step: Step, nodes: readonly LogicalId[]): void {
  if (nodes.length > 0) step.meta.set(CREATED_NODES, nodes);
}

/**
 * Mark deleted each of `nodes` that `step` created and another participant listed again or
 * deleted. Call it inside a transaction, right before the undo of `step`, so that no replica
 * shows the node without its content.
 */
export function withdrawNodes(
  registry: DocumentRegistry,
  history: object,
  step: unknown,
  nodes: readonly LogicalId[]
): void {
  if (nodes.length === 0) return;
  const own = listedBy(registry, step);
  for (const id of nodes) {
    const record = registry.schema.nodes.get(id);
    if (!isNodeMap(record) || own.has(id)) continue;
    if (registry.isTombstoned(id)) {
      // Their undo of the deletion lists the node again. A cell that a merge replaced keeps
      // the deletion that names its survivor, which shows what the cell still holds.
      const deletion = mapEntry(record, NODE_DELETED_FIELD);
      if (deletion?.id.client === registry.doc.clientID) continue;
      if (registry.replacedByOf(id) !== null) continue;
    } else if (!isListed(registry, id)) continue;
    markDeleted(history, id, record);
  }
}

/**
 * After the undo of `step`: keep its table and picture nodes out of the document until a redo. A node that
 * the undo left in place, with the entry that the step wrote, stays.
 */
export function holdNodes(
  registry: DocumentRegistry,
  history: object,
  step: unknown,
  nodes: readonly LogicalId[]
): void {
  if (nodes.length === 0) return;
  const kept = listedBy(registry, step);
  const out = nodes.filter((id) => !kept.has(id));
  for (const id of out) withdrawnNode(history, id).out = true;
  withdrawListed(registry, history, out);
}

/** After a redo: show the nodes again. Call it inside a transaction. */
export function returnNodes(
  registry: DocumentRegistry,
  history: object,
  nodes: readonly LogicalId[]
): void {
  const withdrawn = withdrawnBy.get(history);
  if (!withdrawn) return;
  for (const id of nodes) {
    const node = withdrawn.get(id);
    if (!node) continue;
    // A deletion that another participant wrote since then holds the key, and stands.
    const marked = isMarked(registry, id, node);
    if (marked && node.over.size > 0 && isListed(registry, id)) {
      node.out = false;
      continue;
    }
    if (marked) registry.schema.nodes.get(id)?.delete(NODE_DELETED_FIELD);
    withdrawn.delete(id);
  }
}

/** Whether the node is deleted only by the mark that this replica's undo wrote. */
export function isWithdrawn(registry: DocumentRegistry, history: object, id: LogicalId): boolean {
  const node = withdrawnBy.get(history)?.get(id);
  return !!node && node.over.size === 0 && isMarked(registry, id, node);
}

/** Whether the mark of this replica's undo holds the node's deletion key. */
function isMarked(registry: DocumentRegistry, id: LogicalId, { mark }: Withdrawn): boolean {
  const record = registry.schema.nodes.get(id);
  if (!mark || !isNodeMap(record)) return false;
  const deletion = mapEntry(record, NODE_DELETED_FIELD);
  return !!deletion && !deletion.deleted && sameId(deletion.id, mark);
}

/** After an update from elsewhere: mark the nodes that it listed again. */
export function withdrawRelistedNodes(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  history: object
): void {
  const withdrawn = withdrawnBy.get(history);
  if (transaction.local || !withdrawn || withdrawn.size === 0) return;
  const found = new Set<LogicalId>();
  // A participant's redo writes their own deletion over this one, and their next undo removes it.
  for (const [type, keys] of transaction.changed) {
    if (!keys.has(NODE_DELETED_FIELD)) continue;
    const id = nodeOfRecord(registry, type);
    if (id && withdrawn.has(id)) found.add(id);
  }
  for (const item of itemsAddedIn(transaction)) {
    const { client, clock } = item.id;
    if (item.parentSub === NODE_DELETED_FIELD) {
      // Their deletion arrived, and Yjs kept the mark of this replica in its place.
      const id = nodeOfRecord(registry, item.parent);
      const node = id ? withdrawn.get(id) : undefined;
      if (id && node && isMarked(registry, id, node)) node.over.set(client, clock);
    } else if (!item.deleted) {
      for (const id of nodesListedBy(item)) {
        const node = withdrawn.get(id);
        if (!node) continue;
        found.add(id);
        // Their undo lists the node again, so their deletion no longer stands.
        if ((node.over.get(client) ?? clock) < clock) node.over.delete(client);
      }
    }
  }
  const relisted = [...found].filter((id) => isListed(registry, id));
  const returned = relisted.filter((id) => {
    const node = withdrawn.get(id)!;
    return !node.out && node.over.size === 0;
  });
  const listed = relisted.filter((id) => withdrawn.get(id)!.out && !registry.isTombstoned(id));
  if (returned.length === 0 && listed.length === 0) return;
  registry.doc.transact(() => {
    returnNodes(registry, history, returned);
    withdrawListed(registry, history, listed);
  }, TOMBSTONE_ORIGIN);
}

/** The node whose record `type` is, or null. */
function nodeOfRecord(registry: DocumentRegistry, type: unknown): LogicalId | null {
  if (!(type instanceof Y.Map)) return null;
  const item = type._item;
  return (item?.parent as unknown) === registry.schema.nodes
    ? (item!.parentSub as LogicalId | null)
    : null;
}

function withdrawListed(
  registry: DocumentRegistry,
  history: object,
  nodes: readonly LogicalId[]
): void {
  for (const id of nodes) {
    const record = registry.schema.nodes.get(id);
    if (!isNodeMap(record) || registry.isTombstoned(id) || !isListed(registry, id)) continue;
    markDeleted(history, id, record);
  }
}

function markDeleted(history: object, id: LogicalId, record: Y.Map<unknown>): void {
  const node = withdrawnNode(history, id);
  const replaced = mapEntry(record, NODE_DELETED_FIELD);
  if (replaced && !replaced.deleted) node.over.set(replaced.id.client, replaced.id.clock);
  record.set(NODE_DELETED_FIELD, true);
  node.mark = mapEntry(record, NODE_DELETED_FIELD)?.id ?? null;
}

function withdrawnNode(history: object, id: LogicalId): Withdrawn {
  let withdrawn = withdrawnBy.get(history);
  if (!withdrawn) withdrawnBy.set(history, (withdrawn = new Map()));
  let node = withdrawn.get(id);
  if (!node) withdrawn.set(id, (node = { mark: null, over: new Map(), out: true }));
  return node;
}

const isListed = (registry: DocumentRegistry, id: LogicalId): boolean =>
  registry.parentOf(id) !== null;

/** The nodes one shared item lists: entries of a child array, or the embed of a paragraph's text. */
function nodesListedBy(item: Y.Item): readonly LogicalId[] {
  if (item.parent instanceof Y.Array && fieldOf(item.parent) === NODE_CHILDREN_FIELD) {
    return item.content.getContent() as LogicalId[];
  }
  const id = item.content instanceof Y.ContentEmbed ? embeddedId(item.content) : undefined;
  return id === undefined ? [] : [asLogicalId(id)];
}
