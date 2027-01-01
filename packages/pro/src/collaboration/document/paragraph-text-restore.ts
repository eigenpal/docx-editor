/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Characters an undo or redo puts back keep the identity of the characters they replace.
 *
 * Yjs puts a deleted character back as a new item and links the old item to it only on the
 * replica that undid. That replica marks each new item with the old item's identity, so on
 * every replica the character still hides behind a copy a peer moved meanwhile.
 *
 * A tracked deletion strikes the items its author saw, by their own IDs, and the identity
 * skips the moved copy or put-back item that stood between. So the replica also writes a
 * replace mark with the ID of the old item itself, for text whose identity is another ID and
 * for every embed, which takes no identity mark. The strike reader reads it
 * (`paragraph-text-strikes.ts`). The identity reader reads it for an embed, to keep the text
 * typed after the earlier write behind the new one (`paragraph-text-identity.ts`).
 */
import * as Y from 'yjs';
import { fieldOf, firstItem, itemsWrittenSince, structAt } from './yjs-items.ts';
import { INLINE_FIELD } from './paragraph-text.ts';
import { itemIdentity } from './paragraph-text-identity.ts';
import { textMarksOf } from './paragraph-text-marks.ts';

/** The transaction origin of the marks, which no undo stack tracks. */
export const RESTORE_ORIGIN = Symbol('docx-restore-marks');

/** Mark the characters this replica put back since its clock stood at `from`. */
export function markRestoredText(doc: Y.Doc, from: number): void {
  const created = new Map<Y.Text, Set<string>>();
  for (const item of itemsWrittenSince(doc, from)) {
    if (item.deleted || !item.countable) continue;
    const parent = item.parent;
    if (!(parent instanceof Y.Text) || fieldOf(parent) !== INLINE_FIELD) continue;
    const keys = created.get(parent) ?? new Set<string>();
    keys.add(`${item.id.client}:${item.id.clock}`);
    created.set(parent, keys);
  }
  if (created.size === 0) return;
  const marks = textMarksOf(doc);
  doc.transact(() => {
    for (const [text, keys] of created) {
      for (let item = firstItem(text); item; item = item.right) {
        if (!item.redone) continue;
        const key = `${item.redone.client}:${item.redone.clock}`;
        if (!keys.has(key)) continue;
        // The step's first deletion marked it already (`markingRestoresFirst`).
        if (marks.origin('restore', item.redone.client, item.redone.clock) !== null) continue;
        // The new item starts at the clock the old one names, and is as long: Yjs puts each
        // deleted item back whole. A neighbor it merged with later does not change that.
        const restored = structAt(doc, item.redone);
        if (!restored || restored.deleted) continue;
        const replaced = `${item.id.client}:${item.id.clock}`;
        if (!(item.content instanceof Y.ContentString)) {
          marks.markCopy('replace', item.redone.client, item.redone.clock, item.length, replaced);
          continue;
        }
        const identity = itemIdentity(text, item, 0);
        if (identity !== replaced)
          marks.markCopy('replace', item.redone.client, item.redone.clock, item.length, replaced);
        marks.markCopy('restore', item.redone.client, item.redone.clock, item.length, identity);
        // A moved copy put back, as a redo of a split writes it, is that moved copy again: it
        // shows by document order among the other moved copies of its characters, as it did,
        // and does not hide behind a copy a peer split off at the same time.
        if (marks.origin('move', item.id.client, item.id.clock) !== null)
          marks.markCopy('move', item.redone.client, item.redone.clock, item.length, identity);
      }
    }
  }, RESTORE_ORIGIN);
}

/** The clock this client's undo or redo in progress started from, by document. */
const stepping = new WeakMap<Y.Doc, { owner: Y.UndoManager; from?: number }>();

/**
 * Run an undo or redo that started at this client's clock `from`. Its first deletion marks
 * the characters it put back (`markingRestoresFirst`), in the step's own transaction, so a
 * peer receives the characters and their marks in one update. A peer that read the
 * characters first would show them as typed text until the marks arrived: a field result
 * that the undo put back would keep its computed page number on that peer, and a save there
 * would write it.
 */
export function whileMarkingRestores<Result>(
  owner: Y.UndoManager,
  from: number,
  run: () => Result
): Result {
  const previous = stepping.get(owner.doc);
  stepping.set(owner.doc, { owner, from });
  try {
    return run();
  } finally {
    if (previous) stepping.set(owner.doc, previous);
    else stepping.delete(owner.doc);
  }
}

/**
 * Repairing restored text can change a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22)
 * after the undo manager publishes. Both transactions belong to the participant taking the step.
 */
export function ownsHistoryChange(owner: Y.UndoManager, transaction: Y.Transaction): boolean {
  return (
    transaction.origin === owner ||
    (transaction.origin === RESTORE_ORIGIN && stepping.get(owner.doc)?.owner === owner)
  );
}

/**
 * `filter`, which Yjs calls inside an undo or redo before each deletion, marking first what
 * the running step put back. A step that deletes nothing writes its marks afterwards, in
 * `repairRestored`.
 */
export function markingRestoresFirst(
  doc: Y.Doc,
  filter: (item: Y.Item) => boolean
): (item: Y.Item) => boolean {
  return (item) => {
    const step = stepping.get(doc);
    if (step?.from !== undefined) {
      const from = step.from;
      delete step.from;
      markRestoredText(doc, from);
    }
    return filter(item);
  };
}
