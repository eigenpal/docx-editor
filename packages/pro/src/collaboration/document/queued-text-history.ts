/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import * as Y from 'yjs';
import { asLogicalId } from './identity.ts';
import { INLINE_FIELD } from './paragraph-text.ts';
import { TEXT_DELETIONS_KEY } from './paragraph-text-deletions.ts';
import { isRestoreMarkKey, TEXT_MARKS_KEY } from './paragraph-text-marks.ts';
import type { DocumentRegistry } from './registry.ts';
import { NODE_DELETED_FIELD, nodeRecordTombstoned, nodeRecordUndone } from './schema.ts';
import { structAt } from './yjs-items.ts';

type Step = Y.UndoManager['undoStack'][number];
type Batch = { current: boolean };
interface PeerRange {
  readonly from: number;
  readonly to: number;
  readonly batch: Batch;
}

// A step can grow across deliveries. Keep only the clock ranges, never a
// transaction, a paragraph, or its contents. Clearing history frees the ranges.
const queued = new WeakMap<object, { step: Step; ranges: Map<number, Map<number, PeerRange>> }>();

/**
 * Yjs measures a transaction's end when it starts notifying observers. A
 * listener can deliver more w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) before
 * the manager records a queued local edit. The first later transaction's
 * starting clocks give the actual end of that edit.
 */
export class QueuedTextHistory {
  private batch: Batch | undefined;

  capture(
    step: Step,
    pending: ReadonlySet<Y.Transaction>,
    changed: Y.Transaction['changedParentTypes'],
    origin: unknown
  ): void {
    if (pending.size < 2) return;
    const writes = pending.values();
    const write = writes.next().value;
    if (!write || write.changedParentTypes !== changed || write.origin !== origin) return;

    let boundary: Y.Transaction['beforeState'] | undefined;
    const text = new Set<object>();
    const doc = write.doc;
    for (const tx of writes) {
      // A structural repair may belong to the join. Only separate an
      // uninterrupted sequence of incoming paragraph text edits.
      if (tx.local) return;
      boundary ??= tx.beforeState;
      if (!onlyParagraphText(tx, text)) return;
    }
    if (!boundary || !text.size) return;

    for (const [client, runs] of step.insertions.clients) {
      const tail = runs.at(-1);
      const from = boundary.get(client) ?? 0;
      if (!tail || tail.clock > from) continue;
      const to = tail.clock + tail.len;
      if (from >= to || !onlyText(doc, client, from, to, text)) continue;

      const batch = (this.batch ??= { current: true });
      let saved = queued.get(step);
      if (!saved) queued.set(step, (saved = { step, ranges: new Map() }));
      let ranges = saved.ranges.get(client);
      if (!ranges) saved.ranges.set(client, (ranges = new Map()));
      const prior = ranges.get(tail.clock);
      ranges.set(tail.clock, {
        from: prior?.batch === batch && prior.to === from ? prior.from : from,
        to,
        batch,
      });
    }
  }

  // A peer can withdraw an earlier move. Normal text edits, including
  // a deletion of just part of a run, carry their own identity ranges.
  recorded(tx: Y.Transaction): void {
    if (tx.local || !this.batch || onlyParagraphText(tx)) return;
    this.batch.current = false;
    this.batch = undefined;
  }
}

function onlyParagraphText(tx: Y.Transaction, changed?: Set<object>): boolean {
  const deletions = tx.doc.share.get(TEXT_DELETIONS_KEY);
  const marks = tx.doc.share.get(TEXT_MARKS_KEY);
  for (const [type, keys] of tx.changed) {
    if (
      type !== deletions &&
      type !== marks &&
      (!(type instanceof Y.Text) ||
        type._item?.parentSub !== INLINE_FIELD ||
        !(type.parent instanceof Y.Map) ||
        type.parent.get(INLINE_FIELD) !== type)
    )
      return false;
    // A move or follow mark can attach visible text to an earlier source.
    // Only accept identity information for a peer's own Undo here.
    if (type === marks) {
      for (const key of keys) if (!isRestoreMarkKey(key)) return false;
    }
    changed?.add(type);
  }
  return true;
}

function onlyText(
  doc: Y.Doc,
  client: number,
  from: number,
  to: number,
  text: ReadonlySet<object>
): boolean {
  const deletions = doc.share.get(TEXT_DELETIONS_KEY);
  const marks = doc.share.get(TEXT_MARKS_KEY);
  for (let clock = from; clock < to;) {
    const item = structAt(doc, { client, clock });
    if (!item || !item.parent || !text.has(item.parent)) return false;
    if (
      item.parent !== deletions &&
      item.parent !== marks &&
      !(item.content instanceof Y.ContentString) &&
      !(item.deleted && item.content instanceof Y.ContentDeleted)
    )
      return false;
    clock = item.id.clock + item.length;
  }
  return true;
}

export function hasQueuedTyping(step: object): boolean {
  return queued.has(step);
}

// Decide when the step reaches the top. A peer may already have undone
// their typing. A join may instead have moved it to another w:p (CT_P,
// ECMA-376 Part 1 §17.3.1.22). Never infer ownership from equal letters.
function keepForPeer(registry: DocumentRegistry, item: Y.Item, batch: Batch, step: Step): boolean {
  if (item.deleted || !(item.parent instanceof Y.Text)) return batch.current;
  const record = item.parent.parent;
  if (!nodeRecordTombstoned(record) && !nodeRecordUndone(record)) return true;
  // A second join in this step can copy the peer's text out of the first
  // join. The original no longer supplies any visible text. It must survive
  // when this step restores the paragraph that received the peer's edit.
  if (batch.current && record instanceof Y.Map && nodeRecordTombstoned(record)) {
    const deletion = record._map.get(NODE_DELETED_FIELD);
    if (deletion && !deletion.deleted && Y.isDeleted(step.insertions, deletion.id)) return true;
  }
  const source = record?._item?.parentSub;
  return !!source && registry.inline.follow.placedTargetsFor(asLogicalId(source)).size > 0;
}

/** Remove only verified peer ranges before both copy repair and the Yjs pop. */
export function separateQueuedTyping(registry: DocumentRegistry, step: object): void {
  const saved = queued.get(step);
  if (!saved) return;
  const clients = saved.step.insertions.clients;
  for (const [client, ranges] of saved.ranges) {
    const runs = clients.get(client);
    if (!runs) continue;
    // A merged step may share range objects with Yjs. Never edit them in place.
    const own: typeof runs = [];
    for (const run of runs) {
      const peer = ranges.get(run.clock);
      if (!peer || run.clock + run.len !== peer.to) {
        own.push(run);
        continue;
      }
      let start = run.clock;
      for (let clock = peer.from; clock < peer.to;) {
        const item = structAt(registry.doc, { client, clock });
        if (!item) break;
        const next = Math.min(item.id.clock + item.length, peer.to);
        if (keepForPeer(registry, item, peer.batch, saved.step)) {
          if (clock > start) own.push({ clock: start, len: clock - start });
          start = next;
        }
        clock = next;
      }
      if (start < peer.to) own.push({ clock: start, len: peer.to - start });
    }
    if (own.length) clients.set(client, own);
    else clients.delete(client);
  }
}
