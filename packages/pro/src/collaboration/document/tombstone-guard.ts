/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A deletion stays when a peer that deleted the same node at the same time undoes its own.
 *
 * A node is deleted by `deleted: true` on its record, one shared key. Two peers that delete one
 * node at the same time write that key concurrently, and Yjs keeps one write and deletes the
 * other. When the peer whose write Yjs kept undoes its delete, its undo deletes that write, and
 * the key holds no value at all: the node shows again, with the text the other peer deleted,
 * although that peer never undid anything. With the client IDs the other way round, the node
 * stays deleted. Only the replica whose own write was lost can tell that it still stands.
 *
 * So after an update from elsewhere, a replica writes `deleted: true` again for a node whose
 * key it emptied that way: one of its own deletion writes is gone, the key holds nothing, and
 * the step that wrote it is still on its undo stack, so it did not undo it. The new write joins
 * that step, so the replica's own undo of the delete still takes the node back out. A replica
 * that reloaded has no undo stack and leaves the key as it is.
 *
 * An update can also take the value out before the value that replaces it is there: Yjs holds a
 * write back while an earlier update of its author is missing, but applies the deletion of the
 * old value at once. So while a write of the same key is held back, this replica waits, and
 * looks again when the write is in. A deletion written meanwhile would go round without end with a participant who
 * writes the other value each time (`moved-pictures.ts`).
 *
 * A removal that names a survivor, as a cell merge does, writes the survivor that shows the
 * removed node's remaining children in a second key, in the same step. That key is lost the same
 * way, with the deletion or alone, and it is written again the same way, with the survivor this
 * replica named. A join of an empty paragraph also writes where text typed there shows
 * (`NODE_JOINED_AFTER_FIELD`, `empty-join-anchor.ts`) in the same step: it is lost and written
 * again with the survivor.
 */
import * as Y from 'yjs';
import type { DocumentRegistry } from './registry.ts';
import { asLogicalId, type LogicalId } from './identity.ts';
import {
  isNodeMap,
  NODE_DELETED_FIELD,
  NODE_JOINED_AFTER_FIELD,
  NODE_REPLACED_BY_FIELD,
  readNodeShell,
} from './schema.ts';
import { itemsIn, pendingItems, writesOf } from './yjs-items.ts';

/** The transaction origin of the writes; no undo stack tracks it, the step it joins does. */
export const TOMBSTONE_ORIGIN = Symbol('docx-tombstone-again');

interface StackItemShape {
  insertions: unknown;
}

type HistoryStep = Y.UndoManager['undoStack'][number];

interface HistoryShape {
  readonly undoStack: readonly HistoryStep[];
}

type NoteCellMove = (step: HistoryStep, source: LogicalId, target: LogicalId) => void;

/**
 * Write again the deletions an update from elsewhere emptied on this replica's own deletes.
 *
 * @param nodes - the shared node map, `PackageSchema.nodes`.
 * @param history - this replica's undo manager.
 * @param noteMove - remember cell moves in a local journal for redo.
 */
export function restoreLostTombstones(
  transaction: Y.Transaction,
  nodes: unknown,
  history: HistoryShape,
  noteMove?: NoteCellMove
): void {
  if (transaction.local) {
    noteOwnSurvivors(transaction, nodes, history.undoStack.at(-1), noteMove);
    return;
  }
  const doc = transaction.doc;
  const emptied = heldBack.get(doc) ?? new Map<Y.Map<unknown>, { deletion: boolean }>();
  if (history.undoStack.length === 0 && emptied.size === 0) return;
  heldBack.delete(doc);
  // The two keys resolve apart in Yjs, so an update can empty either one of them.
  Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item)) return;
    const deletion = struct.parentSub === NODE_DELETED_FIELD;
    if (!deletion && struct.parentSub !== NODE_REPLACED_BY_FIELD) return;
    const record = struct.parent as unknown;
    if (!(record instanceof Y.Map) || record._item?.parent !== nodes) return;
    const seen = emptied.get(record as Y.Map<unknown>);
    emptied.set(record as Y.Map<unknown>, { deletion: deletion || seen?.deletion === true });
  });
  if (emptied.size === 0) return;
  const replaced = new Set<string>();
  for (const { origin } of pendingItems(doc)) if (origin) replaced.add(writeKey(origin));
  const held = new Map<Y.Map<unknown>, { deletion: boolean }>();
  const lost: {
    record: Y.Map<unknown>;
    step: StackItemShape;
    deletion: boolean;
    survivor: Survivor | null;
  }[] = [];
  for (const [record, { deletion }] of emptied) {
    if (replaced.size > 0 && awaitsWrite(record, replaced)) {
      held.set(record, { deletion });
      continue;
    }
    const deleted = record.get(NODE_DELETED_FIELD);
    if (deletion && deleted === undefined) {
      const step = ownLostWrite(record, doc.clientID, history, NODE_DELETED_FIELD);
      if (step) {
        const survivor = ownLostSurvivor(record, doc.clientID, step.insertions);
        lost.push({ record, step, deletion: true, survivor });
        continue;
      }
    }
    // The deletion stands and only the survivor it named is gone: write the survivor again.
    if (deleted !== true || record.get(NODE_REPLACED_BY_FIELD) !== undefined) continue;
    const step = ownLostWrite(record, doc.clientID, history, NODE_REPLACED_BY_FIELD);
    const survivor = step ? ownLostSurvivor(record, doc.clientID, step.insertions) : null;
    if (step && survivor !== null) lost.push({ record, step, deletion: false, survivor });
  }
  if (held.size > 0) heldBack.set(doc, held);
  if (lost.length === 0) return;
  doc.transact(() => {
    for (const { record, deletion, survivor } of lost) writeDeletion(record, deletion, survivor);
  }, TOMBSTONE_ORIGIN);
  for (const { record, step, deletion, survivor } of lost) {
    joinWrites(step, record, deletion, survivor);
  }
}

/** The records an update emptied while a write of another participant was held back. */
const heldBack = new WeakMap<Y.Doc, Map<Y.Map<unknown>, { deletion: boolean }>>();

/** Whether a write that is held back replaces one of `record`'s writes of the two keys. */
function awaitsWrite(record: Y.Map<unknown>, replaced: ReadonlySet<string>): boolean {
  for (const field of [NODE_DELETED_FIELD, NODE_REPLACED_BY_FIELD])
    for (const { id } of writesOf(record, field)) if (replaced.has(writeKey(id))) return true;
  return false;
}

/** Only the author needs this exact destination when stepping local history. */
export const OWN_JOINS = 'docx-own-joins';

/** A paragraph join has both the destination and the position of the removed break. */
export interface RedoJoin {
  readonly survivor: LogicalId;
  readonly joinedAfter: string;
}

/** A survivor this replica named, and the join anchor it wrote with it, if any. */
interface Survivor {
  readonly survivor: string;
  readonly joinedAfter?: string;
}

/**
 * The survivors this replica named on each record, by the ID of the `replacedBy` write.
 *
 * A cell merge writes the survivor beside the deletion, in one step. The two keys resolve apart,
 * so an undo from elsewhere can empty both or only the survivor. Left without it, the node
 * stays deleted with no survivor, and the children only it lists, such as a paragraph a peer
 * split there at the same time, show nowhere. Yjs collects the content of a write
 * another client's write replaced, so the value is kept here when this replica writes it.
 */
const ownSurvivors = new WeakMap<Y.Map<unknown>, Map<string, Survivor>>();

/** At most this many survivors are kept per record; a dropped one is only not written again. */
const MAX_SURVIVORS_PER_RECORD = 64;

const writeKey = (id: Y.ID): string => `${id.client}:${id.clock}`;

/** Keep the survivors a local transaction names on node records. */
function noteOwnSurvivors(
  transaction: Y.Transaction,
  nodes: unknown,
  step: HistoryStep | undefined,
  noteMove: NoteCellMove | undefined
): void {
  for (const [type, keys] of transaction.changed) {
    if (!keys.has(NODE_REPLACED_BY_FIELD) || !(type instanceof Y.Map)) continue;
    if (type._item?.parent !== nodes) continue;
    const record = type as Y.Map<unknown>;
    const item = record._map.get(NODE_REPLACED_BY_FIELD);
    const value = record.get(NODE_REPLACED_BY_FIELD);
    if (!item || item.deleted || item.id.client !== transaction.doc.clientID) continue;
    if (typeof value !== 'string' || value.length === 0) continue;
    let kept = ownSurvivors.get(record);
    if (!kept) ownSurvivors.set(record, (kept = new Map()));
    if (kept.size >= MAX_SURVIVORS_PER_RECORD) kept.delete(kept.keys().next().value!);
    // The anchor counts only when this transaction wrote it with the survivor.
    const anchor = keys.has(NODE_JOINED_AFTER_FIELD)
      ? record._map.get(NODE_JOINED_AFTER_FIELD)
      : null;
    const joinedAfter = anchor && !anchor.deleted ? record.get(NODE_JOINED_AFTER_FIELD) : undefined;
    kept.set(writeKey(item.id), {
      survivor: value,
      ...(typeof joinedAfter === 'string' ? { joinedAfter } : {}),
    });
    // A concurrent merge may replace this write before undo. Capture the
    // two cell IDs only when this transaction joined the history step.
    const id = record._item?.parentSub;
    if (
      noteMove &&
      step &&
      id &&
      readNodeShell(record).kind === 'tableCell' &&
      Y.isDeleted(step.insertions, item.id)
    ) {
      noteMove(step, id as LogicalId, value as LogicalId);
    }
    // A peer can overwrite any of the three writes before Undo. Keep the
    // break on the step that owns all three, never on an unrelated edit.
    if (typeof joinedAfter !== 'string' || !step || !anchor) continue;
    if (!id) continue;
    const deletion = record._map.get(NODE_DELETED_FIELD);
    if (
      !deletion ||
      deletion.deleted ||
      !Y.isDeleted(step.insertions, deletion.id) ||
      !Y.isDeleted(step.insertions, item.id) ||
      !Y.isDeleted(step.insertions, anchor.id)
    )
      continue;
    let joins = step.meta.get(OWN_JOINS) as Map<string, RedoJoin> | undefined;
    if (!joins) step.meta.set(OWN_JOINS, (joins = new Map()));
    joins.set(id, { survivor: asLogicalId(value), joinedAfter });
  }
}

/**
 * The survivor this replica's lost write named, unless its own survivor holds the key: its own
 * `replacedBy` write that `writes` holds.
 */
function ownLostSurvivor(record: Y.Map<unknown>, client: number, writes: unknown): Survivor | null {
  // A peer's survivor can hold the key: it goes when that peer undoes, and this one stays.
  if (ownValueStands(record, client, NODE_REPLACED_BY_FIELD)) return null;
  const kept = ownSurvivors.get(record);
  if (!kept) return null;
  for (let item = record._map.get(NODE_REPLACED_BY_FIELD) ?? null; item; item = item.left) {
    if (item.parentSub !== NODE_REPLACED_BY_FIELD) continue;
    if (item.id.client !== client || !item.deleted) continue;
    if (!Y.isDeleted(writes as never, item.id)) continue;
    return kept.get(writeKey(item.id)) ?? null;
  }
  return null;
}

function writeDeletion(record: Y.Map<unknown>, deletion: boolean, survivor: Survivor | null): void {
  if (deletion) record.set(NODE_DELETED_FIELD, true);
  if (survivor === null) return;
  record.set(NODE_REPLACED_BY_FIELD, survivor.survivor);
  if (survivor.joinedAfter !== undefined) record.set(NODE_JOINED_AFTER_FIELD, survivor.joinedAfter);
}

function joinWrites(
  step: StackItemShape,
  record: Y.Map<unknown>,
  deletion: boolean,
  survivor: Survivor | null
): void {
  if (deletion) joinStep(step, record, NODE_DELETED_FIELD);
  if (survivor === null) return;
  joinStep(step, record, NODE_REPLACED_BY_FIELD);
  if (survivor.joinedAfter !== undefined) joinStep(step, record, NODE_JOINED_AFTER_FIELD);
}

/** Add the current write of `field` on `record` to `step`, so the step's undo removes it. */
export function joinStep(step: StackItemShape, record: Y.Map<unknown>, field: string): void {
  const written = record._map.get(field);
  if (!written) return;
  const added = Y.createDeleteSet();
  added.clients.set(written.id.client, [{ clock: written.id.clock, len: written.length }] as never);
  step.insertions = Y.mergeDeleteSets([step.insertions as never, added]);
}

/**
 * After a redo: write again each deletion of this replica that Yjs did not put back.
 *
 * Yjs does not redo a map value when a later value from another client follows it, even a
 * deleted one. After a peer wrote its own dropped deletion again, that is the case for this
 * replica's deletion of the same node: the redo writes nothing, and the node shows deleted
 * only through the peer's write, or not at all once the peer undid. The peer's undo then
 * brings the node back although this redo stands. So the redo writes the deletion under this
 * client, and the undo step it pushed takes it back.
 * Call it inside a transaction.
 *
 * The undo's own record of its step's deletions counts too ({@link ownDeletedRecords}): when a
 * peer's later write had already replaced this replica's write, the undo deleted nothing, so
 * the redo step does not name the write, though the redo must still delete the node.
 *
 * @param redone - the history step the redo popped.
 * @param undoneRecords - the nodes whose deletion the undo of that step took back.
 * @param pushed - the undo step that redo pushed, or a function that pushes one.
 * @param joins - the paragraph destinations written by this step before undo.
 */
export function redoRefusedDeletes(
  doc: Y.Doc,
  nodes: unknown,
  redone: { readonly deletions?: unknown },
  undoneRecords: readonly string[],
  pushed: () => StackItemShape,
  joins?: ReadonlyMap<string, RedoJoin>
): void {
  const records = new Map<Y.Map<unknown>, RedoJoin | null>();
  const nodeMap = nodes instanceof Y.Map ? (nodes as Y.Map<unknown>) : null;
  for (const id of undoneRecords) {
    const record = nodeMap?.get(id);
    if (!(record instanceof Y.Map)) continue;
    // Two writers can remove the same break (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22).
    // A peer's destination lasts only until that peer undoes the join. Restore the
    // local write even when both writers picked the same paragraph.
    const join = joins?.get(id);
    if (
      join &&
      (!ownValueStands(record, doc.clientID, NODE_REPLACED_BY_FIELD) ||
        !ownValueStands(record, doc.clientID, NODE_JOINED_AFTER_FIELD) ||
        record.get(NODE_REPLACED_BY_FIELD) !== join.survivor ||
        record.get(NODE_JOINED_AFTER_FIELD) !== join.joinedAfter)
    ) {
      records.set(record, join);
    } else if (!ownValueStands(record, doc.clientID)) {
      records.set(record, null);
    }
  }
  for (const { item } of itemsIn(doc, redone.deletions)) {
    if (item.parentSub !== NODE_DELETED_FIELD || item.id.client !== doc.clientID) continue;
    if (!item.deleted || item.redone !== null) continue;
    const record = item.parent as unknown;
    if (!(record instanceof Y.Map) || record._item?.parent !== nodes) continue;
    if (ownValueStands(record as Y.Map<unknown>, doc.clientID)) continue;
    if (!records.has(record)) records.set(record, null);
  }
  if (records.size === 0) return;
  const step = pushed();
  for (const [record, join] of records) {
    const deletion = !ownValueStands(record, doc.clientID);
    const survivor = join ?? ownLostSurvivor(record, doc.clientID, redone.deletions);
    writeDeletion(record, deletion, survivor);
    joinWrites(step, record, deletion, survivor);
  }
}

/** The undo step of this replica's write of `field` on `record` that Yjs dropped, or null. */
function ownLostWrite(
  record: Y.Map<unknown>,
  client: number,
  history: HistoryShape,
  field: string
): StackItemShape | null {
  for (let item = record._map.get(field) ?? null; item; item = item.left) {
    if (item.parentSub !== field) continue;
    // A dropped write's content can already be collected, so its value is not read here.
    if (item.id.client !== client || !item.deleted) continue;
    const step = history.undoStack.find((candidate) => Y.isDeleted(candidate.insertions, item.id));
    if (step) return step;
  }
  return null;
}

/** Whether this replica's own value holds the key: nothing to write again. */
function ownValueStands(
  record: Y.Map<unknown>,
  client: number,
  field: string = NODE_DELETED_FIELD
): boolean {
  const holder = record._map.get(field);
  return !!holder && !holder.deleted && holder.id.client === client;
}

/**
 * The nodes this replica's deletion writes in `step` name, by ID: what an undo of the step
 * takes back, kept on the redo step for {@link redoRefusedDeletes}.
 */
export function ownDeletedRecords(
  doc: Y.Doc,
  nodes: unknown,
  step: { readonly insertions?: unknown } | undefined
): string[] {
  const ids = new Set<string>();
  for (const { item } of itemsIn(doc, step?.insertions)) {
    if (item.id.client !== doc.clientID) continue;
    if (item.parentSub !== NODE_DELETED_FIELD) continue;
    const record = item.parent as unknown;
    if (!(record instanceof Y.Map) || record._item?.parent !== nodes) continue;
    const id = record._item?.parentSub ?? null;
    if (id !== null) ids.add(id);
  }
  return [...ids];
}

/**
 * Whether another participant also deleted `node` before this undo. Its replica
 * deletes the paragraph again when it gets this undo (`tombstone-guard.ts`), and the copy is
 * then the only one that shows.
 */
export function deletionCanReturn(registry: DocumentRegistry, node: LogicalId): boolean {
  const record = registry.schema.nodes.get(node);
  if (!isNodeMap(record)) return false;
  let write = record._map.get(NODE_DELETED_FIELD) ?? null;
  if (!write?.deleted) return false;
  for (; write; write = write.left) if (write.id.client !== registry.doc.clientID) return true;
  return false;
}
