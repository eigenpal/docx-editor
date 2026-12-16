/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

/**
 * Two participants can calculate the same result before either sees the
 * other's update. Both replace the old w:t (CT_Text, ECMA-376 Part 1
 * §17.3.3.31). The shared text then has two copies, e.g. 84 followed by 84.
 *
 * The author of the first insertion keeps one copy through an ordinary
 * deletion in that update's undo step. Undoing that update exposes the
 * other participant's result. A reader never has to guess which text to hide.
 */
import * as Y from 'yjs';
import type { DocumentRegistry } from './registry.ts';
import { resultTexts, writtenResults, type ResultText } from './paragraph-text-fields.ts';
import { tokensOfText } from './paragraph-text-diff.ts';
import {
  TEXT_DELETIONS_KEY,
  textDeletionsOf,
  type DeletedRun,
} from './paragraph-text-deletions.ts';
import { firstItem, structAt } from './yjs-items.ts';
import { NODE_DELETED_FIELD } from './schema.ts';
import type { LogicalId } from './identity.ts';
import { joinStep } from './tombstone-guard.ts';

const SAME_RESULT = Symbol('docx-field-result-copy');
type Step = Y.UndoManager['undoStack'][number];

/** Only whole, unmodified text inserts at the same original position qualify. */
function sameAnchor(left: Y.Item, right: Y.Item, doc: Y.Doc): boolean {
  let prior = left.rightOrigin,
    next = right.rightOrigin;
  // Adjacent fields can share one replacement. Each subsequent insert can
  // name the preceding field's closing format marker as its right neighbor.
  for (let depth = 0; prior && next && depth < 16; depth++) {
    if (prior.client === next.client && prior.clock === next.clock) return true;
    if (prior.client !== left.id.client || next.client !== right.id.client) return false;
    const a = structAt(doc, prior),
      b = structAt(doc, next);
    if (!a || !b || a.countable || b.countable) return false;
    prior = a.rightOrigin;
    next = b.rightOrigin;
  }
  return false;
}

function simultaneous(
  left: Y.Item,
  right: Y.Item,
  transaction: Y.Transaction,
  clock: boolean
): boolean {
  return (
    sameAnchor(left, right, transaction.doc) &&
    left.id.client === transaction.doc.clientID &&
    right.id.client !== left.id.client &&
    right.id.clock >= (transaction.beforeState.get(right.id.client) ?? 0) &&
    left.content instanceof Y.ContentString &&
    right.content instanceof Y.ContentString &&
    (left.content.str === right.content.str || clock)
  );
}

function inserts(text: Y.Text, results: readonly ResultText[]): Map<number, Y.Item> {
  const out = new Map<number, Y.Item>();
  let position = 0,
    at = 0;
  for (let item = firstItem(text); item && at < results.length; item = item.right) {
    if (item.deleted || !item.countable) continue;
    while (at < results.length && results[at]!.start < position + item.length) {
      const current = results[at++]!;
      if (current.start === position && current.end - current.start === item.length)
        out.set(position, item);
    }
    position += item.length;
  }
  return out;
}

export function collapseRepeatedResults(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  history: Y.UndoManager
): void {
  if (transaction.local || history.undoStack.length === 0) return;
  const byStep = new Map<Step, DeletedRun[]>();
  const separators = new Map<LogicalId, Step>();
  for (const [type] of transaction.changed) {
    if (!(type instanceof Y.Text)) continue;
    const wrote = writtenResults.get(type);
    if (
      !wrote ||
      type.length > registry.limits.maxTextLength ||
      registry.inline.textOf(wrote.paragraph) !== type
    )
      continue;
    const tokens = tokensOfText(type);
    const results = resultTexts(registry, wrote.paragraph, tokens);
    if (results.length < 2) continue;
    const items = inserts(type, results);
    const own = new Map<string, ResultText>();
    for (const right of results) {
      if (wrote.texts.has(right.text)) {
        own.set(right.field, right);
        continue;
      }
      const left = own.get(right.field);
      if (!left || (left.run !== right.run && !wrote.filled.has(right.field))) continue;
      const original = items.get(left.start),
        copy = items.get(right.start);
      if (
        !original ||
        !copy ||
        !simultaneous(original, copy, transaction, left.clock && right.clock)
      )
        continue;
      const step = history.undoStack.find((entry) => Y.isDeleted(entry.insertions, original.id));
      if (!step) continue;
      if (left.separator && right.separator && left.separator !== right.separator) {
        if (
          !wrote.filled.has(right.field) ||
          registry.isTombstoned(right.separator) ||
          registry.listingParents(right.separator).length
        )
          continue;
        separators.set(right.separator, step);
      }
      let removed = byStep.get(step);
      if (!removed) byStep.set(step, (removed = []));
      removed.push({
        client: copy.id.client,
        from: copy.id.clock,
        to: copy.id.clock + copy.length,
      });
    }
  }
  if (!byStep.size) return;
  const doc = transaction.doc;
  doc.transact(() => {
    // Concurrent first updates can each supply the missing separator.
    for (const [id, step] of separators) {
      const record = registry.schema.nodes.get(id);
      if (!record) continue;
      registry.tombstone(id);
      joinStep(step, record, NODE_DELETED_FIELD);
    }
    const map = doc.getMap(TEXT_DELETIONS_KEY);
    for (const [step, runs] of byStep) {
      for (const key of textDeletionsOf(doc).record(runs)) joinStep(step, map, key);
    }
  }, SAME_RESULT);
}
