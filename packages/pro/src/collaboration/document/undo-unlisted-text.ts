/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Text that others typed in a paragraph an undo takes out of the document.
 *
 * An undo of a split, or of any edit that listed a new paragraph, removes the paragraph's
 * listing entry and keeps its record. Characters a peer typed there stay live in that record,
 * and follow a move only when they were typed beside a character whose copy shows elsewhere.
 * Typed after the undone author's own text, or in a paragraph that showed nothing, they
 * showed nowhere. So before the undo runs, the undoing replica records on each paragraph the
 * step listed where the undo joins its text back: the end of the paragraph listed right
 * before it, or, with none, the start of the paragraph listed right after it. That text then
 * shows there on every replica (`paragraph-text-follow.ts`), also when it arrives after the
 * undo. The stored form is the paragraph's ID, with a leading `^` for its start.
 */
import * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { keyId } from './registry-node-reads.ts';
import {
  isNodeMap,
  NODE_CHILDREN_FIELD,
  NODE_DELETED_FIELD,
  nodeRecordTombstoned,
} from './schema.ts';
import { INLINE_FIELD } from './paragraph-text.ts';
import { itemIdentity, type Identity } from './paragraph-text-identity.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import { deleteSetRuns, fieldOf, firstItem, holderItem, structAt } from './yjs-items.ts';

/** The record field naming the paragraph that shows what others typed here after an undo. */
export const NODE_UNDONE_INTO_FIELD = 'undoneInto';

/** The longest logical ID the field holds; a longer value names no paragraph. */
const MAX_ID_LENGTH = 512;

/** Where an undo joins an unlisted paragraph's text: the end of a paragraph, or its start. */
export interface UndoneInto {
  readonly paragraph: LogicalId;
  readonly atStart: boolean;
  /** For text a join sends on: the character it shows after (`empty-join-anchor.ts`). */
  readonly after?: string;
  /**
   * For text a join sends on: the join's sequence after its character, then the Yjs id of
   * its `replacedBy` write as `[clock, client]` (`survivorEdgeOf`). Text from several joins
   * after one character shows in the order of the joins.
   */
  readonly joinRank?: readonly [number, number, number];
}

function isParagraph(record: unknown): boolean {
  return isNodeMap(record) && record.get(INLINE_FIELD) instanceof Y.Text;
}

/**
 * Where what others typed in a paragraph an undo unlisted shows, or null when nowhere: no
 * undo recorded a place, or the paragraph is deleted.
 */
export function undoneIntoOf(record: unknown): UndoneInto | null {
  if (!isNodeMap(record) || nodeRecordTombstoned(record)) return null;
  const value = record.get(NODE_UNDONE_INTO_FIELD);
  if (typeof value !== 'string' || value.length > MAX_ID_LENGTH) return null;
  const atStart = value.startsWith('^');
  const id = atStart ? value.slice(1) : value;
  return id.length > 0 ? { paragraph: keyId(id), atStart } : null;
}

/** The listed paragraphs a history step's own listing entries name, by their child arrays. */
function listedBy(
  doc: Y.Doc,
  nodes: Y.Map<Y.Map<unknown>>,
  step: unknown
): Map<Y.Array<LogicalId>, Set<LogicalId>> {
  const listed = new Map<Y.Array<LogicalId>, Set<LogicalId>>();
  for (const run of deleteSetRuns((step as { insertions?: unknown } | undefined)?.insertions)) {
    for (let clock = run.clock; clock < run.clock + run.length;) {
      const item = structAt(doc, { client: run.client, clock });
      if (!item) break;
      clock = item.id.clock + item.length;
      const array = item.parent;
      if (item.deleted || !(array instanceof Y.Array) || fieldOf(array) !== NODE_CHILDREN_FIELD) {
        continue;
      }
      const record = holderItem(array)?.parent;
      if (!(record instanceof Y.Map) || (holderItem(record)?.parent as unknown) !== nodes) continue;
      const ids = listed.get(array as Y.Array<LogicalId>) ?? new Set<LogicalId>();
      for (const id of item.content.getContent()) {
        if (typeof id === 'string' && isParagraph(nodes.get(id))) ids.add(keyId(id));
      }
      if (ids.size > 0) listed.set(array as Y.Array<LogicalId>, ids);
    }
  }
  return listed;
}

/**
 * Before an undo of `step` runs, record on each paragraph it listed where the undo joins its
 * text: the nearest paragraph before it that the step did not list, or after it when another
 * kind of block or nothing comes first. No undo stack tracks the write: `transact` runs it
 * under an origin the history does not capture.
 */
export function noteUndoneParagraphTargets(
  doc: Y.Doc,
  nodes: Y.Map<Y.Map<unknown>>,
  step: unknown,
  transact: (write: () => void) => void
): void {
  const writes: { record: Y.Map<unknown>; target: string | undefined }[] = [];
  for (const [array, ids] of listedBy(doc, nodes, step)) {
    const children = array.toArray();
    const paragraphAt = (index: number): LogicalId | null => {
      const id = children[index];
      const record = id === undefined ? undefined : nodes.get(id);
      return id !== undefined && isParagraph(record) && !nodeRecordTombstoned(record) ? id : null;
    };
    // The nearest block on each side that the step did not list, for every block it did.
    const before: (LogicalId | null)[] = [];
    let previous: LogicalId | null = null;
    children.forEach((id, index) => {
      before.push(previous);
      if (!ids.has(id)) previous = paragraphAt(index);
    });
    let next: LogicalId | null = null;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const id = children[index]!;
      if (!ids.has(id)) {
        next = paragraphAt(index);
        continue;
      }
      const record = nodes.get(id);
      const into = before[index] ?? (next === null ? undefined : `^${next}`);
      if (record && record.get(NODE_UNDONE_INTO_FIELD) !== into) {
        writes.push({ record, target: into });
      }
    }
  }
  if (writes.length === 0) return;
  transact(() => {
    for (const { record, target } of writes) {
      if (target === undefined) record.delete(NODE_UNDONE_INTO_FIELD);
      else record.set(NODE_UNDONE_INTO_FIELD, target);
    }
  });
}

/**
 * The identity of the character right before `item` in `text`, or null at its start. An item
 * this replica collected keeps its ID, so it names its identity too; a collected formatting
 * marker names one that no paragraph holds.
 *
 * The scan passes only deleted characters that show nowhere, one Yjs item each. Yjs merges
 * neighboring deleted items, so a scan passes few items; each pass costs one binary search of
 * the step's deletions and one read of the follow index.
 */
function characterBefore(
  text: Y.Text,
  item: Y.Item,
  /** Whether a deleted character shows nowhere and stays deleted: the text skips it. */
  passed: (identity: Identity, left: Y.Item) => boolean = () => false
): Identity | null {
  for (let left = item.left; left; left = left.left) {
    if (left.content instanceof Y.ContentFormat || left.length === 0) continue;
    const identity = itemIdentity(text, left, left.length - 1);
    if (!passed(identity, left)) return identity;
  }
  return null;
}

type Run = { readonly client: number; readonly clock: number; readonly length: number };

/** The runs of a delete set by client, each list sorted by clock, for `inRuns`. */
function runsByClient(runs: readonly Run[]): Map<number, Run[]> {
  const index = new Map<number, Run[]>();
  for (const run of runs) {
    const list = index.get(run.client);
    if (list) list.push(run);
    else index.set(run.client, [run]);
  }
  // Sorted and merged, so the runs of one client do not overlap and a binary search finds any
  // ID that one of them holds.
  for (const [client, list] of index) {
    list.sort((a, b) => a.clock - b.clock);
    const merged: Run[] = [];
    for (const run of list) {
      const last = merged.at(-1);
      if (last && run.clock <= last.clock + last.length) {
        const end = Math.max(last.clock + last.length, run.clock + run.length);
        merged[merged.length - 1] = { client, clock: last.clock, length: end - last.clock };
      } else merged.push(run);
    }
    index.set(client, merged);
  }
  return index;
}

/** Whether a run of `index` holds the ID `client:clock`: a binary search by clock. */
function inRuns(
  index: ReadonlyMap<number, readonly Run[]>,
  client: number,
  clock: number
): boolean {
  const list = index.get(client);
  if (!list) return false;
  let low = 0;
  let high = list.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const run = list[middle]!;
    if (clock < run.clock) high = middle - 1;
    else if (clock >= run.clock + run.length) low = middle + 1;
    else return true;
  }
  return false;
}

/** The paragraph record whose shared text holds `item`, or null. */
function paragraphRecordOf(nodes: Y.Map<Y.Map<unknown>>, item: Y.Item): Y.Map<unknown> | null {
  const text = item.parent;
  if (!(text instanceof Y.Text) || fieldOf(text) !== INLINE_FIELD) return null;
  const record = holderItem(text)?.parent;
  return record instanceof Y.Map && (holderItem(record)?.parent as unknown) === nodes
    ? record
    : null;
}

/**
 * The items of `step` that its undo keeps, or null for none.
 *
 * An undo of a split joins the paragraph it listed back into the paragraph it split. When a
 * participant deleted that paragraph meanwhile, the moved text would go back into a deleted
 * paragraph and show nowhere. So the undo keeps a paragraph the step listed, with its listing
 * entry, its record fields, and some of its copies. Text the step typed still goes.
 *
 * | Rule       | Applies when                                    | Keeps                    |
 * | ---------- | ----------------------------------------------- | ------------------------ |
 * | Whole step | another participant deleted every paragraph the | every copy, except text  |
 * |            | step deleted text in                            | a relisted paragraph     |
 * |            |                                                 | shows again              |
 * | Per copy   | the step deleted no paragraph itself, and       | that copy                |
 * |            | another participant deleted the paragraph each  |                          |
 * |            | copied character came from                      |                          |
 *
 * The per-copy rule keeps a copy only when its text would show nowhere else after the undo:
 * no other paragraph shows it or the text it stood after, and the paragraph where it was first
 * typed is not listed. A copy names the character it copies by identity, also through a second
 * split's copy of a copy, so the source paragraph comes from the step's own deletions. Copies
 * of a live paragraph's text go, and the undo puts that text back there. Example: one step
 * splits `First part. Second part.` before `Second` and again before `part.`; a peer deletes
 * the first paragraph. The undo keeps `Second ` and `part.`.
 */
export function undoKeeps(
  doc: Y.Doc,
  nodes: Y.Map<Y.Map<unknown>>,
  step: unknown,
  /** The listed paragraphs that hold a character, in its first place or as a copy. */
  holdersOf: (identity: Identity) => readonly string[] = () => [],
  /** Whether a parent lists the paragraph. */
  isListed: (id: string) => boolean = () => false
): ((item: Y.Item) => boolean) | null {
  const insertions = runsByClient(
    deleteSetRuns((step as { insertions?: unknown } | undefined)?.insertions)
  );
  // The step's own deletion of the record, when no later write replaced it: the undo takes it
  // back.
  const insertedByStep = ({ client, clock }: Y.ID): boolean => inRuns(insertions, client, clock);
  const deletedByStep = (record: Y.Map<unknown>): boolean => {
    const holder = record._map.get(NODE_DELETED_FIELD);
    return !!holder && !holder.deleted && insertedByStep(holder.id);
  };
  // A paragraph this replica deleted itself, as a cut whose copy the step pasted: its own
  // earlier step, which its own undo takes back after this one. Only another participant's
  // deletion leaves the text to show nowhere.
  const deletedHere = (record: Y.Map<unknown>): boolean => {
    const holder = record._map.get(NODE_DELETED_FIELD);
    return !!holder && !holder.deleted && holder.id.client === doc.clientID;
  };
  // Every paragraph the step deleted text in, also text it wrote itself.
  const touched = new Set<Y.Map<unknown>>();
  // The deleted text of the paragraphs the step deleted.
  const restored: { readonly text: Y.Text; readonly item: Y.Item }[] = [];
  // The paragraph the step took each character from, by the character's identity; null when
  // it took that character from two paragraphs.
  const takenFrom = new Map<Identity, Y.Map<unknown> | null>();
  // The character right before each one there, or null at the paragraph's start.
  const takenAfter = new Map<Identity, Identity | null>();
  const stepDeletions = deleteSetRuns((step as { deletions?: unknown } | undefined)?.deletions);
  // A character deleted before the step, as an undo of a peer's typing leaves the text it
  // wrote again, stays deleted after this undo, and shows nowhere when no paragraph holds it.
  const deletionIndex = runsByClient(stepDeletions);
  const passed = (identity: Identity, left: Y.Item): boolean =>
    left.deleted &&
    !inRuns(deletionIndex, left.id.client, left.id.clock + left.length - 1) &&
    holdersOf(identity).length === 0;
  let removesListing = false;
  for (const run of stepDeletions) {
    const runEnd = run.clock + run.length;
    for (let clock = run.clock; clock < runEnd;) {
      const item = structAt(doc, { client: run.client, clock });
      if (!item) break;
      const from = clock;
      clock = item.id.clock + item.length;
      // A listing entry the step removed: the step deleted a paragraph, also when a peer's
      // concurrent join wrote that paragraph's deleted flag last.
      if (item.parent instanceof Y.Array && fieldOf(item.parent) === NODE_CHILDREN_FIELD) {
        removesListing = true;
      }
      const record = paragraphRecordOf(nodes, item);
      if (!record) continue;
      touched.add(record);
      // Text the step wrote and took away again, as a second split of the paragraph the
      // first one created does, names no paragraph for each copy: the undo puts none of it
      // back. That paragraph still counts below, as its text shows nowhere after the undo.
      const last = Math.min(clock, runEnd) - 1;
      if (
        insertedByStep(Y.createID(run.client, from)) &&
        insertedByStep(Y.createID(run.client, last))
      ) {
        continue;
      }
      const text = item.parent as Y.Text;
      for (let offset = 0; offset < item.length; offset += 1) {
        const identity = itemIdentity(text, item, offset);
        const known = takenFrom.get(identity);
        takenFrom.set(identity, known === undefined || known === record ? record : null);
        takenAfter.set(
          identity,
          offset > 0 ? itemIdentity(text, item, offset - 1) : characterBefore(text, item, passed)
        );
      }
      if (deletedByStep(record)) restored.push({ text, item });
    }
  }
  // Every paragraph the step deleted text in is deleted, and not all by the step itself.
  const allSourcesGone =
    touched.size > 0 &&
    [...touched].every((record) => nodeRecordTombstoned(record)) &&
    ![...touched].every((record) => deletedByStep(record) || deletedHere(record));
  const marks = textMarksOf(doc);
  const isCopy = (item: Y.Item): boolean =>
    marks.origin('move', item.id.client, item.id.clock) !== null;
  // The identities of the characters the step deleted from paragraphs the undo lists again.
  const back = new Set<Identity>();
  for (const { text, item } of restored) {
    for (let offset = 0; offset < item.length; offset += 1) {
      back.add(itemIdentity(text, item, offset));
    }
  }
  const shownAgain = (item: Y.Item): boolean => {
    const text = item.parent as Y.Text;
    for (let offset = 0; offset < item.length; offset += 1) {
      if (!back.has(itemIdentity(text, item, offset))) return false;
    }
    return back.size > 0;
  };
  // The per-copy rule, read once before the undo changes anything, by character ID. The text
  // would show nowhere when no other paragraph shows it and none shows the character it stood
  // after: a peer's join copies the text it deletes, and text put back after that text
  // follows it there.
  const keptBySource = new Set<string>();
  const deletions = textDeletionsOf(doc);
  // Whether the text the step took a character with, read back to its first character, stood
  // right after a character another paragraph shows: the character put back follows it there.
  // The characters between can be copies the step deleted again, which show nowhere, or text
  // the step took too, which counts only when a paragraph the step did not list shows it, as
  // a peer's join does. So the nearest one alone does not tell. Each answer is kept, per
  // paragraph.
  const listed = listedBy(doc, nodes, step);
  const stepListed = new Set<string>([...listed.values()].flatMap((ids) => [...ids]));
  const follows = new Map<string, boolean>();
  const followsShownText = (identity: Identity, id: string): boolean => {
    const source = takenFrom.get(identity);
    const path: string[] = [];
    let found = false;
    for (let at: Identity | null | undefined = identity; at;) {
      const known = follows.get(`${id} ${at}`);
      if (known !== undefined) {
        found = known;
        break;
      }
      path.push(`${id} ${at}`);
      // The path stays inside one step's deletions: it cannot be longer than they are.
      if (path.length > takenAfter.size) break;
      const before = takenAfter.get(at);
      if (!before) break;
      const holders = holdersOf(before);
      if (takenFrom.get(before) !== source) {
        found = holders.length > 0;
        break;
      }
      if (holders.some((holder) => !stepListed.has(holder))) {
        found = true;
        break;
      }
      at = before;
    }
    for (const key of path) follows.set(key, found);
    return found;
  };
  const shownInFirstParagraph = (at: { client: number; clock: number }, id: string): boolean => {
    const first = structAt(doc, at);
    const record = first ? paragraphRecordOf(nodes, first) : null;
    const paragraph = record ? holderItem(record)?.parentSub : null;
    return (
      !!record &&
      !!paragraph &&
      paragraph !== id &&
      !nodeRecordTombstoned(record) &&
      isListed(paragraph)
    );
  };
  // A step that deletes paragraphs itself, as a paste over a selection does, has its undo
  // list them again, and a peer's concurrent edit there can show the text again: the rule
  // for the whole step decides it.
  const deletesParagraphs = removesListing || [...touched].some(deletedByStep);
  const noteSourceGone = (id: string, item: Y.Item): void => {
    if (deletesParagraphs || !insertedByStep(item.id) || takenFrom.size === 0 || !isCopy(item)) {
      return;
    }
    const text = item.parent as Y.Text;
    for (let offset = 0; offset < item.length; offset += 1) {
      const identity = itemIdentity(text, item, offset);
      const source = takenFrom.get(identity);
      if (!source || !nodeRecordTombstoned(source) || deletedByStep(source)) return;
      if (deletedHere(source)) return;
      if (holdersOf(identity).some((holder) => holder !== id)) return;
      // A character a participant deleted shows nowhere, kept or not.
      const parsed = parseClientClock(identity);
      if (!parsed || deletions.isDeleted(parsed.client, parsed.clock)) return;
      // A character whose first paragraph is live and listed shows there again once no copy
      // shows it, as when an Enter moved that paragraph's text and a later step split the
      // new paragraph.
      if (shownInFirstParagraph(parsed, id)) return;
      // Put back after a character that shows elsewhere, as one a peer's join copied, the
      // text follows it there (`paragraph-text-follow.ts`).
      if (followsShownText(identity, id)) return;
    }
    for (let offset = 0; offset < item.length; offset += 1) {
      keptBySource.add(`${item.id.client}:${item.id.clock + offset}`);
    }
  };
  const isKeptCopy = (item: Y.Item): boolean => {
    if (!isCopy(item)) return false;
    if (allSourcesGone && !shownAgain(item)) return true;
    for (let offset = 0; offset < item.length; offset += 1) {
      if (!keptBySource.has(`${item.id.client}:${item.id.clock + offset}`)) return false;
    }
    return item.length > 0;
  };
  const keptIds = new Set<string>();
  const keptTexts = new Set<unknown>();
  for (const ids of listed.values()) {
    for (const id of ids) {
      const text = nodes.get(id)?.get(INLINE_FIELD);
      if (!(text instanceof Y.Text)) continue;
      for (let item = firstItem(text); item; item = item.right) {
        if (!item.deleted) noteSourceGone(id, item);
      }
      for (let item = firstItem(text); item; item = item.right) {
        if (item.deleted || !isKeptCopy(item)) continue;
        keptIds.add(id);
        keptTexts.add(text);
        break;
      }
    }
  }
  if (keptIds.size === 0) return null;
  // A kept paragraph keeps its record fields too: its split points still place it.
  const keptRecords = new Set<unknown>([...keptIds].map((id) => nodes.get(id)));
  return (item) => {
    const parent = item.parent as unknown;
    if (keptTexts.has(parent)) return isKeptCopy(item);
    if (keptRecords.has(parent)) return true;
    if (!(parent instanceof Y.Array) || fieldOf(parent) !== NODE_CHILDREN_FIELD) return false;
    const listed = item.content.getContent();
    return listed.length > 0 && listed.every((id) => keptIds.has(id as string));
  };
}
