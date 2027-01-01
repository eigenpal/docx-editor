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
 * picture, or a field character. Such a node is no character that typed text can follow.
 * So text a peer typed beside one at the same time looks here for the nearest character that
 * has a copy. The copy of a node names the item it was moved from, so the text shows on the
 * same side of the nodes beside that character (`paragraph-text-moved-nodes.ts`). When the
 * paragraph held no character with a copy, the text shows beside the nearest node that moved.
 */
import * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import type { IdentityRun } from './paragraph-identity-index.ts';
import {
  deletedIdentity,
  isCopyAt,
  itemIdentity,
  nodeIdentity,
  offeredIdentity,
  type Identity,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import { firstWriteOf } from './paragraph-text-deleted-copies.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { marksOfText, textMarksOf } from './paragraph-text-marks.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import { firstItem, structAt, type ItemId } from './yjs-items.ts';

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

/**
 * Visit the characters beside an item, nearest first, the ones in front of it first, until
 * `visit` returns true. Return the character it stopped at.
 */
function findNeighbor(
  text: Y.Text,
  itemId: string,
  visit: (neighbor: FollowAnchor) => boolean,
  most = MAX_NEIGHBORS
): FollowAnchor | undefined {
  const id = parseClientClock(itemId);
  const start = id && text.doc ? structAt(text.doc, id) : null;
  if (!start || !id) return undefined;
  const marks = marksOfText(text);
  for (const before of [false, true]) {
    let left = most;
    let clock = before ? id.clock + 1 : id.clock - 1;
    for (let item: Y.Item | null = start; item && left > 0;) {
      const end = item.id.clock + item.length;
      for (; clock >= item.id.clock && clock < end && left > 0; clock += before ? 1 : -1) {
        left -= 1;
        const identity = offeredIdentity(marks, item, clock);
        if (identity === null) continue;
        const neighbor = { identity, before };
        if (visit(neighbor)) return neighbor;
      }
      item = before ? item.right : item.left;
      if (item) clock = before ? item.id.clock : item.id.clock + item.length - 1;
    }
  }
  return undefined;
}

/** Where each identity a text holds stands first. */
function placesHeld(text: Y.Text): ReadonlyMap<Identity, number> {
  const held = new Map<Identity, number>();
  const marks = marksOfText(text);
  let place = 0;
  for (let item = firstItem(text); item; item = item.right) {
    for (let offset = 0; offset < item.length; offset += 1, place += 1) {
      const clock = item.id.clock + offset;
      const identity = deletedIdentity(marks, item.id.client, clock);
      if (!held.has(identity)) held.set(identity, place);
    }
  }
  return held;
}

/** The deleted characters and nodes of one text. */
interface DeletedPlaces {
  /** Where each stands last. */
  readonly last: ReadonlyMap<Identity, number>;
  /** Each client's from the first to the last: deletions one at a time leave many short runs. */
  readonly spans: readonly IdentityRun[];
}

function deletedPlacesIn(text: Y.Text): DeletedPlaces {
  const last = new Map<Identity, number>();
  const spans = new Map<number, IdentityRun>();
  const marks = marksOfText(text);
  let place = 0;
  for (let item = firstItem(text); item; item = item.right) {
    for (let offset = 0; item.deleted && offset < item.length; offset += 1) {
      const identity = deletedIdentity(marks, item.id.client, item.id.clock + offset);
      last.set(identity, place + offset);
      const { client, clock } = parseClientClock(identity)!;
      const { start = clock, end = clock } = spans.get(client) ?? {};
      if (clock < start || clock >= end)
        spans.set(client, {
          client,
          start: Math.min(start, clock),
          end: Math.max(end, clock + 1),
          kind: 'original',
        });
    }
    place += item.length;
  }
  return { last, spans: [...spans.values()] };
}

/** What the searches in one read of a source share, so each text is read once for all. */
interface SplitParts {
  /** Where each character of a target stands first. */
  readonly positions: Map<LogicalId, ReadonlyMap<Identity, number>>;
  /** Whether the copies an item holds came with a split (`isSplitOff`). */
  readonly splitOff: Map<Y.Item, boolean>;
  /** What stands behind each item, for the items of one chain (`firstCopyBehind`). */
  readonly behind: Map<Y.Item, FirstCopy>;
  /** The paragraph whose reads `lastNodeOf` noted for the source. */
  lastNodeFrom?: LogicalId;
  /** The last answer. The rest of the same item has the same one. */
  last?: { readonly target: LogicalId; readonly at: number; readonly splitOff: boolean };
}

const newSplitParts = (): SplitParts => ({
  positions: new Map(),
  splitOff: new Map(),
  behind: new Map(),
});

/** The first copy in a chain of items, `none` without one, or null behind other text. */
type FirstCopy = Identity | 'none' | null;

/** Where the characters of one text that show elsewhere stand, counted from its start. */
interface ShownPlaces {
  readonly starts: ReadonlyMap<Y.Item, number>;
  readonly shown: readonly { readonly place: number; readonly identity: Identity }[];
}

/**
 * What {@link findNeighbor} finds from `itemId`, read from `places`: the nearest shown
 * character in front of the item, or else the nearest one after it.
 */
function neighborIn(places: ShownPlaces, text: Y.Text, itemId: string): FollowAnchor | undefined {
  const { shown } = places;
  const id = parseClientClock(itemId);
  const item = id && text.doc ? structAt(text.doc, id) : null;
  const start = item ? places.starts.get(item) : undefined;
  if (shown.length === 0 || !id || !item || start === undefined) return undefined;
  const at = start + id.clock - item.id.clock;
  let low = 0;
  for (let high = shown.length; low < high;) {
    const middle = (low + high) >> 1;
    if (shown[middle]!.place < at) low = middle + 1;
    else high = middle;
  }
  const front = shown[low - 1];
  if (front && at - front.place <= MAX_NEIGHBORS)
    return { identity: front.identity, before: false };
  const behind = shown[low]?.place === at ? shown[low + 1] : shown[low];
  return behind && behind.place - at <= MAX_NEIGHBORS
    ? { identity: behind.identity, before: true }
    : undefined;
}

/** The last node of a removed paragraph that another paragraph shows, and what the search read. */
interface LastNode {
  readonly place: (FollowAnchor & { readonly target: LogicalId }) | undefined;
  readonly reads: readonly IdentityRun[];
  /** The live letters and nodes it rests on: every source that uses it waits on them. */
  readonly live: readonly LiveRead[];
}

/** A letter or node that a search read while it was live. */
interface LiveRead {
  readonly text: Y.Text;
  readonly id: string;
}

/** What the searches read of the document. */
export interface NeighborReads {
  readonly textOf: (paragraphId: LogicalId) => Y.Text | null;
  readonly shownCopy: (identity: Identity) => LogicalId | null;
  /** The paragraph that shows a node a move wrote again. */
  readonly shownNode: (identity: Identity) => LogicalId | null;
  /** The nodes in `runs` that moves wrote again. */
  readonly movedNodesIn: (runs: readonly IdentityRun[]) => Iterable<Identity>;
  readonly identitiesOf: (paragraphId: LogicalId, text: Y.Text) => TextIdentities;
  readonly holdsCopyIn: (client: number, start: number, end: number) => boolean;
}

/**
 * Finds where typed text of a deleted paragraph shows when none of its anchors shows. It keeps
 * the characters each search read, because a change to one of them can change the answer.
 */
export class ShownNeighbors {
  private readonly found = new Map<LogicalId, IdentityRun[]>();
  /** Set for a source once a near search in it found nothing, so the next ones use it. */
  private readonly places = new Map<LogicalId, ShownPlaces>();
  /** The moved nodes of a source, for its text that no shown character stands beside. */
  private readonly nodePlaces = new Map<LogicalId, ShownPlaces>();
  private readonly parts = new Map<LogicalId, SplitParts>();
  /** The answers of `lastNodeOf`, for every source that was joined behind the same paragraph. */
  private readonly lastNodes = new Map<LogicalId, LastNode>();
  /** Where the identities a text holds stand, until the text changes. */
  private held = new WeakMap<Y.Text, ReadonlyMap<Identity, number>>();
  /** As `held`, for what is deleted in a text. */
  private deletedPlaces = new WeakMap<Y.Text, DeletedPlaces>();
  /** The live letters and nodes an answer rests on, by text and clock, with their readers. */
  private readonly liveReads = new Map<Y.Text, Map<string, Set<LogicalId>>>();
  /** Takes the live reads of an answer that sources share, while it is searched for. */
  private sharedLive: LiveRead[] | null = null;

  constructor(private readonly document: NeighborReads) {}

  /** A read of a source starts. Copies elsewhere can have changed since the last one. */
  startPass(source: LogicalId): void {
    this.places.delete(source);
    this.nodePlaces.delete(source);
    // A search for deleted copies reads other paragraphs too (`cameWithSplit`).
    this.parts.clear();
  }

  /** Forget what the sources share: a paragraph or the document order can have changed. */
  startPlacing(): void {
    this.lastNodes.clear();
  }

  /** Take the sources that read content of `text` as live, when it is deleted now. */
  deletedIn(text: Y.Text): LogicalId[] {
    this.startPlacing();
    this.held.delete(text);
    this.deletedPlaces.delete(text);
    const sources: LogicalId[] = [];
    const live = this.liveReads.get(text);
    if (!live || !text.doc) return sources;
    for (const [id, readers] of live) {
      if (structAt(text.doc, parseClientClock(id)!)?.deleted === false) continue;
      sources.push(...readers);
      live.delete(id);
    }
    if (live.size === 0) this.liveReads.delete(text);
    return sources;
  }

  private readAsLive(text: Y.Text, id: string, source: LogicalId): void {
    this.sharedLive?.push({ text, id });
    let live = this.liveReads.get(text);
    if (!live) this.liveReads.set(text, (live = new Map()));
    live.set(id, (live.get(id) ?? new Set()).add(source));
  }

  /** Forget everything: another document is read next. */
  clear(): void {
    this.liveReads.clear();
    this.held = new WeakMap();
    this.deletedPlaces = new WeakMap();
    this.startPlacing();
    for (const read of [this.found, this.places, this.nodePlaces, this.parts]) read.clear();
  }

  /**
   * The nearest character beside typed text of a deleted source that shows elsewhere, or else
   * the nearest node, with the paragraph that shows it.
   */
  beside(
    source: LogicalId,
    identities: TextIdentities,
    position: number
  ): (FollowAnchor & { readonly target?: LogicalId }) | undefined {
    if (isCopyAt(identities, position) && !identities.restored[position]) return undefined;
    const text = this.document.textOf(source);
    if (!text) return undefined;
    const reads = this.found.get(source) ?? [];
    this.found.set(source, reads);
    const itemId = identities.items[position]!;
    const visit = ({ identity }: FollowAnchor): boolean => {
      addRead(reads, identity);
      return this.showsElsewhere(source, identity, text, reads);
    };
    let places = this.places.get(source);
    if (!places) {
      const near = findNeighbor(text, itemId, visit, NEAR_NEIGHBORS);
      // Characters in front of the item come first, however far away the nearest one is.
      if (near && !near.before) return near;
      this.places.set(source, (places = this.placesIn(source, text, reads)));
    }
    const beside = neighborIn(places, text, itemId);
    if (beside) return beside;
    let nodes = this.nodePlaces.get(source);
    if (!nodes) this.nodePlaces.set(source, (nodes = this.nodesIn(source, text, reads)));
    const node = neighborIn(nodes, text, itemId);
    const target = node && this.document.shownNode(node.identity);
    return target ? { ...node, target } : undefined;
  }

  /**
   * The nearest of `identities`, which joined text went in after, that is a node another
   * paragraph shows: a join can take in text behind a tab that stood alone.
   */
  besideNode(
    source: LogicalId,
    identities: readonly Identity[] | null | undefined
  ): (FollowAnchor & { readonly target: LogicalId }) | undefined {
    const text = identities?.length ? this.document.textOf(source) : null;
    if (!text) return undefined;
    const reads = this.found.get(source) ?? [];
    this.found.set(source, reads);
    for (const name of identities!) {
      const id = parseClientClock(name);
      if (!id) continue;
      const identity = deletedIdentity(marksOfText(text), id.client, id.clock);
      addRead(reads, identity);
      const target = this.document.shownNode(identity);
      if (target && target !== source) return { identity, before: false, target };
    }
    return undefined;
  }

  /**
   * The last node of the removed paragraph `from` that another paragraph shows. Text that a join
   * sent behind everything in `from` follows it.
   */
  lastNodeOf(
    source: LogicalId,
    from: LogicalId
  ): (FollowAnchor & { readonly target: LogicalId }) | undefined {
    let last = this.lastNodes.get(from);
    if (!last) this.lastNodes.set(from, (last = this.searchLastNode(from)));
    const parts = this.partsOf(source);
    if (parts.lastNodeFrom !== from) {
      parts.lastNodeFrom = from;
      this.found.set(source, [...(this.found.get(source) ?? []), ...last.reads]);
      for (const { text, id } of last.live) this.readAsLive(text, id, source);
    }
    return last.place?.target === source ? undefined : last.place;
  }

  /** Searches with nothing kept from a read of `from` itself, so the answer names all it read. */
  private searchLastNode(from: LogicalId): LastNode {
    const live: LiveRead[] = [];
    this.parts.delete(from);
    this.sharedLive = live;
    try {
      return { ...this.readLastNode(from), live };
    } finally {
      this.sharedLive = null;
      this.parts.delete(from);
    }
  }

  /** Looks up the nodes that moved, not each deleted letter: a paragraph can hold many. */
  private readLastNode(from: LogicalId): Omit<LastNode, 'live'> {
    const text = this.document.textOf(from);
    if (!text) return { place: undefined, reads: [] };
    let deleted = this.deletedPlaces.get(text);
    if (!deleted) this.deletedPlaces.set(text, (deleted = deletedPlacesIn(text)));
    const { last, spans } = deleted;
    const reads = [...spans];
    const nodes = [...new Set(this.document.movedNodesIn(spans))]
      .filter((identity) => last.has(identity))
      .sort((left, right) => last.get(right)! - last.get(left)!);
    for (const identity of nodes) {
      const target = this.document.shownNode(identity);
      if (target === null || target === from) continue;
      if (this.isSplitOff(from, target, identity, text, reads)) continue;
      return { place: { identity, before: false, target }, reads };
    }
    return { place: undefined, reads };
  }

  /** Where the nodes of a source stood that show in a paragraph its text can go to. */
  private nodesIn(source: LogicalId, text: Y.Text, reads: IdentityRun[]): ShownPlaces {
    const marks = marksOfText(text);
    const starts = new Map<Y.Item, number>();
    const shown: { place: number; identity: Identity }[] = [];
    let start = 0;
    for (let item = firstItem(text); item; item = item.right) {
      starts.set(item, start);
      for (let offset = 0; item.deleted && offset < item.length; offset += 1) {
        const identity = deletedIdentity(marks, item.id.client, item.id.clock + offset);
        addRead(reads, identity);
        const target = this.document.shownNode(identity);
        if (target === null || target === source) continue;
        if (this.isSplitOff(source, target, identity, text, reads)) continue;
        shown.push({ place: start + offset, identity });
      }
      start += item.length;
    }
    return { starts, shown };
  }

  private heldBy(text: Y.Text): ReadonlyMap<Identity, number> {
    let held = this.held.get(text);
    if (!held) this.held.set(text, (held = placesHeld(text)));
    return held;
  }

  /** What the searches in one read of a source share. */
  private partsOf(source: LogicalId): SplitParts {
    let parts = this.parts.get(source);
    if (!parts) this.parts.set(source, (parts = newSplitParts()));
    return parts;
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
    const shown: { place: number; identity: Identity }[] = [];
    let start = 0;
    for (let item = firstItem(text); item; item = item.right) {
      starts.set(item, start);
      for (let offset = 0; offset < item.length; offset += 1) {
        const identity = offeredIdentity(marks, item, item.id.clock + offset);
        if (identity === null) continue;
        addRead(reads, identity);
        if (this.showsElsewhere(source, identity, text, reads))
          shown.push({ place: start + offset, identity });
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
      for (const [at, id] of held.nodes) if (!first.has(id)) first.set(id, at);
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
    if (joinedByOther(text, parseClientClock(itemId)!)) return false;
    let splitOff = parts.splitOff.get(item);
    if (splitOff === undefined) {
      const first = this.firstCopyBehind(source, text, itemId, reads, parts.behind);
      const places = this.heldBy(sourceText);
      // A split takes the text behind one point. Text that stood in front of it came by a join.
      const from = first === null ? undefined : places.get(first);
      splitOff = from !== undefined && (places.get(identity) ?? from) >= from;
      parts.splitOff.set(item, splitOff);
    }
    parts.last = { target, at, splitOff };
    return splitOff;
  }

  /** As `isSplitOff`, for a copy in `target` that a participant deleted. */
  cameWithSplit(source: LogicalId, target: LogicalId, copy: ItemId): boolean {
    const sourceText = this.document.textOf(source);
    const text = this.document.textOf(target);
    if (!sourceText || !text || joinedByOther(text, copy)) return false;
    const reads: IdentityRun[] = [];
    const parts = this.partsOf(source);
    const itemId = `${copy.client}:${copy.clock}`;
    const first = this.firstCopyBehind(source, text, itemId, reads, parts.behind);
    if (first === null) return false;
    const places = this.heldBy(sourceText);
    const from = places.get(first);
    const identity = deletedIdentity(marksOfText(text), copy.client, copy.clock);
    return from !== undefined && (places.get(identity) ?? from) >= from;
  }

  /**
   * The first copy in the chain of characters and nodes an item was written behind, or null
   * when the paragraph had something of its own in front of it. That counts the same live,
   * deleted, and moved away, so later edits of it change nothing here. `known` keeps the
   * answer for each item, so a paragraph of many tabs walks its chain once.
   */
  private firstCopyBehind(
    source: LogicalId,
    text: Y.Text,
    itemId: string,
    reads: IdentityRun[],
    known: Map<Y.Item, FirstCopy>
  ): Identity | null {
    const doc = text.doc;
    const marks = marksOfText(text);
    const passed: { readonly item: Y.Item; readonly from: number }[] = [];
    let found: FirstCopy = 'none';
    for (let id = parseClientClock(itemId); id && doc;) {
      const item = structAt(doc, id);
      if (!item) break;
      const last = id.clock === item.lastId.clock;
      const answer: FirstCopy | undefined = last ? known.get(item) : undefined;
      if (answer !== undefined) {
        found = answer;
        break;
      }
      passed.push({ item, from: id.clock });
      id = item.origin;
    }
    // From the start of the chain, so each item adds to what stands behind it.
    for (const { item, from } of passed.reverse()) {
      const { client, clock: start } = item.id;
      reads.push({ client, start, end: from + 1, kind: 'original' });
      // Collection merges deleted items, so an item says nothing of its characters together.
      for (let clock = start; clock <= from && found !== null; clock += 1) {
        const copy = this.copyAt(source, text, item, clock, marks);
        if (copy === null) found = null;
        else if (copy !== undefined && found === 'none') found = copy;
      }
      if (from === item.lastId.clock) known.set(item, found);
    }
    return found === 'none' ? null : found;
  }

  /** The copy at one clock, null for a paragraph's own text or node, undefined for neither. */
  private copyAt(
    source: LogicalId,
    text: Y.Text,
    item: Y.Item,
    clock: number,
    marks: ReturnType<typeof marksOfText>
  ): Identity | null | undefined {
    const { client } = item.id;
    if (marks.origin('move', client, clock) ?? marks.origin('restore', client, clock))
      return itemIdentity(text, item, clock - item.id.clock);
    const own = `${client}:${clock}`;
    const node = nodeIdentity(marks, client, clock);
    if (node !== own) return node;
    // Collection takes the content of a deleted item on some replicas, so only live content
    // counts. It can be deleted later: `deletedIn` tells its readers.
    const { content, deleted } = item;
    if (!deleted && (content instanceof Y.ContentString || content instanceof Y.ContentEmbed)) {
      this.readAsLive(text, own, source);
      return null;
    }
    return this.document.holdsCopyIn(client, clock, clock + 1) ||
      this.document.shownNode(own) !== null ||
      (deleted && textDeletionsOf(text.doc!).isDeleted(client, clock))
      ? null
      : undefined;
  }

  /**
   * All the characters beside typed text of a deleted source, nearest first. None of them has a
   * shown copy, but one can show as text that follows another move.
   */
  around(source: LogicalId, identities: TextIdentities, position: number): FollowAnchor[] {
    const found: FollowAnchor[] = [];
    const text = this.document.textOf(source);
    if (text) {
      findNeighbor(text, identities.items[position]!, (neighbor) => {
        found.push(neighbor);
        return false;
      });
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

/**
 * Whether a move by another participant than the one who made the paragraph wrote a copy. A
 * split writes the paragraph and its copies together, so such a copy joined. An undo writes a
 * deleted copy again, and then who wrote it first counts.
 */
function joinedByOther(text: Y.Text, copy: ItemId): boolean {
  const maker = text._item?.id.client;
  const { doc } = text;
  if (maker === undefined || !doc) return false;
  const marks = textMarksOf(doc);
  if (!marks.origin('move', copy.client, copy.clock)) return false;
  return firstWriteOf(doc, marks, copy).client !== maker;
}
