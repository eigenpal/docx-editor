/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A character an undo or redo puts back stays out of a strike that never saw it.
 *
 * A tracked deletion (`w:del`, CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) or move source
 * (`w:moveFrom`, §17.13.5.22) strikes only the characters its author saw: one past the last
 * clock of each client, in `s` (`paragraph-text-strikes.ts`). A character an undo puts back
 * reads as the character it replaces, so the undo of an accept puts the deletion back. But
 * `s` is a bound per client, not a list: a character deleted before a peer struck around its
 * place can have a clock below that bound, though the strike's author never saw it. When an
 * undo puts it back, it would read struck.
 *
 * So the replica that stepped history, the only one that knows which item each put-back
 * character replaces, takes such a character out of the strike with a decision record
 * (`paragraph-text-decisions.ts`). It records the character when the strike was not on this
 * replica when the step made its last change, or when a record already took the replaced
 * character out of the strike. A strike that the step's author saw, as the one an accept
 * removes, keeps the character. A strike that a peer makes at the same time as the undo is
 * not on this replica yet, so a put-back character can read struck by it when its clock is
 * below that strike's bound. Every replica reads it alike, and a reject takes it out.
 */
import * as Y from 'yjs';
import { fieldOf, firstItem, itemsWrittenSince } from './yjs-items.ts';
import { INLINE_FIELD } from './paragraph-text.ts';
import { textMarksOf, type TextMarks } from './paragraph-text-marks.ts';
import { textDecisionsOf, type TextDecisions } from './paragraph-text-decisions.ts';
import type { DeletedRun } from './paragraph-text-deletions.ts';
import { REVISION_PREFIX, SUPERSEDED_KEY, supersededKeys } from './paragraph-text-revisions.ts';
import { restoredHops, strikeSees } from './paragraph-text-strikes.ts';

/** The meta key under which a history step keeps each client's clock after its last change. */
const STEP_STATE = 'docx-step-state';
/** The meta key for each client's clock after the step's first change. */
export const FIRST_STATE = 'docx-step-first-state';

interface StepItem {
  readonly meta: Map<unknown, unknown>;
}

/** Keep, on each history step, each client's clock after the step's last change. */
export function noteStepStates(manager: Y.UndoManager): void {
  const note = ({ stackItem }: { stackItem: StepItem }): void => {
    const store = manager.doc.store;
    const state = new Map<number, number>();
    for (const client of store.clients.keys()) state.set(client, Y.getState(store, client));
    stackItem.meta.set(STEP_STATE, state);
    if (!stackItem.meta.has(FIRST_STATE)) stackItem.meta.set(FIRST_STATE, state);
  };
  manager.on('stack-item-added', note);
  manager.on('stack-item-updated', note);
}

/**
 * Take out of each strike the characters that `step` put back since this client's clock stood
 * at `from`, where the strike never saw the character they replace. `step` is the history step
 * Yjs reverted, or null.
 */
export function recordRestoredOutsideStrikes(doc: Y.Doc, from: number, step: unknown): void {
  const state = (step as StepItem | null | undefined)?.meta.get(STEP_STATE);
  if (!(state instanceof Map) || Y.getState(doc.store, doc.clientID) <= from) return;
  const texts = new Set<Y.Text>();
  for (const item of itemsWrittenSince(doc, from)) {
    const parent = item.parent;
    if (!item.deleted && parent instanceof Y.Text && fieldOf(parent) === INLINE_FIELD) {
      texts.add(parent);
    }
  }
  if (texts.size === 0) return;
  const marks = textMarksOf(doc);
  const decisions = textDecisionsOf(doc);
  const runs = new Map<string, DeletedRun[]>();
  for (const text of texts) {
    outsideStrikes(doc, text, from, state as ReadonlyMap<number, number>, marks, decisions, runs);
  }
  for (const [revision, list] of runs) decisions.record(revision, list);
}

/** Collect, by strike, the put-back characters of one text that stay out of the strike. */
function outsideStrikes(
  doc: Y.Doc,
  text: Y.Text,
  from: number,
  state: ReadonlyMap<number, number>,
  marks: TextMarks,
  decisions: TextDecisions,
  runs: Map<string, DeletedRun[]>
): void {
  const client = doc.clientID;
  // The character each put-back clock replaces. Yjs puts each deleted item back whole, at the
  // clock the old item names; a neighbor it merged with later does not change that.
  const replaced = new Map<number, readonly [number, number]>();
  for (let item = firstItem(text); item; item = item.right) {
    const redone = item.redone;
    if (!redone || redone.client !== client || redone.clock < from || !item.countable) continue;
    for (let offset = 0; offset < item.length; offset += 1) {
      replaced.set(redone.clock + offset, [item.id.client, item.id.clock + offset]);
    }
  }
  if (replaced.size === 0) return;
  // The strikes this replica held when the step made its last change: a format marker of the
  // strike was there, deleted since or not. A marker the step itself put back was there too.
  // A peer can write a later marker for a strike, as a run split does, so the marker in front
  // of a character tells less.
  const held = new Set<string>();
  for (let item = firstItem(text); item; item = item.right) {
    const content = item.content;
    if (!(content instanceof Y.ContentFormat) || content.value === null) continue;
    const { client: markerClient, clock: markerClock } = item.id;
    if (
      (state.get(markerClient) ?? 0) > markerClock ||
      (markerClient === client && markerClock >= from)
    ) {
      held.add(content.key);
    }
  }
  const current: Record<string, unknown> = {};
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted) continue;
    const content = item.content;
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) delete current[content.key];
      else current[content.key] = content.value;
      continue;
    }
    if (!item.countable || item.id.client !== client || item.id.clock + item.length <= from) {
      continue;
    }
    let superseded: Set<string> | null = null;
    for (const key in current) {
      if (!key.startsWith(REVISION_PREFIX)) continue;
      // A strike the character only carries on from its left does not hold it.
      superseded ??= supersededKeys(current[SUPERSEDED_KEY]);
      if (superseded.has(key)) continue;
      const heldAtStep = held.has(key);
      for (let offset = 0; offset < item.length; offset += 1) {
        const clock = item.id.clock + offset;
        const original = replaced.get(clock);
        if (!original) continue;
        if (strikeSees(current[key], restoredHops(marks, client, clock)) !== true) continue;
        if (heldAtStep && !decisions.decided(key, original[0], original[1])) continue;
        addRun(runs, key, client, clock);
      }
    }
  }
}

/** Add one character to the runs of `revision`, joining it to the last run when adjacent. */
function addRun(
  runs: Map<string, DeletedRun[]>,
  revision: string,
  client: number,
  clock: number
): void {
  let list = runs.get(revision);
  if (!list) runs.set(revision, (list = []));
  const last = list.at(-1);
  if (last && last.client === client && last.to === clock) {
    list[list.length - 1] = { client, from: last.from, to: clock + 1 };
  } else list.push({ client, from: clock, to: clock + 1 });
}
