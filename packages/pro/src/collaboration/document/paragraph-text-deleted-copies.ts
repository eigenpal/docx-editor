/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where text left in a joined paragraph shows when every character beside it is deleted.
 *
 * A join copies the characters of a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) into
 * the one before it. Text a peer typed or joined in at the same time follows the copy of a
 * character it stood beside. When a participant also deleted those characters, their copies
 * show nowhere, but each one still has a place in the paragraph that the join wrote it to. The
 * text shows at that place: after the nearest character that still shows in front of it.
 *
 * Only a character a participant deleted as text counts (`paragraph-text-deletions.ts`). An
 * undo of a join deletes the copies too, and then the text stays where it was.
 */
import * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { deletedIdentity, offeredIdentity, type Identity } from './paragraph-text-identity.ts';
import { textMarksOf, type TextMarks } from './paragraph-text-marks.ts';
import { structAt, type ItemId } from './yjs-items.ts';

/** How many clocks one search visits, in all the paragraphs it reads. */
const MAX_VISITED = 8192;

/** How many joins in a row a search follows. */
const MAX_JOINS = 8;

/** A place beside a character, or at the start of `target` when nothing shows there. */
export interface DeletedCopyPlace {
  readonly identity: Identity;
  readonly before: boolean;
  readonly target: LogicalId;
  readonly atStart?: true;
}

/** What the searches read of the document. */
export interface DeletedCopyReads {
  readonly textOf: (paragraphId: LogicalId) => Y.Text | null;
  readonly isDeleted: (paragraphId: LogicalId) => boolean;
  readonly shownCopy: (identity: Identity) => LogicalId | null;
  /** The paragraph whose text holds an item, deleted or not. */
  readonly paragraphOf: (item: Identity) => LogicalId | null;
  /** Whether `copy`, an item of `target`, came there with a split of `source`. */
  readonly isSplitOff: (source: LogicalId, target: LogicalId, copy: ItemId) => boolean;
}

/** One search: what it may still visit, and the paragraphs it read. */
interface Search {
  left: number;
  readonly marks: TextMarks;
  readonly read: Set<LogicalId>;
  /** The paragraph that holds the text. */
  readonly source: LogicalId;
  /** The client that wrote the text. */
  readonly author: number;
}

/** Finds the places, and keeps which sources to place again when what they read changes. */
export class DeletedCopies {
  /** The sources that searched, by each paragraph a search read. */
  private readonly readers = new Map<LogicalId, Set<LogicalId>>();
  /** The paragraphs the searches of a source read. */
  private readonly readBy = new Map<LogicalId, Set<LogicalId>>();
  /** The authors whose text in a source has no place: a search of the whole text found none. */
  private readonly without = new Map<LogicalId, Set<number>>();
  /** The copies the last searches could find (`TextMarks.copies`). */
  private copies = -1;

  constructor(private readonly document: DeletedCopyReads) {}

  /** A source is placed again: what its searches read counts no longer. */
  forget(source: LogicalId): void {
    this.without.delete(source);
    for (const paragraph of this.readBy.get(source) ?? []) {
      const readers = this.readers.get(paragraph);
      readers?.delete(source);
      if (!readers?.size) this.readers.delete(paragraph);
    }
    this.readBy.delete(source);
  }

  clear(): void {
    this.without.clear();
    this.readers.clear();
    this.readBy.clear();
  }

  /** The sources to place again after a change of one paragraph, or of any copy. */
  sourcesReading(paragraph: LogicalId): Iterable<LogicalId> {
    if (this.readBy.size === 0) return [];
    const doc = this.document.textOf(paragraph)?.doc;
    // A copy can arrive together with its deletion, and then no character came or went.
    if (doc && textMarksOf(doc).copies !== this.copies) return [...this.readBy.keys()];
    return this.readers.get(paragraph) ?? [];
  }

  /** The place for the text of a deleted source that starts at `item`. */
  placeOf(source: LogicalId, item: Identity): DeletedCopyPlace | undefined {
    const doc = this.document.textOf(source)?.doc;
    const at = parseClientClock(item);
    if (!doc || !at) return undefined;
    const marks = textMarksOf(doc);
    const author = firstWriteOf(doc, marks, at).client;
    if (this.without.get(source)?.has(author)) return undefined;
    this.copies = marks.copies;
    const search: Search = {
      left: MAX_VISITED,
      marks,
      read: new Set([source]),
      source,
      author,
    };
    const place = this.followCopies(doc, source, at, search, 0);
    if (!place && search.left > 0)
      this.without.set(source, (this.without.get(source) ?? new Set()).add(author));
    const read = this.readBy.get(source) ?? new Set();
    this.readBy.set(source, read);
    for (const paragraph of search.read) {
      read.add(paragraph);
      const readers = this.readers.get(paragraph) ?? new Set();
      readers.add(source);
      this.readers.set(paragraph, readers);
    }
    return place;
  }

  /** Follow the nearest deleted character beside `at`, in a deleted paragraph, to its copy. */
  private followCopies(
    doc: Y.Doc,
    paragraph: LogicalId,
    at: ItemId,
    search: Search,
    depth: number
  ): DeletedCopyPlace | undefined {
    for (const { item, clock, before } of beside(doc, at, search)) {
      const identity = offeredIdentity(search.marks, item, clock);
      if (identity === null) continue;
      // Behind the first join, a character can show where a later join took it.
      const shown = depth > 0 ? this.document.shownCopy(identity) : null;
      if (shown !== null && shown !== paragraph) return { identity, before, target: shown };
      const place = this.atCopyOf(doc, paragraph, { identity, before }, search, depth);
      if (place) return place;
    }
    return undefined;
  }

  /** The place of a deleted copy of `identity` in another paragraph, a live one first. */
  private atCopyOf(
    doc: Y.Doc,
    paragraph: LogicalId,
    { identity, before }: { readonly identity: Identity; readonly before: boolean },
    search: Search,
    depth: number
  ): DeletedCopyPlace | undefined {
    const id = parseClientClock(identity);
    const shown = this.document.shownCopy(identity);
    // A character that shows nowhere and was not deleted as text went with its paragraph.
    if (!id || (shown === null && !textDeletionsOf(doc).isDeleted(id.client, id.clock)))
      return undefined;
    const copies = search.marks.copiesOf(id).map((copy) => ({
      copy,
      target: this.document.paragraphOf(`${copy.client}:${copy.clock}`),
    }));
    // An undo of the join, or a split, put the character back in this paragraph. A copy it
    // took away counts only when it was written after that.
    const back = copies.filter(({ target }) => target === paragraph);
    const found: { target: LogicalId; copy: ItemId; live: boolean }[] = [];
    for (const { copy, target } of copies) {
      if (target === null || search.read.has(target)) continue;
      // Who wrote the text and the copy saw both, and left the text where it is: a split, as by
      // a paste with more lines. Only a join by someone who did not see the text takes it along.
      if (depth === 0 && copy.client === search.author) continue;
      const tookAway = back.some(
        ({ copy: { client, clock } }) => client !== copy.client || clock > copy.clock
      );
      if (tookAway && structAt(doc, copy)?.deleted !== false) continue;
      if (this.document.isSplitOff(paragraph, target, copy)) continue;
      found.push({ target, copy, live: !this.document.isDeleted(target) });
    }
    // The character itself can show there: deleted ones stood between it and the text.
    if (shown !== null && found.some(({ target }) => target === shown))
      return { identity, before, target: shown };
    // Of two copies, the later one of the same participant is where the character went last.
    found.sort(
      (a, b) =>
        Number(b.live) - Number(a.live) ||
        a.copy.client - b.copy.client ||
        b.copy.clock - a.copy.clock
    );
    for (const { target, copy, live } of found) {
      search.read.add(target);
      if (live) return this.nearestShown(doc, target, copy, search);
      const place =
        depth < MAX_JOINS ? this.followCopies(doc, target, copy, search, depth + 1) : undefined;
      if (place) return place;
    }
    return undefined;
  }

  /** The nearest character that shows beside an item of a live paragraph, without a node between. */
  private nearestShown(
    doc: Y.Doc,
    target: LogicalId,
    at: ItemId,
    search: Search
  ): DeletedCopyPlace {
    let past: DeletedCopyPlace | undefined;
    const nodes = new Set<boolean>();
    // What was typed in a copy of the text that is searching goes where that text goes.
    const isOwn = (original: Identity): boolean => {
      const id = parseClientClock(original);
      return (
        id !== null &&
        this.document.paragraphOf(original) === search.source &&
        !textDeletionsOf(doc).isDeleted(id.client, id.clock)
      );
    };
    const writtenBehind = laterTextAt(doc, search.marks, at, isOwn);
    for (const { item, clock, before } of beside(doc, at, search)) {
      if (item.deleted) continue;
      // What the same participant wrote later, where the deleted character stood, goes behind it.
      if (!before && writtenBehind({ client: item.id.client, clock })) continue;
      if (item.content instanceof Y.ContentEmbed) nodes.add(before);
      const identity = offeredIdentity(search.marks, item, clock);
      const id = identity === null ? null : parseClientClock(identity);
      if (!id || textDeletionsOf(doc).isDeleted(id.client, id.clock)) continue;
      if ((this.document.shownCopy(identity!) ?? target) !== target) continue;
      const place = { identity: identity!, before, target };
      if (!nodes.has(before)) return place;
      past ??= place;
    }
    // No character names the place behind a tab at the end, and no character stands behind it.
    const atEnd = past && !past.before && !nodes.has(true);
    if (past && !atEnd) return past;
    const identity = deletedIdentity(search.marks, at.client, at.clock);
    return { identity, before: false, target, ...(nodes.has(false) ? {} : { atStart: true }) };
  }
}

/**
 * Whether a character belongs to what the participant who deleted `at` wrote there later: they
 * wrote it themselves, or another participant typed it behind such a character. Text typed
 * behind a deleted copy of a character that `isOwn` accepts counts too.
 */
function laterTextAt(
  doc: Y.Doc,
  marks: TextMarks,
  at: ItemId,
  isOwn: (original: Identity) => boolean
): (character: ItemId) => boolean {
  const known = new Map<string, boolean>();
  return (character) => {
    const passed: string[] = [];
    let later = false;
    // Behind deleted text that is no copy of other text, only a copy of own text counts: that
    // text is gone, and names no place. A deleted format says no more, and cannot be told apart.
    let gone = false;
    for (let next: ItemId | null = character; next && passed.length < MAX_PARTS;) {
      const item = structAt(doc, next);
      if (!item) break;
      const isCopy = marks.origin('move', next.client, next.clock) !== null;
      // Shown text in front of it still names one.
      gone = item.deleted && (gone || !isCopy);
      const written = gone ? null : firstWriteOf(doc, marks, next);
      if (written?.client === at.client) {
        later = written.clock > at.clock;
        break;
      }
      // Garbage collection joins deleted items on some replicas, so each of their clocks counts.
      const first: number = item.deleted ? next.clock : item.id.clock;
      const key = `${gone ? '-' : ''}${next.client}:${first}`;
      const before = known.get(key);
      if (before !== undefined) {
        later = before;
        break;
      }
      passed.push(key);
      const original =
        isCopy && item.deleted ? deletedIdentity(marks, next.client, next.clock) : null;
      if (original !== null && isOwn(original)) {
        later = true;
        break;
      }
      next = first > item.id.clock ? { client: next.client, clock: first - 1 } : item.origin;
    }
    for (const key of passed) known.set(key, later);
    return later;
  };
}

/** How often one text can be undone and restored before the search for its first write stops. */
const MAX_RESTORES = 64;

/** How many parts of one restored text are read to find where it starts. */
const MAX_PARTS = 1_000;

/**
 * The first write of what an item holds: an undo writes its original again, and says nothing new
 * of who wrote it, or when. Typed text names its first write. A copy that a join wrote names the
 * character it copies, so its first write is the item that the undo put it back in front of.
 */
export function firstWriteOf(doc: Y.Doc, marks: TextMarks, item: ItemId): ItemId {
  let at = item;
  for (let step = 0; step < MAX_RESTORES; step += 1) {
    const { client, clock } = at;
    const isPutBack =
      marks.origin('restore', client, clock) !== null ||
      marks.origin('replace', client, clock) !== null;
    if (!isPutBack) return at;
    const identity = deletedIdentity(marks, client, clock);
    const original = parseClientClock(identity)!;
    const back = structAt(doc, at);
    const earlier = back?.rightOrigin;
    if (!back || !earlier || marks.origin('move', client, clock) === null) return original;
    const offset = Math.max(0, clock - putBackFrom(doc, back));
    const first = { client: earlier.client, clock: earlier.clock + offset };
    if (deletedIdentity(marks, first.client, first.clock) !== identity) return original;
    at = first;
  }
  return at;
}

/**
 * The first clock of what one undo put back with `item`. A later edit inside it splits it, and
 * each part keeps the right origin of the whole.
 */
function putBackFrom(doc: Y.Doc, item: Y.Item): number {
  const { client } = item.id;
  const names = (id: Y.ID | null, other: Y.ID | null): boolean =>
    id !== null && other !== null && id.client === other.client && id.clock === other.clock;
  let first = item;
  for (let step = 0; step < MAX_PARTS; step += 1) {
    const { clock } = first.id;
    if (first.origin?.client !== client || first.origin.clock !== clock - 1) break;
    const before = structAt(doc, { client, clock: clock - 1 });
    if (!before || !names(before.rightOrigin, item.rightOrigin)) break;
    first = before;
  }
  return first.id.clock;
}

/** The clocks beside one, nearest first: all those in front of it, and then those behind it. */
function* beside(
  doc: Y.Doc,
  at: ItemId,
  search: Search
): Generator<{ readonly item: Y.Item; readonly clock: number; readonly before: boolean }> {
  const start = structAt(doc, at);
  for (const before of [false, true]) {
    const step = before ? 1 : -1;
    let clock = at.clock + step;
    for (let item = start; item;) {
      for (; clock >= item.id.clock && clock < item.id.clock + item.length; clock += step) {
        if (search.left <= 0) return;
        search.left -= 1;
        yield { item, clock, before };
      }
      item = before ? item.right : item.left;
      if (item) clock = before ? item.id.clock : item.id.clock + item.length - 1;
    }
  }
}
