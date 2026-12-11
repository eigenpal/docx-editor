/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Which characters a paragraph shows, when moves have put one character in two places.
 *
 * Every replica reads the same shared state, so every replica decides alike:
 *
 * - A moved copy shows in one paragraph that holds a copy of its character, and only once
 *   there. Two peers that split one paragraph each make a copy: the paragraph whose split fell
 *   later holds the text after both splits, so it shows it, wherever a move puts either
 *   paragraph (`copy-holder-order.ts`). Holders whose copies start together, and copies an
 *   undo put back, show in the last holder in document order. A join that races a split of
 *   the joined paragraph leaves the split's tail where it was.
 * - A character in its first place hides behind a moved copy of it. An undo that puts back
 *   text a peer has meanwhile moved on puts back characters that already show elsewhere.
 * - Text a peer typed while another peer moved the text around it away follows the move: it
 *   shows after the copy of the character it was typed after. That is typing into a
 *   paragraph that a peer joins into the one before it, which leaves a deleted paragraph
 *   showing nothing, or typing in text that a peer's Enter moves into a new paragraph.
 */
import type * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { IdentityIndex, identityRuns, type IdentityRun } from './paragraph-identity-index.ts';
import {
  isCopyAt,
  textIdentities,
  type Identity,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import type { UndoneInto } from './undo-unlisted-text.ts';
import { CopyHolderOrder } from './copy-holder-order.ts';
import { besideDuplicates } from './paragraph-text-duplicates.ts';
import {
  chainAnchorsOf,
  placeAfterFollowing,
  type WaitingPiece,
} from './paragraph-text-follow-chain.ts';
import { copiesIn, dependencyRuns, distinctIncoming } from './paragraph-text-follow-reads.ts';
import { holdsOnlyReput, splitReputCopies } from './paragraph-text-reput.ts';

const EMPTY: ReadonlySet<LogicalId> = new Set();

/** The paragraphs whose identities stay cached after a read. */
const MAX_CACHED_IDENTITIES = 64;

/** Where following text shows: by an anchor, or in a paragraph that `target` names. */
type Placement = FollowAnchor & { readonly target?: LogicalId; readonly atStart?: true };

/**
 * A run `followingOf` found, with the characters it was typed after when none of them has a
 * shown copy: it waits for one of them to show as another source's following text.
 */
type FoundFollowing = FollowingText & { readonly chain?: readonly Identity[] };

/** Text typed in a source with the anchors it can follow by. */
interface TypedOriginal {
  readonly source: LogicalId;
  readonly anchors: readonly FollowAnchor[];
}

/** Negative when paragraph `a` comes before paragraph `b` in the document. */
export type DocumentOrder = (a: LogicalId, b: LogicalId) => number;

/**
 * Characters of one paragraph's text, as the index last read them: their positions, and the
 * identities at those positions. A writer that changes the text earlier in its transaction,
 * as a join that first deletes what a removed paragraph's copies hid, moves the positions,
 * not the identities.
 */
export interface PlacedText {
  readonly positions: readonly number[];
  readonly identities: readonly (Identity | null)[];
  /** The Yjs item ID of each character (`TextIdentities.items`), which finds it again. */
  readonly items: readonly string[];
}

/**
 * Text of a deleted paragraph that follows a move: its positions, shown after the character
 * `after`, or before it when `before` is set.
 */
export interface FollowingText extends PlacedText {
  readonly source: LogicalId;
  readonly after: Identity;
  readonly before: boolean;
  /** Where it shows, when not where a copy of `after` shows: its original's paragraph. */
  readonly target?: LogicalId;
  /** It shows at the start of `target`, where an undo joins it (`undo-unlisted-text.ts`). */
  readonly atStart?: true;
}

/**
 * Where placed text is in its paragraph now, index for index with its characters, without
 * those the text no longer holds. A write earlier in the same transaction can move them, and
 * a copy it wrote can carry the same identity as the character it copies, so each character
 * is found by its Yjs item ID, never by its position or identity.
 */
export function positionsNow(placed: PlacedText, current: Pick<TextIdentities, 'items'>): number[] {
  const unchanged = placed.positions.every(
    (position, at) => current.items[position] === placed.items[at]
  );
  if (unchanged) return [...placed.positions];
  const at = new Map<string, number>();
  current.items.forEach((item, position) => at.set(item, position));
  return placed.items.flatMap((item) => {
    const position = at.get(item);
    return position === undefined ? [] : [position];
  });
}

/** What one paragraph shows of its own text, and what it shows of others'. */
export interface ShownText {
  readonly identities: TextIdentities;
  /** Positions of the paragraph's own text that do not show here. */
  readonly hidden: ReadonlySet<number>;
  /** Text from deleted paragraphs that shows in this one. */
  readonly incoming: readonly FollowingText[];
}

export class TextFollow {
  private readonly index = new IdentityIndex();
  /**
   * Paragraphs whose text can follow a move: deleted ones that still hold characters, and
   * live ones with text typed after characters that left them.
   */
  private readonly sources = new Set<LogicalId>();
  /** For each live source, the characters of its text that show in another paragraph. */
  private readonly outgoingOf = new Map<LogicalId, PlacedText>();
  /** For each paragraph, the deleted paragraphs whose following text it shows. */
  private readonly incomingOf = new Map<LogicalId, FollowingText[]>();
  private readonly targetsOf = new Map<LogicalId, Set<LogicalId>>();
  /**
   * For each source, the copies its following text shows. A copy that shows as following
   * text hides its original, as a moved copy does, also in the paragraph that shows it.
   */
  private readonly followingCopiesOf = new Map<LogicalId, Set<Identity>>();
  /** For each identity, how many sources show a following copy of it. */
  private readonly followingCopies = new Map<Identity, number>();
  /** For each source, the identities its following text depends on (`dependencyRuns`). */
  private readonly dependencies = new IdentityIndex();
  /**
   * Sources to place again before the next read. Placing waits for a read, so a transaction
   * that changes many paragraphs places each source once, and a cold build places them all
   * once, at the end.
   */
  private readonly pending = new Set<LogicalId>();
  /** Sources whose own text changed: what their targets show changes with it. */
  private readonly ownChanges = new Set<LogicalId>();
  /** Sources whose placement read what other sources hold (`movedAfter`). */
  private readonly readsOtherSources = new Set<LogicalId>();
  /** For each live holder read in one `relocate`, the identities its following text shows. */
  private readonly followingIdsOf = new Map<LogicalId, ReadonlySet<Identity>>();
  /** For each paragraph an undo joins text into, the sources whose placement read it. */
  private readonly joinedFrom = new Map<LogicalId, Set<LogicalId>>();
  /**
   * `typedSources`, kept per source: a source's entries change only with its own text, so a
   * change reads that source again and nothing else. Every keystroke in a document with a
   * source that reads others places that source again, and building the map from every
   * source each time cost the whole document per keystroke.
   */
  private readonly typedAnchored = new Map<Identity, TypedOriginal[]>();
  /** The identities each source has entries for in `typedAnchored`. */
  private readonly typedOf = new Map<LogicalId, Identity[]>();
  /** Sources whose entries are out of date; every source until the first read. */
  private readonly typedStale = new Set<LogicalId>();
  private typedBuilt = false;
  /**
   * Identities as the last read left them. A read happens when a paragraph changes, and a
   * writer that changes a text inside a transaction drops its entry (`invalidate`). An entry
   * holds several values for each character, and a cold build reads every paragraph, so only
   * the sources and the paragraphs read last keep theirs (`touch`).
   */
  private readonly identities = new Map<LogicalId, { text: Y.Text; identities: TextIdentities }>();
  /** The cached paragraphs that are not sources, read last at the end. */
  private readonly recent = new Set<LogicalId>();

  constructor(
    private readonly textOf: (paragraphId: LogicalId) => Y.Text | null,
    private readonly isDeleted: (paragraphId: LogicalId) => boolean,
    order: DocumentOrder,
    /** Paragraphs whose view changed when waiting sources were placed. */
    private readonly viewsChanged: (paragraphs: ReadonlySet<LogicalId>) => void,
    /** The paragraph whose text holds the item of an identity, deleted or not. */
    private readonly originalParagraph: (identity: Identity) => LogicalId | null,
    /** The paragraph an undo joins an unlisted paragraph's text into (`undo-unlisted-text.ts`). */
    private readonly undoneInto: (paragraphId: LogicalId) => UndoneInto | null = () => null,
    /** Whether a paragraph is out of the document, also by a deleted ancestor. */
    private readonly isGone: (paragraphId: LogicalId) => boolean = isDeleted
  ) {
    this.holders = new CopyHolderOrder(textOf, order);
  }

  /** Which of two holders of one moved copy shows it (`copy-holder-order.ts`). */
  private readonly holders: CopyHolderOrder;

  /**
   * Read one paragraph's text again. Returns the other paragraphs whose view changed now;
   * placing following text again waits for the next read (`settle`).
   */
  paragraphChanged(paragraphId: LogicalId): Set<LogicalId> {
    const text = this.textOf(paragraphId);
    const deleted = this.isDeleted(paragraphId);
    this.invalidate(paragraphId);
    const identities = text ? this.identitiesOf(paragraphId, text) : null;
    const { affected, changed } = this.index.update(
      paragraphId,
      identities && !deleted ? identityRuns(identities) : []
    );
    const wasSource = this.sources.has(paragraphId);
    // Text typed in front of a character also follows out of a paragraph that a deleted table
    // holds (`leadingAnchor`).
    const leads = !!identities?.hasLeadingAnchors && !deleted && this.isGone(paragraphId);
    const isSource =
      !!text && !!identities && (deleted ? text.length > 0 : identities.hasAnchors || leads);
    if (isSource) this.sources.add(paragraphId);
    else this.sources.delete(paragraphId);
    if (this.identities.has(paragraphId)) this.touch(paragraphId);
    // Following text depends on where characters show, so a source that reads a character
    // that came or went places its text again. A source's own change places its own, and a
    // change of its formatting changes what its targets show.
    for (const run of changed) {
      for (const entry of this.dependencies.overlapping(
        'original',
        run.client,
        run.start,
        run.end
      )) {
        this.pending.add(entry.paragraph);
      }
    }
    if (wasSource || isSource) {
      this.pending.add(paragraphId);
      this.ownChanges.add(paragraphId);
    }
    // Text an undo joins into this paragraph shows only while it is live.
    for (const source of this.joinedFrom.get(paragraphId) ?? []) this.pending.add(source);
    for (const target of this.targetsOf.get(paragraphId) ?? []) affected.add(target);
    affected.delete(paragraphId);
    return affected;
  }

  /** Place the following text of every waiting source, and report the views that changed. */
  settle(): void {
    if (this.pending.size === 0) return;
    for (const source of this.readsOtherSources)
      if (this.sources.has(source)) this.pending.add(source);
    this.readsOtherSources.clear();
    const sources = [...this.pending];
    const own = [...this.ownChanges];
    this.pending.clear();
    this.ownChanges.clear();
    const changed = this.relocate(sources);
    for (const source of own)
      for (const target of this.targetsOf.get(source) ?? []) changed.add(target);
    if (changed.size > 0) this.viewsChanged(changed);
  }

  /** What a paragraph shows, read from its text and the index. */
  shown(paragraphId: LogicalId, text: Y.Text): ShownText {
    this.settle();
    const identities = this.identitiesOf(paragraphId, text);
    const hidden = new Set<number>();
    const seen = new Set<Identity>();
    const duplicates = new Set<number>();
    const { clients, clocks } = identities;
    // A character in its first place hides behind a copy of it in this paragraph too: a join
    // can bring a copy into the paragraph that still holds what it copies.
    const ownCopies = copiesIn(identities);
    // Characters come in runs of consecutive identities. Most runs share no character with
    // a copy in another paragraph, so one lookup per run settles all of their characters.
    for (let start = 0; start < clients.length;) {
      let end = start + 1;
      while (
        end < clients.length &&
        clients[end] === clients[start] &&
        clocks[end] === clocks[end - 1]! + 1 &&
        identities.moved[end] === identities.moved[start] &&
        identities.restored[end] === identities.restored[start] &&
        identities.reput[end] === identities.reput[start]
      ) {
        end += 1;
      }
      const client = clients[start]!;
      const isCopy = isCopyAt(identities, start);
      if (client >= 0) {
        const others = (kind: 'move' | 'restore') =>
          this.index
            .overlapping(kind, client, clocks[start]!, clocks[end - 1]! + 1)
            .filter((entry) => entry.paragraph !== paragraphId);
        const moves = others('move');
        const restores = others('restore');
        if (moves.length > 0 || restores.length > 0 || isCopy) {
          const from = clocks[start]!;
          // Which holder comes later decides only for a copy.
          const self = isCopy ? paragraphId : null;
          // With no copy a move wrote itself, a moved copy an undo put back and an undo's copy
          // show in the later holder, as two undos' copies do (`paragraph-text-reput.ts`).
          const reput = identities.reput[start] === true;
          const split =
            moves.length > 0 && (identities.restored[start] || (reput && restores.length > 0))
              ? splitReputCopies(moves, (other) => this.readIdentities(other))
              : null;
          const length = end - start;
          const move = this.coverage('move', moves, client, from, length, self);
          const restore = this.coverage('restore', restores, client, from, length, self);
          const own = split ? this.coverage('move', split.moved, client, from, length, null) : move;
          const putBack = split?.reput.length
            ? this.coverage('restore', split.reput, client, from, length, self)
            : null;
          for (let position = start; position < end; position += 1) {
            const at = position - start;
            const yields = reput && own.any[at] === 0 && restore.later[at]! > 0;
            const held = {
              move: own.any[at]! > 0,
              laterMove: move.later[at]! > 0 || yields,
              restore: restore.any[at]! > 0,
              laterRestore: restore.later[at]! > 0 || (putBack?.later[at] ?? 0) > 0,
            };
            if (this.hides(identities, position, held, seen, duplicates)) hidden.add(position);
          }
        }
        if (!isCopy && ownCopies.size > 0) {
          for (let position = start; position < end; position += 1) {
            if (ownCopies.has(identities.ids[position]!)) hidden.add(position);
          }
        }
      }
      start = end;
    }
    const outgoing = this.outgoingOf.get(paragraphId);
    if (outgoing) for (const position of positionsNow(outgoing, identities)) hidden.add(position);
    // An original whose copy shows as following text hides too. Two peers that join one
    // paragraph at once, one into the paragraph before it and one taking in the paragraph
    // after it, leave the only copy in a removed paragraph, and it shows where that one's
    // text follows.
    if (this.followingCopies.size > 0) {
      identities.ids.forEach((id, position) => {
        if (id === null || isCopyAt(identities, position)) return;
        if (this.followingCopies.has(id)) hidden.add(position);
      });
    }
    identities.deleted.forEach((deleted, position) => {
      if (deleted) hidden.add(position);
    });
    const beside = besideDuplicates(paragraphId, identities, hidden, duplicates);
    const incoming = distinctIncoming(this.incomingOf.get(paragraphId) ?? [], identities, hidden);
    return {
      identities,
      hidden,
      incoming: beside.length > 0 ? [...incoming, ...beside] : incoming,
    };
  }

  /**
   * Whether one position hides. Only other paragraphs decide: within one transaction the
   * index has not yet seen the copies this paragraph just received. A move outranks an
   * undo's copy, and either outranks a character in its first place.
   */
  private hides(
    identities: TextIdentities,
    position: number,
    /** Whether other paragraphs hold the character as a move or a restore, and one later. */
    held: {
      readonly move: boolean;
      readonly laterMove: boolean;
      readonly restore: boolean;
      readonly laterRestore: boolean;
    },
    seen: Set<Identity>,
    duplicates: Set<number>
  ): boolean {
    const id = identities.ids[position]!;
    let hide = false;
    if (isCopyAt(identities, position) && seen.has(id)) {
      duplicates.add(position);
    }
    // Another holder shows the character when one comes after this paragraph.
    if (identities.moved[position]) hide = seen.has(id) || held.laterMove;
    else if (identities.restored[position]) {
      hide = seen.has(id) || held.move || held.laterRestore;
    } else hide = held.move || held.restore;
    if (isCopyAt(identities, position)) seen.add(id);
    return hide;
  }

  /**
   * For each of `length` consecutive clocks from `from`, how many of `entries` hold it, and
   * how many of those show it instead of `paragraphId` (none for null). Each holder's order is
   * read once, and a sweep counts the rest: a peer that copies one run into many paragraphs
   * made a scan of every holder for every character cost the copies squared times the run.
   */
  private coverage(
    kind: 'move' | 'restore',
    entries: readonly { readonly run: IdentityRun; readonly paragraph: LogicalId }[],
    client: number,
    from: number,
    length: number,
    paragraphId: LogicalId | null
  ): { readonly any: Int32Array; readonly later: Int32Array } {
    const any = new Int32Array(length + 1);
    const later = new Int32Array(length + 1);
    // The texts the run's characters come from, read once per piece.
    const pieces =
      paragraphId !== null && kind === 'move' && entries.length > 0
        ? this.holders.sourceSegments(paragraphId, client, from, length)
        : [{ start: 0, end: length, source: null }];
    for (const entry of entries) {
      const first = Math.max(entry.run.start, from) - from;
      const last = Math.min(entry.run.end, from + length) - from;
      if (first >= last) continue;
      any[first]! += 1;
      any[last]! -= 1;
      if (paragraphId === null) continue;
      for (const piece of pieces) {
        const start = Math.max(first, piece.start);
        const end = Math.min(last, piece.end);
        if (start >= end) continue;
        if (this.holders.compare(entry.paragraph, paragraphId, piece.source) > 0) {
          later[start]! += 1;
          later[end]! -= 1;
        }
      }
    }
    for (let at = 1; at <= length; at += 1) {
      any[at]! += any[at - 1]!;
      later[at]! += later[at - 1]!;
    }
    return { any, later };
  }

  /** Every paragraph that holds one character, moved or in its first place. */
  holdersOf(identity: Identity): LogicalId[] {
    const parsed = parseClientClock(identity);
    return parsed ? this.index.holders(parsed.client, parsed.clock) : [];
  }

  /** Whether any paragraph holds a copy of a character of `client` in `[start, end)`. */
  holdsCopyIn(client: number, start: number, end: number): boolean {
    if (!this.index.hasCopies(client)) return false;
    return (
      this.index.overlapping('move', client, start, end).length > 0 ||
      this.index.overlapping('restore', client, start, end).length > 0
    );
  }

  /** The paragraph that shows a copy a move wrote of one character, or null. */
  private shownMovedCopy(identity: Identity): LogicalId | null {
    const parsed = parseClientClock(identity);
    if (!parsed || !this.index.hasCopies(parsed.client)) return null;
    const moved = this.index.holdersOf('move', parsed.client, parsed.clock);
    return this.holders.lastOf(moved, identity, true);
  }

  /** The paragraph that shows a copy of one character, or null when none holds a copy. */
  shownCopy(identity: Identity): LogicalId | null {
    const parsed = parseClientClock(identity);
    if (!parsed) return null;
    const { client, clock } = parsed;
    // Typing asks this of every character it was typed after; most clients have no copies.
    if (!this.index.hasCopies(client)) return null;
    const moved = this.index.holdersOf('move', client, clock);
    const restored = this.index.holdersOf('restore', client, clock);
    // As `shown` reads it: with no copy a move wrote itself, a moved copy an undo put back
    // and an undo's copy show in the later holder (`paragraph-text-reput.ts`).
    if (moved.length > 0 && restored.length > 0) {
      const reput = moved.filter((holder) => holdsOnlyReput(this.readIdentities(holder), identity));
      if (reput.length === moved.length) {
        const last = this.holders.lastOf(reput, identity, true)!;
        return this.holders.lastOf([last, ...restored], identity, false);
      }
    }
    return (
      this.holders.lastOf(moved, identity, true) ?? this.holders.lastOf(restored, identity, false)
    );
  }

  /**
   * Document order changed: which holder shows a copy, and where following text shows, can
   * change with it. Returns every paragraph whose view may have changed.
   */
  orderChanged(): Set<LogicalId> {
    const { paragraphs, runs } = this.index.contested();
    // Order decides only between two holders of one copy, so only a source that reads a
    // contested character can place its text elsewhere.
    for (const run of runs) {
      for (const entry of this.dependencies.overlapping(
        'original',
        run.client,
        run.start,
        run.end
      )) {
        this.pending.add(entry.paragraph);
      }
    }
    return paragraphs;
  }

  /** The paragraphs that show some of a source's following text. */
  targetsFor(source: LogicalId): ReadonlySet<LogicalId> {
    this.settle();
    return this.targetsOf.get(source) ?? EMPTY;
  }

  /**
   * The paragraphs that showed some of a source's following text when sources were last
   * placed. It does not place waiting sources: a placement that moves text reports its new
   * targets itself (`settle`).
   */
  placedTargetsFor(source: LogicalId): ReadonlySet<LogicalId> {
    return this.targetsOf.get(source) ?? EMPTY;
  }

  /** Forget a text's identities: a writer changed it inside a transaction. */
  invalidate(paragraphId: LogicalId): void {
    this.identities.delete(paragraphId);
    this.holders.forget(paragraphId);
    this.recent.delete(paragraphId);
    this.typedStale.add(paragraphId);
  }

  /** The identities of another paragraph's text, or null when it has none. */
  private readIdentities(paragraphId: LogicalId): TextIdentities | null {
    const text = this.textOf(paragraphId);
    return text ? this.identitiesOf(paragraphId, text) : null;
  }

  private identitiesOf(paragraphId: LogicalId, text: Y.Text): TextIdentities {
    const cached = this.identities.get(paragraphId);
    if (cached?.text === text) {
      this.touch(paragraphId);
      return cached.identities;
    }
    const identities = textIdentities(text);
    this.identities.set(paragraphId, { text, identities });
    this.touch(paragraphId);
    return identities;
  }

  /**
   * Keep a source's identities: placing following text reads every source again. Of the
   * other paragraphs, keep the ones read last.
   */
  private touch(paragraphId: LogicalId): void {
    this.recent.delete(paragraphId);
    if (this.sources.has(paragraphId)) return;
    this.recent.add(paragraphId);
    if (this.recent.size <= MAX_CACHED_IDENTITIES) return;
    const oldest = this.recent.values().next().value!;
    this.recent.delete(oldest);
    this.identities.delete(oldest);
  }

  clear(): void {
    this.identities.clear();
    this.holders.clear();
    this.recent.clear();
    this.index.clear();
    this.sources.clear();
    this.outgoingOf.clear();
    this.incomingOf.clear();
    this.targetsOf.clear();
    this.followingCopiesOf.clear();
    this.followingCopies.clear();
    this.dependencies.clear();
    this.pending.clear();
    this.ownChanges.clear();
    this.joinedFrom.clear();
    this.typedAnchored.clear();
    this.typedOf.clear();
    this.typedStale.clear();
    this.typedBuilt = false;
  }

  /** Place the following text of `sources` again. Returns the targets whose view changed. */
  private relocate(sources: readonly LogicalId[]): Set<LogicalId> {
    this.followingIdsOf.clear();
    const touched = new Set<LogicalId>();
    for (const source of sources)
      for (const target of this.targetsOf.get(source) ?? []) touched.add(target);
    const before = new Map<LogicalId, string>();
    for (const target of touched)
      before.set(target, JSON.stringify(this.incomingOf.get(target) ?? []));
    // A source hides what it passes on, so a source whose outgoing text changes changes too.
    const outgoingBefore = new Map<LogicalId, string>();
    for (const source of sources) {
      outgoingBefore.set(source, JSON.stringify(this.outgoingOf.get(source)?.positions ?? []));
    }
    const moving = new Set(sources);
    for (const target of touched) {
      const kept = (this.incomingOf.get(target) ?? []).filter(
        (following) => !moving.has(following.source)
      );
      if (kept.length > 0) this.incomingOf.set(target, kept);
      else this.incomingOf.delete(target);
    }
    // Whether each identity had a following copy before this placement: only one that gains
    // its first or loses its last copy changes what its holders show.
    const hadCopy = new Map<Identity, boolean>();
    const touch = (identity: Identity): void => {
      if (!hadCopy.has(identity)) hadCopy.set(identity, this.followingCopies.has(identity));
    };
    const place = (
      source: LogicalId,
      identities: TextIdentities,
      following: FollowingText,
      target: LogicalId,
      outgoing: Map<number, Identity | null>
    ): void => {
      const list = this.incomingOf.get(target) ?? [];
      list.push(following);
      this.incomingOf.set(target, list);
      const targets = this.targetsOf.get(source) ?? new Set();
      targets.add(target);
      this.targetsOf.set(source, targets);
      following.positions.forEach((position, at) => {
        const identity = following.identities[at] ?? null;
        outgoing.set(position, identity);
        if (identity === null || !isCopyAt(identities, position)) return;
        const copies = this.followingCopiesOf.get(source) ?? new Set<Identity>();
        if (copies.has(identity)) return;
        copies.add(identity);
        this.followingCopiesOf.set(source, copies);
        touch(identity);
        this.countFollowingCopy(identity, 1);
      });
      if (!before.has(target)) before.set(target, '[]');
    };
    // Pieces whose anchor shows only as following text, placed once the others are.
    const waiting: (WaitingPiece & { source: LogicalId; identities: TextIdentities })[] = [];
    // What each live source passes on, set once the waiting pieces are placed too.
    const outgoingBy = new Map<
      LogicalId,
      { identities: TextIdentities; outgoing: Map<number, Identity | null> }
    >();
    for (const source of sources) {
      this.targetsOf.delete(source);
      this.outgoingOf.delete(source);
      for (const identity of this.followingCopiesOf.get(source) ?? []) {
        touch(identity);
        this.countFollowingCopy(identity, -1);
      }
      this.followingCopiesOf.delete(source);
      const text = this.sources.has(source) ? this.textOf(source) : null;
      const identities = text ? this.identitiesOf(source, text) : null;
      this.dependencies.update(source, identities ? dependencyRuns(identities) : []);
      if (!identities) continue;
      const outgoing = new Map<number, Identity | null>();
      if (!this.isDeleted(source)) outgoingBy.set(source, { identities, outgoing });
      for (const { chain, ...following } of this.followingOf(source, identities)) {
        const target = following.target ?? (chain ? null : this.shownCopy(following.after));
        if (target !== null) place(source, identities, following, target, outgoing);
        else if (this.isDeleted(source)) {
          // `movedAfter`, for a deleted source, gives an anchor no copy shows.
          const after = identities.copiedAfter[following.positions[0]!] ?? [following.after];
          waiting.push({ source, identities, following, after });
        } else if (chain) {
          waiting.push({ source, identities, following, after: chain, ownSource: true });
        }
      }
    }
    // A deleted source passes nothing on (`outgoingOf`); a live one hides what it passes on.
    placeAfterFollowing(waiting, this.incomingOf, (entry, following, target) =>
      place(
        entry.source,
        entry.identities,
        following,
        target,
        outgoingBy.get(entry.source)?.outgoing ?? new Map()
      )
    );
    for (const [source, { identities, outgoing }] of outgoingBy) {
      if (outgoing.size === 0) continue;
      const positions = [...outgoing.keys()].sort((left, right) => left - right);
      this.outgoingOf.set(source, {
        positions,
        identities: positions.map((position) => outgoing.get(position) ?? null),
        items: positions.map((position) => identities.items[position]!),
      });
    }
    // Text from several sources can follow one character. Every replica shows it in one
    // order, whatever order it relocated the sources in.
    for (const target of before.keys()) {
      this.incomingOf
        .get(target)
        ?.sort(
          (left, right) =>
            (left.source < right.source ? -1 : left.source > right.source ? 1 : 0) ||
            left.positions[0]! - right.positions[0]!
        );
    }
    const changed = new Set<LogicalId>();
    for (const [source, json] of outgoingBefore) {
      if (JSON.stringify(this.outgoingOf.get(source)?.positions ?? []) !== json) {
        changed.add(source);
      }
    }
    for (const [target, json] of before) {
      if (JSON.stringify(this.incomingOf.get(target) ?? []) !== json) changed.add(target);
    }
    for (const [identity, had] of hadCopy) {
      if (had === this.followingCopies.has(identity)) continue;
      for (const holder of this.holdersOf(identity)) changed.add(holder);
    }
    return changed;
  }

  private countFollowingCopy(identity: Identity, by: 1 | -1): void {
    const count = (this.followingCopies.get(identity) ?? 0) + by;
    if (count > 0) this.followingCopies.set(identity, count);
    else this.followingCopies.delete(identity);
  }

  /**
   * The runs of a source's characters that follow a move: each starts with a character typed
   * after one whose copy shows in another paragraph, and takes the characters typed after it.
   */
  private followingOf(source: LogicalId, identities: TextIdentities, asLive?: boolean) {
    type Open = {
      source: LogicalId;
      after: Identity;
      before: boolean;
      target?: LogicalId;
      atStart?: true;
      chain?: readonly Identity[];
      positions: number[];
      identities: (Identity | null)[];
      items: string[];
    };
    const out: Open[] = [];
    let open: Open | null = null;
    const ownCopies = copiesIn(identities);
    /** Characters this paragraph holds a copy of that a move, not an undo or redo, wrote. */
    let movedCopies: Set<Identity> | null = null;
    const movedHere = (id: Identity): boolean => {
      if (!movedCopies) {
        movedCopies = new Set();
        identities.ids.forEach((other, at) => {
          if (other && identities.moved[at] && !identities.restored[at]) movedCopies!.add(other);
        });
      }
      return movedCopies.has(id);
    };
    for (let position = 0; position < identities.ids.length; position += 1) {
      const id = identities.ids[position] ?? null;
      // A character that already has a shown copy shows there, not as following text, and an
      // original goes nowhere when this paragraph holds a copy of it, which follows instead.
      const isCopy = isCopyAt(identities, position);
      // A copy an undo or redo wrote is a holder of its character itself: it follows like
      // the typing it copies while no other copy shows that character, in this paragraph or
      // another. A copy a move wrote here shows here, so the restored copy stays.
      const shownIn = id === null ? null : this.shownCopy(id);
      // A copy that adoption wrote here names what it showed after (`adoptFollowingText`): it
      // follows that character, with the rest of its item, as the typing it copies did.
      const adopted =
        identities.moved[position] &&
        (identities.anchors[position] !== null || (open !== null && !identities.starts[position]));
      const elsewhere =
        shownIn !== null &&
        !(shownIn === source && ((identities.restored[position] && !movedHere(id!)) || adopted));
      if (
        identities.deleted[position] ||
        (id !== null && (elsewhere || (!isCopy && ownCopies.has(id))))
      ) {
        open = null;
        continue;
      }
      // A split moves a suffix, so text after a character it moves always moves with it, but
      // text before that character stays where its author saw it. Text typed before a copy
      // follows it only out of a paragraph that is gone, or that a deleted table holds.
      const live = asLive ?? !this.isDeleted(source);
      // The rest of an item, and an item typed right after following text, come along. Text
      // that only may follow (`chain`) does not take along an item with anchors of its own.
      const continues: boolean =
        open !== null &&
        (!identities.starts[position] ||
          (position > 0 &&
            identities.lefts[position] === identities.ids[position - 1] &&
            !(open.chain && identities.anchors[position])));
      const anchor: Placement | undefined =
        this.leadingAnchor(source, live, identities.anchors[position]) ??
        (live || continues ? undefined : this.movedAfter(source, identities, position));
      // In a live paragraph, text whose anchors have no shown copy elsewhere can still follow
      // one of them that shows as following text (`chainAnchorsOf`).
      const chain: readonly Identity[] | undefined =
        anchor || !live || continues
          ? undefined
          : this.chainAnchors(source, identities.anchors[position]);
      // Last, text whose anchor a participant deleted follows the characters that anchor was
      // typed after, when one of them shows elsewhere (`TextIdentities.behind`).
      const behind: Placement | undefined =
        anchor || chain || !live || continues
          ? undefined
          : this.leadingAnchor(source, live, identities.behind[position]);
      const placement: Placement | undefined = anchor ?? behind;
      if (placement || chain) {
        open = {
          source,
          after: placement ? placement.identity : chain![0]!,
          before: placement ? placement.before : false,
          ...(placement?.target ? { target: placement.target } : {}),
          ...(placement?.atStart ? { atStart: true as const } : {}),
          ...(chain ? { chain } : {}),
          positions: [position],
          identities: [id],
          items: [identities.items[position]!],
        };
        out.push(open);
        continue;
      }
      if (open && continues) {
        open.positions.push(position);
        open.identities.push(id);
        open.items.push(identities.items[position]!);
        continue;
      }
      open = null;
    }
    return out satisfies FoundFollowing[];
  }

  /**
   * For each identity typed with anchors in a source, the sources that hold it so: such text
   * follows by its own anchors. Sources whose text changed are read again first.
   */
  private typedSources(): ReadonlyMap<Identity, readonly TypedOriginal[]> {
    if (!this.typedBuilt) {
      this.typedBuilt = true;
      for (const source of this.sources) this.typedStale.add(source);
    }
    for (const source of this.typedStale) this.readTyped(source);
    this.typedStale.clear();
    return this.typedAnchored;
  }

  /** Replace one source's entries in `typedAnchored` with what its text holds now. */
  private readTyped(source: LogicalId): void {
    for (const id of this.typedOf.get(source) ?? []) {
      const kept = (this.typedAnchored.get(id) ?? []).filter((entry) => entry.source !== source);
      if (kept.length > 0) this.typedAnchored.set(id, kept);
      else this.typedAnchored.delete(id);
    }
    this.typedOf.delete(source);
    const text = this.sources.has(source) ? this.textOf(source) : null;
    if (!text) return;
    const identities = this.identitiesOf(source, text);
    const ids = new Set<Identity>();
    let anchors: readonly FollowAnchor[] | null = null;
    identities.ids.forEach((id, position) => {
      if (identities.starts[position]) anchors = identities.anchors[position] ?? null;
      if (!id || isCopyAt(identities, position) || !anchors) return;
      const holders = this.typedAnchored.get(id) ?? [];
      holders.push({ source, anchors });
      this.typedAnchored.set(id, holders);
      ids.add(id);
    });
    if (ids.size > 0) this.typedOf.set(source, [...ids]);
  }

  /** A source's following text, placed as out of a live or a deleted paragraph (`behind`). */
  followingIds(source: LogicalId, live: boolean): (Identity | null)[] {
    const text = this.textOf(source);
    const runs = text ? this.followingOf(source, this.identitiesOf(source, text), live) : [];
    return runs.flatMap((run) => run.identities);
  }

  /** Whether an original typed in `source` follows by one of its anchors, as `followingOf` reads them. */
  private follows(original: TypedOriginal): boolean {
    const live = !this.isDeleted(original.source);
    return this.leadingAnchor(original.source, live, original.anchors) !== undefined;
  }

  /** Whether the original of `id` in the live paragraph `holder` shows as its following text. */
  private followsOutOf(holder: LogicalId, id: Identity): boolean {
    if (this.isDeleted(holder) || !this.sources.has(holder)) return false;
    let ids = this.followingIdsOf.get(holder);
    if (!ids) {
      const text = this.textOf(holder);
      const found = new Set<Identity>();
      if (text) {
        for (const following of this.followingOf(holder, this.identitiesOf(holder, text))) {
          // A run that waits for a chain may stay where it is: it is not known to follow.
          if (following.chain) continue;
          for (const identity of following.identities) if (identity) found.add(identity);
        }
      }
      ids = found;
      this.followingIdsOf.set(holder, ids);
    }
    return ids.has(id);
  }

  /**
   * The anchor text in `source` follows: the nearest one with a copy that shows, when that
   * copy shows in another paragraph. A copy a move wrote in `source` itself keeps the text
   * there, as a join brings back the characters a peer's Enter moved away: an anchor farther
   * back that another split moved elsewhere must not take it along. A copy an undo or redo
   * wrote in `source` can follow out itself, by the typing it copies: the next anchor decides.
   * Text typed before a character follows it only out of a paragraph that is gone, or that
   * a deleted table holds.
   */
  private leadingAnchor(
    source: LogicalId,
    live: boolean,
    anchors: readonly FollowAnchor[] | null | undefined
  ): FollowAnchor | undefined {
    for (const anchor of anchors ?? []) {
      if (anchor.before && live && !this.isGone(source)) continue;
      const target = this.shownCopy(anchor.identity);
      if (target === null) continue;
      if (target !== source) return anchor;
      if (this.shownMovedCopy(anchor.identity) === source) return undefined;
    }
    return undefined;
  }

  /** Anchors a run in the live paragraph `source` waits on (`chainAnchorsOf`). */
  private chainAnchors(
    source: LogicalId,
    anchors: readonly FollowAnchor[] | null | undefined
  ): readonly Identity[] | undefined {
    const after = chainAnchorsOf(source, anchors, {
      shownCopy: (identity) => this.shownCopy(identity),
      shownMovedCopy: (identity) => this.shownMovedCopy(identity),
      holdersOf: (identity) => this.holdersOf(identity),
      originalParagraph: this.originalParagraph,
      isDeleted: this.isDeleted,
      isSource: (paragraph) => this.sources.has(paragraph),
    });
    // Where other sources' following text shows can change with any placement.
    if (after) this.readsOtherSources.add(source);
    return after;
  }

  /**
   * In a deleted paragraph, moved text that no other paragraph holds follows the character it
   * went in after when a copy of that one shows elsewhere. Two peers join one paragraph at
   * once, one into the paragraph before it and one taking in the paragraph after it: the
   * second join's copies land in a paragraph the first deleted. Text the paragraph held from
   * the start never follows, so a paragraph deleted on purpose does not come back.
   */
  private movedAfter(
    source: LogicalId,
    identities: TextIdentities,
    position: number
  ): Placement | undefined {
    // Moved text another paragraph still holds shows there, and an original typed in another
    // source follows by its own anchors. A copy's original does not hold it back: the copy
    // that shows hides its original (`shown`), and a shown copy elsewhere stopped it already.
    const id = identities.ids[position];
    if (!id) return undefined;
    const holders = this.holdersOf(id);
    if (!isCopyAt(identities, position) && holders.length > 0) return undefined;
    // The original follows by its anchors only when one leads to a copy that shows; otherwise
    // this copy is the only place the text can show. What another source holds can change
    // this, so this source is placed again with every placement.
    this.readsOtherSources.add(source);
    const originals = this.typedSources().get(id) ?? [];
    if (originals.some((original) => original.source !== source && this.follows(original))) {
      return undefined;
    }
    // So does an original that comes along with following text of a live paragraph, typed
    // right after it without anchors of its own.
    if (holders.some((holder) => holder !== source && this.followsOutOf(holder, id))) {
      return undefined;
    }
    for (const identity of identities.copiedAfter[position] ?? []) {
      const target = this.shownCopy(identity);
      if (target !== null && target !== source) return { identity, before: false };
    }
    // Last, a copy that would show nowhere goes back to where its original stood, when that
    // paragraph is live: every paragraph around it was deleted or undone. A paragraph's own
    // text, and text a participant deleted, never come back this way.
    if (identities.moved[position]) {
      const original = this.originalParagraph(id);
      if (original !== null && original !== source && !this.isDeleted(original)) {
        return { identity: id, before: false, target: original };
      }
    }
    // What is left of a paragraph an undo took out shows where the undo joins it: at the end
    // of the paragraph before it, or at the start of the one after it. Only an undo of the
    // edit that listed it records that place, so a paragraph that a participant deleted, or
    // that held this text from the start, does not come back.
    const into = this.undoneInto(source);
    // Else it follows the character it went in after where that one shows as following text
    // only (`paragraph-text-follow-chain.ts`), as an undo puts back a character a peer's
    // join left behind in a paragraph the join deleted.
    const chained = identities.restored[position]
      ? identities.copiedAfter[position]?.[0]
      : undefined;
    const inFollowing = chained === undefined ? undefined : { identity: chained, before: false };
    if (into === null || into.paragraph === source) return inFollowing;
    const sources = this.joinedFrom.get(into.paragraph) ?? new Set<LogicalId>();
    sources.add(source);
    this.joinedFrom.set(into.paragraph, sources);
    if (this.isDeleted(into.paragraph)) return inFollowing;
    return {
      identity: id,
      before: false,
      target: into.paragraph,
      ...(into.atStart ? { atStart: true as const } : {}),
    };
  }
}
