/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where text typed in a joined paragraph shows when nothing it was typed after shows.
 *
 * A join copies the characters of a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) and
 * moves its other content: a tab (`w:tab`, §17.3.3.32), a break (`w:br`, CT_Br, §17.3.3.1), a
 * picture, or a field character. A moved node leaves only a deleted item, which no copy names.
 * So text a peer typed beside one at the same time looks here for the nearest character that
 * has a copy, and counts the nodes it passes, so it shows on the same side of them.
 *
 * A deleted character and a moved node look alike once a replica collected garbage. Shared
 * deletion records tell them apart on every replica.
 */
import * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import type { IdentityRun } from './paragraph-identity-index.ts';
import {
  isCopyAt,
  itemIdentity,
  offeredIdentity,
  type Identity,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import { firstItem, structAt, type ItemId } from './yjs-items.ts';

/** A character that shows elsewhere, and how many nodes stand between it and the item. */
export interface NeighborAnchor extends FollowAnchor {
  readonly past?: number;
}

/**
 * Whether a deleted identity that shows nowhere can be a node a join moved away: no
 * participant recorded its deletion, as for a deleted character. Garbage collection removes
 * what the item held, so nothing else tells a node from a character.
 */
export function movedNode(doc: Y.Doc, identity: Identity): boolean {
  const id = parseClientClock(identity);
  return id !== null && !textDeletionsOf(doc).isDeleted(id.client, id.clock);
}

/**
 * How many nodes a participant deleted between an item and the next one that stands beside it.
 * Nothing tells such a node from a character that was typed and deleted there.
 */
export function deletedNodesBeside(text: Y.Text, itemId: string, before: boolean): number {
  const id = parseClientClock(itemId);
  const item = id && text.doc ? structAt(text.doc, id) : null;
  if (!id || !item) return 0;
  // Inside an insert, the next character stands right beside this one.
  if (before ? id.clock > item.id.clock : id.clock < item.id.clock + item.length - 1) return 0;
  const marks = marksOfText(text);
  const deletions = textDeletionsOf(text.doc!);
  let count = 0;
  for (let next = before ? item.left : item.right; next; next = before ? next.left : next.right) {
    if (!next.deleted) {
      if (next.countable) break;
      continue;
    }
    const { client, clock: start } = next.id;
    for (let clock = start; clock < start + next.length; clock += 1) {
      const own = offeredIdentity(marks, next, clock) === `${client}:${clock}`;
      if (own && deletions.isDeleted(client, clock)) count += 1;
    }
  }
  return count;
}

/** Add a character a search read, as part of the last run when it continues it. */
function addRead(reads: IdentityRun[], identity: Identity): void {
  const id = parseClientClock(identity);
  if (!id) return;
  const { client, clock } = id;
  const last = reads[reads.length - 1];
  const joins = last?.client === client && last.kind === 'original';
  if (joins && last.end === clock) reads[reads.length - 1] = { ...last, end: clock + 1 };
  else if (joins && last.start === clock + 1) reads[reads.length - 1] = { ...last, start: clock };
  else reads.push({ client, start: clock, end: clock + 1, kind: 'original' });
}

/** How many characters on each side the search reads. */
const MAX_NEIGHBORS = 4096;

/** How many it reads first: most typing has a shown character near it. */
const NEAR_NEIGHBORS = 64;

const holds = (item: Y.Item, id: ItemId | null): boolean =>
  id !== null &&
  id.client === item.id.client &&
  id.clock >= item.id.clock &&
  id.clock < item.id.clock + item.length;

/**
 * Visit the characters beside an item, nearest first, the ones in front of it first, until
 * `visit` returns true. Return the character it stopped at.
 */
function findNeighbor(
  text: Y.Text,
  itemId: string,
  visit: (neighbor: NeighborAnchor) => boolean,
  putBack: () => ReadonlySet<Identity>,
  most = MAX_NEIGHBORS
): NeighborAnchor | undefined {
  const id = parseClientClock(itemId);
  const start = id && text.doc ? structAt(text.doc, id) : null;
  if (!start || !id) return undefined;
  const marks = marksOfText(text);
  for (const before of [false, true]) {
    let left = most;
    let past = 0;
    const typed: Y.Item[] = [start];
    let clock = before ? id.clock + 1 : id.clock - 1;
    for (let item: Y.Item | null = start; item && left > 0;) {
      const beside = before ? item.origin : item.rightOrigin;
      const later = item !== start && typed.some((other) => holds(other, beside));
      if (later) typed.push(item);
      const end = item.id.clock + item.length;
      for (; clock >= item.id.clock && clock < end && left > 0; clock += before ? 1 : -1) {
        left -= 1;
        const identity = offeredIdentity(marks, item, clock);
        if (identity === null) continue;
        const neighbor = { identity, before, ...(past ? { past } : {}) };
        if (visit(neighbor)) return neighbor;
        if (!item.deleted || later || item === start || !movedNode(text.doc!, identity)) continue;
        if (!putBack().has(identity)) past += 1;
      }
      item = before ? item.right : item.left;
      if (item) clock = before ? item.id.clock : item.id.clock + item.length - 1;
    }
  }
  return undefined;
}

/**
 * The characters an undo or redo put back in a text. The step withdraws the record of their
 * deletion, so the item it replaced has none, like a node a join moved.
 */
function identitiesPutBack(text: Y.Text): ReadonlySet<Identity> {
  const marks = marksOfText(text);
  const putBack = new Set<Identity>();
  for (let item = firstItem(text); item; item = item.right) {
    const { client, clock } = item.id;
    if (!marks.maybeMarked('restore', client, clock, clock + item.length)) continue;
    for (let offset = 0; offset < item.length; offset += 1) {
      if (marks.origin('restore', client, clock + offset))
        putBack.add(itemIdentity(text, item, offset));
    }
  }
  return putBack;
}

function identitiesHeld(text: Y.Text): ReadonlySet<Identity> {
  const held = new Set<Identity>();
  for (let item = firstItem(text); item; item = item.right) {
    for (let offset = 0; offset < item.length; offset += 1)
      held.add(itemIdentity(text, item, offset));
  }
  return held;
}

/** What the searches in one read of a source share, so each text is read once for all. */
interface SplitParts {
  /** The identities the source holds. */
  held?: ReadonlySet<Identity>;
  /** The characters an undo or redo put back in the source (`identitiesPutBack`). */
  putBack?: ReadonlySet<Identity>;
  /** Where each character of a target stands first. */
  readonly positions: Map<LogicalId, ReadonlyMap<Identity, number>>;
  /** Whether the copies an item holds came with a split (`isSplitOff`). */
  readonly splitOff: Map<Y.Item, boolean>;
  /** The last answer. The rest of the same item has the same one. */
  last?: { readonly target: LogicalId; readonly at: number; readonly splitOff: boolean };
}

const newSplitParts = (): SplitParts => ({ positions: new Map(), splitOff: new Map() });

/** Where the characters of one text that show elsewhere stand, counted from its start. */
interface ShownPlaces {
  readonly starts: ReadonlyMap<Y.Item, number>;
  readonly shown: readonly number[];
}

/** Whether a search from `itemId` reaches one of the characters in `places`. */
function reaches(places: ShownPlaces, text: Y.Text, itemId: string): boolean {
  if (places.shown.length === 0) return false;
  const id = parseClientClock(itemId);
  const item = id && text.doc ? structAt(text.doc, id) : null;
  const start = item ? places.starts.get(item) : undefined;
  if (!id || !item || start === undefined) return true;
  const at = start + id.clock - item.id.clock;
  return places.shown.some((place) => Math.abs(place - at) <= MAX_NEIGHBORS);
}

/** What the searches read of the document. */
export interface NeighborReads {
  readonly textOf: (paragraphId: LogicalId) => Y.Text | null;
  readonly shownCopy: (identity: Identity) => LogicalId | null;
  readonly identitiesOf: (paragraphId: LogicalId, text: Y.Text) => TextIdentities;
  readonly holdsCopyIn: (client: number, start: number, end: number) => boolean;
}

/**
 * Finds where typed text of a deleted paragraph shows when none of its anchors shows. It keeps
 * the characters each search read, because a change to one of them can change the answer.
 */
export class ShownNeighbors {
  private readonly found = new Map<LogicalId, IdentityRun[]>();
  /** Set for a source once a search in it found nothing, so the next ones do not repeat it. */
  private readonly places = new Map<LogicalId, ShownPlaces>();
  private readonly parts = new Map<LogicalId, SplitParts>();

  constructor(private readonly document: NeighborReads) {}

  /** A read of a source starts. Copies elsewhere can have changed since the last one. */
  startPass(source: LogicalId): void {
    this.places.delete(source);
    this.parts.delete(source);
  }

  /** The nearest character beside typed text of a deleted source that shows elsewhere. */
  beside(
    source: LogicalId,
    identities: TextIdentities,
    position: number
  ): NeighborAnchor | undefined {
    if (isCopyAt(identities, position) && !identities.restored[position]) return undefined;
    const text = this.document.textOf(source);
    if (!text) return undefined;
    const reads = this.found.get(source) ?? [];
    this.found.set(source, reads);
    const itemId = identities.items[position]!;
    const visit = ({ identity }: NeighborAnchor): boolean => {
      addRead(reads, identity);
      return this.showsElsewhere(source, identity, text, reads);
    };
    const putBack = this.putBackIn(source, text);
    let places = this.places.get(source);
    if (!places) {
      const near = findNeighbor(text, itemId, visit, putBack, NEAR_NEIGHBORS);
      // Characters in front of the item come first, however far away the nearest one is.
      if (near && !near.before) return near;
      this.places.set(source, (places = this.placesIn(source, text, reads)));
    }
    return reaches(places, text, itemId) ? findNeighbor(text, itemId, visit, putBack) : undefined;
  }

  /** What the searches in one read of a source share. */
  private partsOf(source: LogicalId): SplitParts {
    let parts = this.parts.get(source);
    if (!parts) this.parts.set(source, (parts = newSplitParts()));
    return parts;
  }

  private putBackIn(source: LogicalId, text: Y.Text): () => ReadonlySet<Identity> {
    return () => (this.partsOf(source).putBack ??= identitiesPutBack(text));
  }

  /** Whether a character of a source shows in a paragraph that its text can go to. */
  private showsElsewhere(
    source: LogicalId,
    identity: Identity,
    text: Y.Text,
    reads: IdentityRun[]
  ): boolean {
    const target = this.document.shownCopy(identity);
    if (target === null || target === source) return false;
    return !this.isSplitOff(source, target, identity, text, reads);
  }

  /** Read a whole source once, for the searches after one that found nothing. */
  private placesIn(source: LogicalId, text: Y.Text, reads: IdentityRun[]): ShownPlaces {
    const marks = marksOfText(text);
    const starts = new Map<Y.Item, number>();
    const shown: number[] = [];
    let start = 0;
    for (let item = firstItem(text); item; item = item.right) {
      starts.set(item, start);
      for (let offset = 0; offset < item.length; offset += 1) {
        const identity = offeredIdentity(marks, item, item.id.clock + offset);
        if (identity === null) continue;
        addRead(reads, identity);
        if (this.showsElsewhere(source, identity, text, reads)) shown.push(start + offset);
      }
      start += item.length;
    }
    return { starts, shown };
  }

  /**
   * Whether `target` started as a part a split took out of `source`. A split writes its copies
   * into an empty paragraph, and a join adds them behind text the paragraph has. What was typed
   * in the part that stayed does not go to the part that left: the paragraph that stayed was
   * deleted on purpose.
   */
  private isSplitOff(
    source: LogicalId,
    target: LogicalId,
    identity: Identity,
    sourceText: Y.Text,
    reads: IdentityRun[]
  ): boolean {
    const text = this.document.textOf(target);
    if (!text?.doc) return false;
    const parts = this.partsOf(source);
    const held = this.document.identitiesOf(target, text);
    let positions = parts.positions.get(target);
    if (!positions) {
      const first = new Map<Identity, number>();
      held.ids.forEach((id, at) => {
        if (id !== null && !first.has(id)) first.set(id, at);
      });
      parts.positions.set(target, (positions = first));
    }
    const at = positions.get(identity);
    if (at === undefined) return false;
    const { last } = parts;
    if (last?.target === target && last.at === at - 1 && !held.starts[at]) {
      parts.last = { ...last, at };
      return last.splitOff;
    }
    const itemId = held.items[at]!;
    const item = structAt(text.doc, parseClientClock(itemId)!);
    if (!item) return false;
    let splitOff = parts.splitOff.get(item);
    if (splitOff === undefined) {
      const first = this.firstCopyBehind(text, itemId, reads);
      parts.held ??= identitiesHeld(sourceText);
      splitOff = first !== null && parts.held.has(first);
      parts.splitOff.set(item, splitOff);
    }
    parts.last = { target, at, splitOff };
    return splitOff;
  }

  /**
   * The first copy in the chain of characters an item was written behind, or null when the
   * paragraph had text in front of it. That text counts the same live, deleted, and moved
   * away, so later edits of it change nothing here.
   */
  private firstCopyBehind(text: Y.Text, itemId: string, reads: IdentityRun[]): Identity | null {
    const doc = text.doc;
    const marks = marksOfText(text);
    let id = parseClientClock(itemId);
    let first: Identity | null = null;
    while (id && doc) {
      const item = structAt(doc, id);
      if (!item) break;
      const { client, clock: start } = item.id;
      const end = id.clock + 1;
      if (marks.origin('move', client, start) ?? marks.origin('restore', client, start)) {
        first = itemIdentity(text, item, 0);
      } else {
        reads.push({ client, start, end, kind: 'original' });
        if (
          item.content instanceof Y.ContentString ||
          this.document.holdsCopyIn(client, start, end)
        )
          return null;
        if (item.deleted) {
          const deletions = textDeletionsOf(doc);
          for (let clock = start; clock < end; clock += 1)
            if (deletions.isDeleted(client, clock)) return null;
        }
      }
      id = item.origin;
    }
    return first;
  }

  /**
   * All the characters beside typed text of a deleted source, nearest first. None of them has a
   * shown copy, but one can show as text that follows another move.
   */
  around(source: LogicalId, identities: TextIdentities, position: number): NeighborAnchor[] {
    const found: NeighborAnchor[] = [];
    const text = this.document.textOf(source);
    if (text) {
      findNeighbor(
        text,
        identities.items[position]!,
        (neighbor) => {
          found.push(neighbor);
          return false;
        },
        this.putBackIn(source, text)
      );
    }
    return found;
  }

  /** Take the characters the searches in a source read since the last call. */
  reads(source: LogicalId): readonly IdentityRun[] {
    const reads = this.found.get(source) ?? [];
    this.found.delete(source);
    return reads;
  }
}
