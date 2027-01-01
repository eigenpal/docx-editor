/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The identity of each character of a paragraph's shared text, across moves.
 *
 * A character typed into a paragraph is its own Yjs item, and that item's ID is its identity.
 * Moving text to another paragraph deletes it there and inserts a copy, and a mark on the
 * copy's insert names the identity of the first character it copies (`paragraph-text-marks.ts`).
 * The characters of one insert have consecutive clocks, so each copied character's identity
 * is the mark's identity plus its clock's offset in the insert. Characters an undo put back
 * are marked the same way.
 *
 * Only what every replica holds alike is read: item IDs and clocks, item order, and the marks.
 * How a replica stores deleted items is its own: garbage collection merges neighboring
 * deleted items whatever they held.
 */
import * as Y from 'yjs';
import { firstItem, structAt, type ItemId } from './yjs-items.ts';
import { parseClientClock } from './identity.ts';
import { STAY, type FollowAnchor } from './paragraph-text-moves.ts';
import { MAX_MARK_CHAIN, marksOfText, type MarkLookup } from './paragraph-text-marks.ts';
import { textDeletionsOf } from './paragraph-text-deletions.ts';

/** `client:clock`, the form identities take as keys. */
export type Identity = string;

export interface TextIdentities {
  /** The identity of the character at each position of the text, null for an embed. */
  readonly ids: readonly (Identity | null)[];
  /** The identity at each position as numbers; -1 for an embed. */
  readonly clients: readonly number[];
  readonly clocks: readonly number[];
  /**
   * The Yjs item ID of each position, `client:clock`. It never changes while the character
   * lives, so it finds a character after writes move its position, also when a copy of it
   * in the same text has the same identity.
   */
  readonly items: readonly string[];
  /**
   * The Yjs item ID each position was inserted after (`items` form), per character: for a
   * character inside an insert, the one before it in that insert. Null at the start.
   */
  readonly origins: readonly (string | null)[];
  /** Whether the character at each position is a moved copy. */
  readonly moved: readonly boolean[];
  /** Whether the character at each position is a copy an undo or redo put back. */
  readonly restored: readonly boolean[];
  /**
   * Whether the character at each position is a moved copy an undo or redo put back. It counts
   * as moved (`moved`), and against an undo's copy by document order (`paragraph-text-reput.ts`).
   */
  readonly reput: readonly boolean[];
  /**
   * Whether a participant deleted the character at each position (`paragraph-text-deletions`):
   * a copy of it a peer made at the same time shows nowhere.
   */
  readonly deleted: readonly boolean[];
  /**
   * For the first character of each item a peer inserted whose left neighbor has left this
   * text: where it can follow, nearest first. The item's follow attribute comes first, then
   * the deleted characters it was typed after. Null everywhere else.
   */
  readonly anchors: readonly (readonly FollowAnchor[] | null)[];
  /**
   * For the first character of each item with a follow attribute, the characters before that
   * attribute's character, nearest first (`anchorsBehind`). The item follows them only when no
   * other rule places it: a participant deleted its anchor. Null elsewhere.
   */
  readonly behind: readonly (readonly FollowAnchor[] | null)[];
  /**
   * For the first character of such an item, by position, the deleted characters in front of it
   * that `behind` does not name (`textBefore`). The item follows them when the text behind it
   * left this paragraph too, as where a split moved what stood around it.
   */
  readonly beyond: ReadonlyMap<number, readonly FollowAnchor[]>;
  /** Whether any position has an anchor it was typed after. */
  readonly hasAnchors: boolean;
  /** Whether any position has an anchor it was typed in front of (`FollowAnchor.before`). */
  readonly hasLeadingAnchors: boolean;
  /** Whether each position is the first character of its Yjs item. */
  readonly starts: readonly boolean[];
  /**
   * For the first character of each item, the identity of the nearest character it was typed
   * after that is still in this text.
   */
  readonly lefts: readonly (Identity | null)[];
  /**
   * For the first character of each item, the Yjs item ID (`items` form) of what `lefts` names,
   * or of the embed there, which has no identity. Null when nothing it was typed after is left.
   */
  readonly leftItems: readonly (string | null)[];
  /**
   * The positions of the embeds that undos wrote again although another copy of the same embed
   * already stands in front. Two participants who undo at the same time each write one.
   */
  readonly repeats: ReadonlySet<number>;
  /**
   * For the first character of each copy, the characters it went in after, nearest first:
   * the deleted ones, then the nearest one still in this text. Null everywhere else.
   */
  readonly copiedAfter: readonly (readonly Identity[] | null)[];
  /**
   * The character each copy stood in front of when its author wrote it (a `^` mark), by the
   * position of the copy's first character.
   */
  readonly copiedBefore: ReadonlyMap<number, Identity>;
  /** The character each typed insert names as typed in front of, by its first position. */
  readonly typedBefore: ReadonlyMap<number, Identity>;
  /**
   * For the first character of each insert that stood behind deleted characters only, those
   * characters, nearest first (`walkLeft`), by its position.
   */
  readonly behindDeleted: ReadonlyMap<number, readonly Identity[]>;
  /** The identity of each node a move wrote here again (`nodeIdentity`), by its position. */
  readonly nodes: ReadonlyMap<number, Identity>;
}

/**
 * How far a walk along typing origins goes. The walk visits one clock per step whatever each
 * replica collected, so a step limit cuts every replica's walk at the same clock. A limit on
 * the characters it offers would not: a replica that still holds a deleted marker skips it,
 * and one that collected it offers its clock.
 */
const MAX_ORIGIN_STEPS = 64;

/**
 * The identity of one clock, as numbers: through every mark, a copy's or a put-back
 * character's, or else its own ID.
 *
 * A mark names the item it copies, and that item can carry a mark of its own: a copy of a
 * copy, or a copy of characters an undo put back. The second mark can arrive later than the
 * copy, as an undo writes its marks after the undo, so the identity resolves through the
 * chain on every read rather than once when the copy was made. Every replica holds the same
 * marks, so every replica resolves alike, and the cap ends a chain that loops.
 */
function identityParts(marks: MarkLookup, client: number, clock: number): [number, number] {
  for (let depth = 0; depth < MAX_MARK_CHAIN; depth += 1) {
    const origin = marks.origin('move', client, clock) ?? marks.origin('restore', client, clock);
    if (!origin) break;
    const nextClient = origin.client;
    const nextClock = origin.clock + clock - origin.firstClock;
    if (nextClient === client && nextClock === clock) break;
    client = nextClient;
    clock = nextClock;
  }
  return [client, clock];
}

/** An identity resolved through every mark, as a stored anchor names it. */
function resolvedIdentity(marks: MarkLookup, identity: Identity): Identity {
  const parsed = parseClientClock(identity);
  return parsed ? identityIn(marks, parsed.client, parsed.clock) : identity;
}

function identityIn(marks: MarkLookup, client: number, clock: number): Identity {
  const [identityClient, identityClock] = identityParts(marks, client, clock);
  return `${identityClient}:${identityClock}`;
}

/**
 * The identity of a node, as a tab: the item it was first written as, through each move
 * (`markMovedNode`), undo, and redo.
 */
export function nodeIdentity(marks: MarkLookup, client: number, clock: number): Identity {
  for (let depth = 0; depth < MAX_MARK_CHAIN; depth += 1) {
    const from = marks.origin('node', client, clock) ?? marks.origin('replace', client, clock);
    if (!from) break;
    clock = from.clock + clock - from.firstClock;
    client = from.client;
  }
  return `${client}:${clock}`;
}

/**
 * The identity of a deleted item's clock, which can have held a character or a node: garbage
 * collection leaves no trace of which.
 */
export function deletedIdentity(marks: MarkLookup, client: number, clock: number): Identity {
  const identity = identityIn(marks, client, clock);
  return identity === `${client}:${clock}` ? nodeIdentity(marks, client, clock) : identity;
}

/** The identity of one character of an item of `text`, deleted or not. */
export function itemIdentity(text: Y.Text, item: Y.Item, offset: number): Identity {
  return identityIn(marksOfText(text), item.id.client, item.id.clock + offset);
}

/**
 * The clock a character was typed after: the item's origin for its first clock, the clock
 * before for the rest. Garbage collection merges an item only with the item typed right
 * after it, so this reads alike on every replica, whatever each one merged.
 */
export function originOfClock(item: Y.Item, clock: number): ItemId | null {
  return clock === item.id.clock ? item.origin : { client: item.id.client, clock: clock - 1 };
}

interface LeftWalk {
  /** The nearest character still in the text, or null. */
  readonly live: Identity | null;
  /** The Yjs item ID of what the walk stopped at: that character, or an embed. */
  readonly item: string | null;
  /** Deleted characters passed on the way, nearest first, when the walk passed any. */
  readonly deleted: readonly Identity[];
  /** Those of `deleted` that are copies, as a join brings, and not text first typed here. */
  readonly copies: readonly Identity[];
}

/**
 * Walk back along what an item was typed after. Live format markers are skipped: typing with
 * new formatting writes markers first, so a character's origin can be a marker. Deleted
 * items are passed and offered as anchors; a deleted marker never has a copy, so offering it
 * costs nothing, and the walk cannot tell a collected marker from a collected character.
 */
function walkLeft(
  doc: Y.Doc,
  start: Y.Item,
  identityAt: (item: Y.Item, clock: number) => Identity | null
): LeftWalk {
  // Most characters were typed right after their left neighbor: that one is the origin and
  // still in the text, so no store lookup is needed.
  const left = start.left;
  if (
    left &&
    start.origin &&
    !left.deleted &&
    !(left.content instanceof Y.ContentFormat) &&
    left.id.client === start.origin.client &&
    left.id.clock + left.length - 1 === start.origin.clock
  ) {
    const { client, clock } = start.origin;
    const live = identityAt(left, clock);
    return { live, item: `${client}:${clock}`, deleted: [], copies: [] };
  }
  return walkLeftFrom(doc, start.origin, identityAt);
}

/** Walk back from the clock `from`, as {@link walkLeft} does past its first step. */
function walkLeftFrom(
  doc: Y.Doc,
  from: ItemId | null,
  identityAt: (item: Y.Item, clock: number) => Identity | null
): LeftWalk {
  const deleted: Identity[] = [];
  const copies: Identity[] = [];
  let at: ItemId | null = from;
  for (let steps = 0; at && steps < MAX_ORIGIN_STEPS; steps += 1) {
    const item = structAt(doc, at);
    if (!item) break;
    if (!item.deleted) {
      if (item.content instanceof Y.ContentFormat) {
        at = originOfClock(item, at.clock);
        continue;
      }
      const live = identityAt(item, at.clock);
      return { live, item: `${item.id.client}:${at.clock}`, deleted, copies };
    }
    const identity = identityAt(item, at.clock);
    if (identity) {
      deleted.push(identity);
      if (identity !== `${item.id.client}:${at.clock}`) copies.push(identity);
    }
    at = originOfClock(item, at.clock);
  }
  return { live: null, item: null, deleted, copies };
}

/**
 * How many clocks before a character the anchors go back (`typedBefore`), and so the longest
 * copy whose undo keeps the anchor of an edit (`history-withdrawn-anchor.ts`).
 */
export const MAX_BEHIND = 16;

/**
 * The character a join ended after, then the characters that one was typed after, nearest
 * first, for a join whose last character moved or disappeared.
 */
export function joinAnchors(text: Y.Text, identity: Identity): readonly Identity[] {
  if (!text.doc) return [identity];
  return [identity, ...typedBefore(text.doc, identity, marksOfText(text))];
}

/**
 * The characters `identity` was typed after, nearest first. The walk reads only the origins
 * Yjs keeps for every item, never whether an item is deleted now, so a read before a peer's
 * deletion arrived gives the same characters. A format marker never has a copy, but it counts:
 * one replica can hold a marker that another replica collected and cannot tell from a
 * character. Both must stop alike.
 */
function typedBefore(doc: Y.Doc, identity: Identity, marks: MarkLookup): Identity[] {
  const parsed = parseClientClock(identity);
  const start = parsed ? structAt(doc, parsed) : null;
  if (!parsed || !start) return [];
  const found: Identity[] = [];
  let at = originOfClock(start, parsed.clock);
  let counted = 0;
  for (let steps = 0; at && steps < MAX_ORIGIN_STEPS && counted < MAX_BEHIND; steps += 1) {
    const item = structAt(doc, at);
    if (!item) break;
    if (item.content instanceof Y.ContentFormat) counted += 1;
    else {
      const behind = identityIn(marks, item.id.client, at.clock);
      if (behind !== identity) {
        found.push(behind);
        counted += 1;
      }
    }
    at = originOfClock(item, at.clock);
  }
  return found;
}

/**
 * The deleted characters in front of the deleted `anchor` that `behind` does not name. The
 * anchor of text typed in a joined paragraph names a character of the paragraph that was joined,
 * and the characters behind it end where that paragraph started. These go on from there.
 * Yjs can put characters between the text and its anchor, as the ones a split moved away. Those
 * stood after the text, so they do not count.
 */
function textBefore(
  behind: readonly FollowAnchor[],
  anchor: Identity,
  { deleted }: LeftWalk
): FollowAnchor[] {
  const from = deleted.indexOf(anchor);
  if (from < 0) return [];
  const known = new Set(behind.map(({ identity }) => identity).concat(anchor));
  return deleted
    .slice(from + 1)
    .filter((identity) => !known.has(identity))
    .slice(0, MAX_BEHIND)
    .map((identity) => ({ identity, before: false }));
}

/**
 * What text follows when a participant deleted its anchor `follow`. First, the deleted copies
 * before the anchor in this paragraph, so an undone join takes the text back with the rest it
 * moved. Characters first typed here don't count: a split that moved them on left this text.
 * Then the characters the anchor itself was typed after, which a join can have deleted instead
 * of moved. Those can also stand on the other side of a split, where this text never stood, so
 * they count only while they show in a later paragraph, after an undo or a split (`onlyLater`).
 */
function anchorsBehind(
  doc: Y.Doc,
  follow: FollowAnchor,
  { deleted, copies }: LeftWalk,
  marks: MarkLookup
): FollowAnchor[] {
  if (follow.before || follow.identity === STAY) return [];
  const from = deleted.indexOf(follow.identity);
  const brought = new Set(copies);
  const here = from < 0 ? [] : deleted.slice(from + 1).filter((identity) => brought.has(identity));
  const passed = new Set(here);
  return [
    ...here.map((identity) => ({ identity, before: false })),
    ...typedBefore(doc, follow.identity, marks)
      .filter((identity) => !passed.has(identity))
      .map((identity) => ({ identity, before: false, onlyLater: true as const })),
  ];
}

/**
 * The character text was typed in front of: its right origin, past formatting markers still
 * in the text. Only that one: following text never anchors on other following text, so a
 * walk on through deleted characters reached text that shows elsewhere only by a chain, and
 * replicas that relocated in another order placed it differently.
 */
function typedInFrontOf(
  doc: Y.Doc,
  start: Y.Item,
  identityAt: (item: Y.Item, clock: number) => Identity | null
): Identity | null {
  let at: ItemId | null = start.rightOrigin;
  for (let steps = 0; at && steps < MAX_ORIGIN_STEPS; steps += 1) {
    const item = structAt(doc, at);
    if (!item) return null;
    if (item.deleted || !(item.content instanceof Y.ContentFormat)) {
      return identityAt(item, at.clock);
    }
    at = item.rightOrigin;
  }
  return null;
}

/**
 * The anchor in front of the character that the embed `item` stands before, in its stored form,
 * when no character of `text` stands before the embed. Otherwise null.
 *
 * Yjs keeps the item on the right of an insert as its right origin. For typed text that is a
 * character. An embed, such as a picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9),
 * has a run of its own, so it is a formatting marker, which names no character once a join
 * deletes it. So the writer marks the embed with this character (`FollowAnchor.before`).
 */
export function embedStandsBefore(text: Y.Text, item: Y.Item): string | null {
  const marks = marksOfText(text);
  const identityAt = (at: Y.Item, clock: number): Identity | null =>
    offeredIdentity(marks, at, clock);
  if (!text.doc || walkLeft(text.doc, item, identityAt).live !== null) return null;
  let next = item.right;
  while (next && (next.deleted || !next.countable)) next = next.right;
  const identity = next && identityAt(next, next.id.clock);
  return identity && `^${identity}`;
}

/**
 * The embed that an undo or redo first wrote `item` for. Each step puts an embed back as a new
 * item in front of the old one, and marks it with the ID of that one (`markRestoredText`).
 */
function firstWrite(doc: Y.Doc, marks: MarkLookup, item: Y.Item): Y.Item {
  let first = item;
  for (let steps = 0; steps < MAX_ORIGIN_STEPS; steps += 1) {
    const replaced = marks.origin('replace', first.id.client, first.id.clock);
    const before = replaced && structAt(doc, replaced);
    if (!before || before.parent !== item.parent) break;
    first = before;
  }
  return first;
}

/** The walk of an embed. When two walks name its characters, `first` and `own` are their parts. */
interface EmbedWalk extends LeftWalk {
  readonly first?: readonly Identity[];
  readonly own?: readonly Identity[];
}

/**
 * The walk of an embed. Where the character that its first write stood behind is still in the
 * text, the embed stands behind that one: text that other participants typed and deleted there
 * can stand between the two. Otherwise the characters of the first write come before the ones
 * in front of the embed itself: they are nearer to where the embed was placed, and the others
 * can name text behind it.
 */
function walkLeftOfEmbed(
  doc: Y.Doc,
  marks: MarkLookup,
  item: Y.Item,
  identityAt: (item: Y.Item, clock: number) => Identity | null
): EmbedWalk {
  const first = firstWrite(doc, marks, item);
  const walk = walkLeft(doc, first, identityAt);
  if (first === item || (walk.live !== null && walk.deleted.length === 0)) return walk;
  const own = walkLeft(doc, item, identityAt);
  if (walk.deleted.length === 0) return own;
  const deleted = [...new Set([...walk.deleted, ...own.deleted])];
  return { ...own, deleted, first: walk.deleted, own: own.deleted };
}

/**
 * The position of each embed that an undo or redo put back in a text, by the identity that a
 * walk offers for each earlier write of it (`firstWrite`). Returns whether another copy of the
 * same embed was noted before this one.
 */
function noteEarlierWrites(
  marks: MarkLookup,
  { id }: Y.Item,
  position: number,
  written: Map<Identity, number>
): boolean {
  let at: ItemId = id;
  let repeats = false;
  for (let steps = 0; steps < MAX_ORIGIN_STEPS; steps += 1) {
    const replaced = marks.origin('replace', at.client, at.clock);
    if (!replaced) break;
    const identity = identityIn(marks, replaced.client, replaced.clock);
    repeats ||= written.has(identity);
    written.set(identity, position);
    at = replaced;
  }
  return repeats;
}

/**
 * The walk, ended at the embed right in front of the item, when an undo or redo put that embed
 * back: text typed after a tab (`w:tab`, CT_Empty, ECMA-376 Part 1 §17.3.3.32) still stands
 * behind it then.
 *
 * A walk that reaches such an embed only after deleted characters stays whole. The item names
 * those characters first, and follows them where a copy of them shows. An end at the embed
 * would hide the text between the two when an undo or redo of a join moves it. For an embed
 * that an undo put back, the characters in front of the embed itself decide. Those of its first
 * write can name an embed that text now stands behind.
 */
function endedAtEmbed(
  walk: EmbedWalk,
  written: ReadonlyMap<Identity, number>,
  items: readonly string[]
): LeftWalk {
  const nearest = (walk.own ?? walk.deleted)[0];
  const at = nearest === undefined ? undefined : written.get(nearest);
  return at === undefined ? walk : { live: null, item: items[at]!, deleted: [], copies: [] };
}

/**
 * The character that the moved copy `client:clock` stood in front of when its author wrote it,
 * or null. An undo or redo writes the copy again, and only its first write carries the mark.
 */
function frontOf(marks: MarkLookup, client: number, clock: number): Identity | null {
  let at: { readonly client: number; readonly clock: number } = { client, clock };
  for (let steps = 0; steps < MAX_ORIGIN_STEPS; steps += 1) {
    const follow = marks.follow(at.client, at.clock);
    if (follow) return follow.before ? resolvedIdentity(marks, follow.identity) : null;
    const replaced = marks.origin('replace', at.client, at.clock);
    if (!replaced) return null;
    at = { client: replaced.client, clock: replaced.clock + at.clock - replaced.firstClock };
  }
  return null;
}

/**
 * The identity a walk offers for one clock: a live character's, or any deleted item's. A
 * deleted marker or embed is offered too, although it never has a copy, because garbage
 * collection turns it into an item that cannot be told from a deleted character. Offering
 * only characters made a replica that had not collected yet read the text differently.
 */
export function offeredIdentity(marks: MarkLookup, item: Y.Item, clock: number): Identity | null {
  return item.deleted || item.content instanceof Y.ContentString
    ? identityIn(marks, item.id.client, clock)
    : null;
}

/**
 * Whether what the item at `position` was typed after can be what stands before it, or is one of
 * `run`, the items that go along up to there: two people can type after one tab at once.
 */
export function standsBehindLeft(
  identities: TextIdentities,
  position: number,
  run: readonly string[] = []
): boolean {
  if (position > 0 && identities.lefts[position] === identities.ids[position - 1]) return true;
  const left = identities.leftItems[position];
  return !!left && run.includes(left);
}

/**
 * Whether the item at `position`, for which {@link standsBehindLeft} holds, was typed after
 * what stands before it. An embed has no identity, and neither has the start of the text, so
 * only the item IDs tell text typed after a picture from text a picture was put in front of.
 */
export function typedRightAfter(identities: TextIdentities, position: number): boolean {
  if (!identities.starts[position] || identities.lefts[position] !== null) return true;
  return identities.leftItems[position] === identities.items[position - 1];
}

/** Whether the character at `position` is a copy a move wrote, not one an undo put back. */
export function movedCopyAt(identities: TextIdentities, position: number): boolean {
  return identities.moved[position] === true && identities.restored[position] !== true;
}

/** Whether the character at `position` is a copy: moved there, or put back by an undo. */
export function isCopyAt(
  identities: Pick<TextIdentities, 'moved' | 'restored'>,
  position: number
): boolean {
  return identities.moved[position] === true || identities.restored[position] === true;
}

/**
 * The typed character an undo or redo copied into `text` at `item`, when that typing stood in
 * the same text, or null. A copy of a moved copy stands where the move put it, and the typing
 * it copies stood elsewhere.
 */
function retypedOf(text: Y.Text, marks: MarkLookup, item: Y.Item): [number, number] | null {
  const [client, clock] = identityParts(marks, item.id.client, item.id.clock);
  const doc = text.doc;
  return doc && structAt(doc, { client, clock })?.parent === text ? [client, clock] : null;
}

/**
 * What the typed character `client:clock` was typed after, from `insertFollow`, the mark of
 * its insert. That mark names what the first character of the insert was typed after; every
 * later character was typed after the one before it. An undo can put back one later
 * character alone, and that copy follows the character before it, not the insert's anchor,
 * which would take it away from the characters typed before it. Text the mark keeps where it
 * was typed stays, whichever character it is.
 */
function retypedFollow(
  marks: MarkLookup,
  [client, clock]: readonly [number, number],
  insertFollow: FollowAnchor | null
): FollowAnchor | null {
  if (!insertFollow || insertFollow.identity === STAY) return insertFollow;
  if (marks.followStart(client, clock) === clock) return insertFollow;
  return { identity: `${client}:${clock - 1}`, before: false };
}

/**
 * The characters a copy went in after, nearest first: the deleted ones, then the nearest one
 * still in the text. A redo writes typed text again where Yjs placed its first write, which
 * can be behind characters a split moved away. When that first write named the character it
 * was typed after, the copy names that one instead, so it follows where the typing did.
 */
function copiedAfterOf(
  marks: MarkLookup,
  typed: FollowAnchor | null,
  walk: LeftWalk
): readonly Identity[] {
  if (!typed) return [...walk.deleted, ...(walk.live === null ? [] : [walk.live])];
  return typed.identity === STAY || typed.before ? [] : [resolvedIdentity(marks, typed.identity)];
}

/** The identities of a paragraph's shared text, read from its Yjs items. */
export function textIdentities(text: Y.Text): TextIdentities {
  const start = firstItem(text);
  const marks = marksOfText(text);
  const ids: (Identity | null)[] = [];
  const clients: number[] = [];
  const clocks: number[] = [];
  const items: string[] = [];
  const origins: (string | null)[] = [];
  const moved: boolean[] = [];
  const restored: boolean[] = [];
  const reput: boolean[] = [];
  const deleted: boolean[] = [];
  const deletions = text.doc ? textDeletionsOf(text.doc) : null;
  const anchors: (readonly FollowAnchor[] | null)[] = [];
  const behind: (readonly FollowAnchor[] | null)[] = [];
  const beyond = new Map<number, readonly FollowAnchor[]>();
  const starts: boolean[] = [];
  const lefts: (Identity | null)[] = [];
  const leftItems: (string | null)[] = [];
  const copiedAfter: (readonly Identity[] | null)[] = [];
  const copiedBefore = new Map<number, Identity>();
  const typedBefore = new Map<number, Identity>();
  const behindDeleted = new Map<number, readonly Identity[]>();
  const nodes = new Map<number, Identity>();
  let hasAnchors = false;
  let hasLeadingAnchors = false;
  const putBack = new Map<Identity, number>();
  const repeats = new Set<number>();
  const rewritten: { at: number; first: readonly Identity[]; own: readonly Identity[] }[] = [];
  const doc = text.doc;
  const identityAt = (item: Y.Item, clock: number): Identity | null =>
    offeredIdentity(marks, item, clock);
  for (let item = start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const isText = item.content instanceof Y.ContentString;
    // An embed, as a line break or a picture, was placed after a character as typing is, and
    // follows a move of that character the same way.
    const placed = isText || item.content instanceof Y.ContentEmbed;
    // Read per clock, never per item: replicas merge items differently, and one merged item
    // can hold clocks of two inserts.
    const movedAt = (clock: number): boolean =>
      isText && marks.origin('move', item.id.client, clock) !== null;
    const restoredAt = (clock: number): boolean =>
      isText && !movedAt(clock) && marks.origin('restore', item.id.client, clock) !== null;
    const isRestored = restoredAt(item.id.clock);
    const isCopy = movedAt(item.id.clock) || isRestored;
    // An undo or redo writes typed text again where Yjs put its first write, and that copy
    // follows a move as the typing did: by the anchor the typing named, or the characters it
    // went in after.
    const retyped = isRestored ? retypedOf(text, marks, item) : null;
    // A copy that adoption wrote names the character it showed after (`adoptFollowingText`):
    // it follows that character as typing does, when an undo takes the text before it out.
    const adopted = isCopy && !retyped && marks.follow(item.id.client, item.id.clock) !== null;
    const typed = placed && (!isCopy || retyped !== null || adopted);
    // The mark of the insert the copied typing came in, which names what its first character
    // was typed after.
    const insertFollow = retyped ? marks.follow(...retyped) : null;
    const stored = !placed
      ? null
      : retyped
        ? retypedFollow(marks, retyped, insertFollow)
        : marks.follow(item.id.client, item.id.clock);
    const follow =
      stored && stored.identity !== STAY
        ? { ...stored, identity: resolvedIdentity(marks, stored.identity) }
        : stored;
    // Retyped text with no mark of what it was typed after went in after what its original
    // was typed after. The undo writes the copy where Yjs finds the original's left neighbor,
    // which can be behind copies the same undo deleted, as text a join moved into this
    // paragraph: those copies are not what the typing followed.
    const original =
      doc && retyped && !insertFollow
        ? structAt(doc, { client: retyped[0], clock: retyped[1] })
        : null;
    const found: EmbedWalk = !doc
      ? { live: null, item: null, deleted: [], copies: [] }
      : original instanceof Y.Item
        ? walkLeftFrom(doc, originOfClock(original, retyped![1]), identityAt)
        : isText
          ? walkLeft(doc, item, identityAt)
          : walkLeftOfEmbed(doc, marks, item, identityAt);
    const walk = endedAtEmbed(found, putBack, items);
    if (!isText && noteEarlierWrites(marks, item, items.length, putBack)) repeats.add(items.length);
    // A follow attribute is what the typer meant, so it is the only anchor. Without one, the
    // deleted characters the text was typed after are, nearest first.
    let anchor: FollowAnchor[] | null = null;
    let fallback: FollowAnchor[] | null = null;
    let before: FollowAnchor[] = [];
    if (typed && follow && (walk.deleted.length > 0 || walk.live === null)) {
      anchor = [follow];
      // An adopted copy already follows the paragraph that an undone join restored. The
      // characters behind its deleted anchor belong to the join, not to the typing, so they
      // must not place it again.
      fallback = doc && !adopted ? anchorsBehind(doc, follow, walk, marks) : null;
      if (fallback && !follow.before) before = textBefore(fallback, follow.identity, walk);
    } else if (typed && walk.deleted.length > 0) {
      anchor = walk.deleted.map((identity) => ({ identity, before: false }));
      if (walk === found && found.first && found.own)
        rewritten.push({ at: items.length, first: found.first, own: found.own });
    }
    // Only a paragraph that is gone reads what text was typed in front of, stored or not.
    if (anchor?.[0]?.before) hasLeadingAnchors = true;
    else if (anchor) hasAnchors = true;
    // Text typed at the start of a paragraph was typed after nothing, or after formatting
    // markers that never have copies, so it can also follow what it was typed in front of:
    // only out of a paragraph that is gone, as a peer's join into the paragraph before it
    // leaves it, or a deletion of the table that holds it (`isOutOfDocument`). A paragraph in
    // the document never reads these anchors, so they do not make it a source. An undo or redo
    // writes the typing again; its copy was typed in front of what the typing was.
    if (placed && (!isCopy || retyped !== null) && !stored && walk.live === null && doc) {
      const first = retyped ? structAt(doc, { client: retyped[0], clock: retyped[1] }) : null;
      const written =
        first instanceof Y.Item ? first : isText ? item : firstWrite(doc, marks, item);
      const marked = written === item ? null : marks.follow(written.id.client, written.id.clock);
      const right =
        !isText && marked?.before
          ? resolvedIdentity(marks, marked.identity)
          : typedInFrontOf(doc, written, identityAt);
      if (right) {
        anchor = [...(anchor ?? []), { identity: right, before: true }];
        hasLeadingAnchors = true;
      }
    }
    // Out of a deleted paragraph, a copy goes where the typing it copies went as one insert.
    const after = isCopy ? copiedAfterOf(marks, insertFollow, found) : null;
    const front = movedAt(item.id.clock) ? frontOf(marks, item.id.client, item.id.clock) : null;
    if (front) copiedBefore.set(ids.length, front);
    if (before.length > 0) beyond.set(ids.length, before);
    if (typed && follow?.before) typedBefore.set(ids.length, follow.identity);
    if (walk.live === null && walk.deleted.length > 0) behindDeleted.set(ids.length, walk.deleted);
    // Most inserts carry no copy or restore mark. Their characters are then their own
    // identities, so the per-clock mark reads below would all answer null.
    const { client: itemClient, clock: itemClock } = item.id;
    const unmarked =
      !isText ||
      (!marks.maybeMarked('move', itemClient, itemClock, itemClock + item.length) &&
        !marks.maybeMarked('restore', itemClient, itemClock, itemClock + item.length));
    let previous: string | null = item.origin ? `${item.origin.client}:${item.origin.clock}` : null;
    for (let offset = 0; offset < item.length; offset += 1) {
      const clockAt = itemClock + offset;
      const own = `${itemClient}:${clockAt}`;
      items.push(own);
      // Inside an insert, a character was typed after the one before it.
      origins.push(previous);
      previous = own;
      if (!isText) {
        const identity = nodeIdentity(marks, itemClient, clockAt);
        if (identity !== own) nodes.set(ids.length, identity);
        ids.push(null);
        clients.push(-1);
        clocks.push(-1);
      } else if (unmarked) {
        ids.push(own);
        clients.push(itemClient);
        clocks.push(clockAt);
      } else {
        const [client, clock] = identityParts(marks, itemClient, clockAt);
        ids.push(client === itemClient && clock === clockAt ? own : `${client}:${clock}`);
        clients.push(client);
        clocks.push(clock);
      }
      // Each mark is read once per clock: a redo of a long paste reads every character.
      const isMoved = !unmarked && movedAt(clockAt);
      const isPutBack = !unmarked && marks.origin('restore', itemClient, clockAt) !== null;
      moved.push(isMoved);
      restored.push(!isMoved && isPutBack);
      reput.push(isMoved && isPutBack);
      deleted.push(
        isText &&
          deletions !== null &&
          deletions.isDeleted(clients[clients.length - 1]!, clocks[clocks.length - 1]!)
      );
      starts.push(offset === 0);
      lefts.push(offset === 0 ? walk.live : null);
      leftItems.push(offset === 0 ? walk.item : null);
      copiedAfter.push(offset === 0 ? after : null);
      anchors.push(offset === 0 ? anchor : null);
      behind.push(offset === 0 && fallback && fallback.length > 0 ? fallback : null);
    }
  }
  // From the first character of the first write with a copy in this text on, what stands in front
  // of the embed now tells its place better. Nearer characters moved on, and still come first.
  const here = rewritten.length > 0 ? new Set(ids) : null;
  for (const { at, first, own } of rewritten) {
    const copied = first.findIndex((identity) => here!.has(identity));
    if (copied < 0) continue;
    const named = new Set([...first.slice(0, copied), ...own]);
    anchors[at] =
      named.size > 0 ? [...named].map((identity) => ({ identity, before: false })) : null;
  }
  return {
    ids,
    clients,
    clocks,
    items,
    origins,
    moved,
    restored,
    reput,
    deleted,
    anchors,
    behind,
    beyond,
    hasAnchors,
    hasLeadingAnchors,
    starts,
    lefts,
    leftItems,
    repeats,
    copiedAfter,
    copiedBefore,
    typedBefore,
    behindDeleted,
    nodes,
  };
}

/**
 * Whether any character an item of `text` was typed after, live or deleted, has a shown copy,
 * in this paragraph or another. A typist who types after such a character knows of its move,
 * even when the character next to the new text is live: deleting that neighbor later exposes
 * the moved character behind it, or a split moves its copy away, and text that did not mark
 * itself would then follow the move.
 */
export function typedAfterMoved(
  text: Y.Text,
  item: Y.Item,
  hasShownCopy: (identity: Identity) => boolean
): boolean {
  const doc = text.doc;
  if (!doc) return false;
  const marks = marksOfText(text);
  let at: ItemId | null = item.origin;
  for (let steps = 0; at && steps < MAX_ORIGIN_STEPS; steps += 1) {
    const left = structAt(doc, at);
    if (!left) return false;
    const identity = offeredIdentity(marks, left, at.clock);
    if (identity !== null && hasShownCopy(identity)) return true;
    at = originOfClock(left, at.clock);
  }
  return false;
}
