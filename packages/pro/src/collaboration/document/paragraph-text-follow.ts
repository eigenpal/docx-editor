/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * All readers place each character once, even when a move leaves several copies.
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
import type { JoinBoundaries } from './join-sequences.ts';
import type * as Y from 'yjs';
import { namesNode } from './yjs-items.ts';
import { parseClientClock, type LogicalId } from './identity.ts';
import { IdentityIndex, identityRuns } from './paragraph-identity-index.ts';
import {
  isCopyAt,
  standsBehindLeft,
  typedRightAfter,
  type Identity,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import { placementAtJoin, TextJoinTargets, type TextJoinTarget } from './text-join-target.ts';
import { CopyHolderOrder } from './copy-holder-order.ts';
import { atEmptyJoin } from './empty-join-placement.ts';
import { besideDuplicates } from './paragraph-text-duplicates.ts';
import {
  chainAnchorsOf,
  placeAfterFollowing,
  type WaitingPiece,
} from './paragraph-text-follow-chain.ts';
import {
  anchorsBeyond,
  CachedIdentities,
  DeletionReads,
  byIncomingOrder,
  joinTarget,
  copiesIn,
  dependencyRuns,
  distinctIncoming,
  hideCopied,
  movedCopiesIn,
  positionsNow,
} from './paragraph-text-follow-reads.ts';
import type {
  FollowingText,
  FoundFollowing,
  OpenFollowing,
  PlacedText,
  ShownText,
} from './paragraph-text-follow-types.ts';
import { copyPlaceOf, FollowingCopies } from './paragraph-text-following-copies.ts';
import { DeletedCopies, type DeletedCopyPlace } from './paragraph-text-deleted-copies.ts';
import { ShownNeighbors } from './paragraph-text-neighbors.ts';
import { MovedNodes, NodeSides } from './paragraph-text-moved-nodes.ts';
import { MovePriorities, splitReputCopies } from './paragraph-text-reput.ts';
import { TypedOriginals, type TypedOriginal } from './paragraph-text-typed-originals.ts';

const EMPTY: ReadonlySet<LogicalId> = new Set();

/** Whether a piece has no place yet: it names itself (`deletedCopies`). */
const waits = (run: OpenFollowing) => !run.target && run.after === run.identities[0];

/** Where following text shows: by an anchor, or in a paragraph that `target` names. */
type Placement = FollowAnchor & Pick<FollowingText, 'target' | 'atStart' | 'joinRank'>;

/** Negative when paragraph `a` comes before paragraph `b` in the document. */
export type DocumentOrder = (a: LogicalId, b: LogicalId) => number;

export { positionsNow } from './paragraph-text-follow-reads.ts';
export type { FollowingText, PlacedText, ShownText } from './paragraph-text-follow-types.ts';

export class TextFollow {
  private readonly index = new IdentityIndex();
  private readonly nodes = new MovedNodes();
  private readonly priorities = new MovePriorities((id) => {
    const text = this.textOf(id);
    return text ? this.identitiesOf(id, text) : null;
  });
  /** Deleted paragraphs with text and live paragraphs with typing after moved text. */
  private readonly sources = new Set<LogicalId>();
  /** For each live source, the characters of its text that show in another paragraph. */
  private readonly outgoingOf = new Map<LogicalId, PlacedText>();
  /** For each paragraph, the deleted paragraphs whose following text it shows. */
  private readonly incomingOf = new Map<LogicalId, FollowingText[]>();
  private readonly targetsOf = new Map<LogicalId, Set<LogicalId>>();
  /**
   * The copies that following text shows. A copy that shows as following text hides its
   * original, as a moved copy does, also in the paragraph that shows it.
   */
  private readonly followingCopies = new FollowingCopies();
  /** For each source, the identities its following text depends on (`dependencyRuns`). */
  private readonly dependencies = new IdentityIndex();
  /** Defer placement until the next read so that each source moves once per transaction. */
  private readonly pending = new Set<LogicalId>();
  /** Sources whose own text changed: what their targets show changes with it. */
  private readonly ownChanges = new Set<LogicalId>();
  /** Sources whose placement read what other sources hold (`movedAfter`). */
  private readonly readsOtherSources = new Set<LogicalId>();
  /** Sources whose placement read the document order (`leadingAnchor`). */
  private readonly readsOrder = new Set<LogicalId>();
  /** For each live holder read in one `relocate`, the identities its following text shows. */
  private readonly followingIdsOf = new Map<LogicalId, ReadonlySet<Identity>>();
  private readonly joins: TextJoinTargets;
  private readonly deletions: DeletionReads;
  private readonly isDeleted: (paragraphId: LogicalId) => boolean;
  /** Keep identities only for sources and recent reads. Writers invalidate changed texts. */
  private readonly identities = new CachedIdentities((id) => this.sources.has(id));
  private readonly typed = new TypedOriginals(this.sources, (source) => {
    const text = this.textOf(source);
    return text ? this.identitiesOf(source, text) : null;
  });

  constructor(
    private readonly textOf: (paragraphId: LogicalId) => Y.Text | null,
    isDeleted: (paragraphId: LogicalId) => boolean,
    order: DocumentOrder,
    /** Paragraphs whose view changed when waiting sources were placed. */
    private readonly viewsChanged: (paragraphs: ReadonlySet<LogicalId>) => void,
    /** The paragraph whose text holds the item of an identity, deleted or not. */
    private readonly originalParagraph: (identity: Identity) => LogicalId | null,
    joinInto: (paragraphId: LogicalId) => TextJoinTarget | null = () => null,
    /** Whether a paragraph is out of the document, also by a deleted ancestor. */
    private readonly isGone: (paragraphId: LogicalId) => boolean = isDeleted,
    private readonly boundariesOf: (id: LogicalId) => JoinBoundaries | undefined = () => undefined
  ) {
    this.deletions = new DeletionReads(isDeleted);
    this.isDeleted = this.deletions.isDeleted;
    this.joins = new TextJoinTargets(joinInto, isDeleted, isGone);
    this.holders = new CopyHolderOrder(textOf, order);
  }

  private readonly neighbors = new ShownNeighbors({
    textOf: (id) => this.textOf(id),
    shownCopy: (identity) => this.shownCopy(identity),
    shownNode: (identity) => this.shownNode(identity),
    movedNodesIn: (runs) => this.nodes.within(runs),
    identitiesOf: (id, text) => this.identitiesOf(id, text),
    holdsCopyIn: (client, start, end) => this.holdsCopyIn(client, start, end),
  });

  private readonly deletedCopies = new DeletedCopies({
    textOf: (id) => this.textOf(id),
    isDeleted: (id) => this.isDeleted(id),
    shownCopy: (identity) => this.shownCopy(identity),
    paragraphOf: (item) => this.originalParagraph(item),
    isSplitOff: (source, target, copy) => this.neighbors.cameWithSplit(source, target, copy),
  });

  /** Which of two holders of one moved copy shows it (`copy-holder-order.ts`). */
  private readonly holders: CopyHolderOrder;

  /** Check a removed destination before Redo writes any part of the step. */
  canRedoJoin(source: LogicalId, edge: TextJoinTarget): boolean {
    return this.joins.canPlace(source, edge, this, this.originalParagraph);
  }

  /** The original join, before adoption redirects text to a visible copy. */
  joinOf(identity: Identity): TextJoinTarget | undefined {
    const source = this.originalParagraph(identity);
    return source ? this.joins.original(source) : undefined;
  }

  /**
   * Read one paragraph's text again. Returns the other paragraphs whose view changed now;
   * placing following text again waits for the next read (`settle`).
   */
  paragraphChanged(paragraphId: LogicalId): Set<LogicalId> {
    const text = this.textOf(paragraphId);
    const deleted = this.isDeleted(paragraphId);
    this.forgetIdentities(paragraphId);
    const identities = text ? this.identitiesOf(paragraphId, text) : null;
    const { affected, changed } = this.index.update(
      paragraphId,
      identities && !deleted ? identityRuns(identities) : []
    );
    this.priorities.indexed(paragraphId);
    const wasSource = this.sources.has(paragraphId);
    // Text typed in front of a character also follows out of a paragraph that a deleted table
    // holds (`leadingAnchor`).
    const leads = !!identities?.hasLeadingAnchors && !deleted && this.isGone(paragraphId);
    const isSource =
      !!text && !!identities && (deleted ? text.length > 0 : identities.hasAnchors || leads);
    if (isSource) this.sources.add(paragraphId);
    else this.sources.delete(paragraphId);
    this.identities.touch(paragraphId);
    // Following text depends on where characters show, so a source that reads a character
    // that came or went places its text again. A source's own change places its own, and a
    // change of its formatting changes what its targets show.
    const nodes = this.nodes.update(paragraphId, deleted ? null : identities);
    for (const run of [...changed, ...nodes]) {
      for (const entry of this.dependencies.overlapping(
        'original',
        run.client,
        run.start,
        run.end
      )) {
        this.pending.add(entry.paragraph);
      }
    }
    if (text) for (const source of this.neighbors.deletedIn(text)) this.pending.add(source);
    if (wasSource || isSource) {
      this.pending.add(paragraphId);
      this.ownChanges.add(paragraphId);
    }
    // Text an undo joins into this paragraph shows only while it is live.
    for (const source of this.joins.sourcesOf(paragraphId) ?? []) this.pending.add(source);
    for (const source of this.deletedCopies.sourcesReading(paragraphId)) this.pending.add(source);
    for (const source of this.deletions.outdated(paragraphId, deleted)) this.pending.add(source);
    for (const target of this.targetsOf.get(paragraphId) ?? []) affected.add(target);
    affected.delete(paragraphId);
    return affected;
  }

  /** Undo can unlist w:p (CT_P, ECMA-376 §17.3.1.22) before its text destination arrives. */
  undoTargetChanged(source: LogicalId): void {
    if (this.sources.has(source) && this.isDeleted(source)) this.pending.add(source);
  }

  /** Place the following text of every waiting source, and report the views that changed. */
  settle(): void {
    if (this.pending.size === 0) return;
    for (const source of this.readsOtherSources)
      if (this.sources.has(source)) this.pending.add(source);
    this.readsOtherSources.clear();
    const placements = this.joins.prepare(
      this.pending,
      (id) => {
        const text = this.sources.has(id) ? this.textOf(id) : null;
        return text ? this.identitiesOf(id, text) : null;
      },
      (identity) => this.shownCopy(identity)
    );
    const own = [...this.ownChanges];
    this.pending.clear();
    this.ownChanges.clear();
    const changed = this.relocate(placements);
    for (const source of own)
      for (const target of this.targetsOf.get(source) ?? []) changed.add(target);
    if (changed.size > 0) this.viewsChanged(changed);
  }

  /** A queued edit can follow a moved w:t (CT_Text, ECMA-376 §17.3.3.31) before placement. */
  dependsOnOtherText(id: LogicalId): boolean {
    return (
      this.pending.size > 0 ||
      this.sources.has(id) ||
      this.incomingOf.has(id) ||
      this.targetsOf.has(id) ||
      this.joins.sourcesOf(id) !== undefined ||
      this.index.holdsCopies(id)
    );
  }

  /** A paragraph can show text whose items a different paragraph holds. */
  hasIncoming(paragraphId: LogicalId): boolean {
    this.settle();
    return this.incomingOf.has(paragraphId);
  }

  /** What a paragraph shows, read from its text and the index. */
  shown(paragraphId: LogicalId, text: Y.Text, observed?: Map<string | null, string>): ShownText {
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
          const length = end - start;
          // Which holder comes later decides only for a copy.
          const self = isCopy ? paragraphId : null;
          // With no copy a move wrote itself, a moved copy an undo put back and an undo's copy
          // show in the later holder, as two undos' copies do (`paragraph-text-reput.ts`).
          const reput = identities.reput[start] === true;
          const split =
            moves.length > 0 && (identities.restored[start] || (reput && restores.length > 0))
              ? splitReputCopies(moves, from, from + length, this.priorities)
              : null;
          const move = this.holders.coverage('move', moves, client, from, length, self);
          const restore = this.holders.coverage('restore', restores, client, from, length, self);
          const own = split
            ? this.holders.coverage('move', split.moved, client, from, length, null)
            : move;
          const putBack = split?.reput.length
            ? this.holders.coverage('restore', split.reput, client, from, length, self)
            : null;
          for (let position = start; position < end; position += 1) {
            const at = position - start;
            if (!isCopy) {
              if (move.any[at]! > 0 || restore.any[at]! > 0) hidden.add(position);
              continue;
            }
            const id = identities.ids[position]!;
            if (seen.has(id)) {
              duplicates.add(position);
              hidden.add(position);
              continue;
            }
            seen.add(id);
            // Use the first position, with the priority of the whole paragraph.
            // The index supplies the other holders. It can miss local writes in this transaction.
            const local = ownCopies.get(id);
            if (local === 'move' || local === 'reput') {
              const yields = local === 'reput' && own.any[at] === 0 && restore.later[at]! > 0;
              if (move.later[at]! > 0 || yields) hidden.add(position);
            } else if (
              own.any[at]! > 0 ||
              restore.later[at]! > 0 ||
              (putBack?.later[at] ?? 0) > 0
            ) {
              hidden.add(position);
            }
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
    hideCopied(identities, hidden, this.followingCopies);
    identities.deleted.forEach((deleted, position) => {
      if (deleted) hidden.add(position);
    });
    const beside = besideDuplicates(paragraphId, text, identities, hidden, duplicates);
    const distinct = distinctIncoming(
      paragraphId,
      this.incomingOf.get(paragraphId) ?? [],
      identities,
      hidden,
      (identity) => this.followingCopies.placeOf(identity)
    );
    const incoming = atEmptyJoin(
      paragraphId,
      identities,
      hidden,
      distinct,
      this.originalParagraph,
      this.boundariesOf(paragraphId),
      observed
    );
    return {
      identities,
      hidden,
      incoming: beside.length > 0 ? [...incoming, ...beside] : incoming,
      sides: new NodeSides(text, (id) => this.textOf(id)),
    };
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

  /** The paragraph that shows a node a move wrote again, as a tab, or null. */
  private shownNode(identity: Identity): LogicalId | null {
    return this.holders.lastOf(this.nodes.holdersOf(identity), identity, false);
  }

  /** The paragraph that shows a copy of one character, or null when none holds a copy. */
  shownCopy(identity: Identity): LogicalId | null {
    const parsed = parseClientClock(identity);
    if (!parsed) return null;
    const { client, clock } = parsed;
    // Typing asks this of every character it was typed after; most clients have no copies.
    if (!this.index.hasCopies(client)) return null;
    return this.priorities.shownCopy(this.index, this.holders, identity, client, clock);
  }

  /**
   * Document order changed: which holder shows a copy, and where following text shows, can
   * change with it. Returns every paragraph whose view may have changed.
   */
  orderChanged(): Set<LogicalId> {
    const { paragraphs, runs } = this.index.contested();
    // Order decides only between two holders of one copy, so only a source that reads a
    // contested character can place its text elsewhere.
    for (const run of [...runs, ...this.nodes.contested()]) {
      for (const entry of this.dependencies.overlapping(
        'original',
        run.client,
        run.start,
        run.end
      )) {
        this.pending.add(entry.paragraph);
      }
    }
    for (const id of this.readsOrder) if (this.sources.has(id)) this.pending.add(id);
    this.readsOrder.clear();
    return paragraphs;
  }

  /** The paragraphs that show some of a source's following text. */
  targetsFor(source: LogicalId): ReadonlySet<LogicalId> {
    this.settle();
    return this.targetsOf.get(source) ?? EMPTY;
  }

  /** Last placement only. `settle` reports any targets that change later. */
  placedTargetsFor(source: LogicalId): ReadonlySet<LogicalId> {
    return this.targetsOf.get(source) ?? EMPTY;
  }

  /** Forget a text's identities: a writer changed it inside a transaction. */
  invalidate(paragraphId: LogicalId): void {
    if (this.index.holdsCopies(paragraphId)) this.priorities.invalidate(paragraphId);
    this.forgetIdentities(paragraphId);
  }

  private forgetIdentities(paragraphId: LogicalId): void {
    this.identities.delete(paragraphId);
    this.holders.forget(paragraphId);
    this.typed.changed(paragraphId);
  }

  private identitiesOf(paragraphId: LogicalId, text: Y.Text): TextIdentities {
    return this.identities.read(paragraphId, text);
  }

  clear(): void {
    this.identities.clear();
    this.holders.clear();
    this.index.clear();
    this.nodes.clear();
    this.priorities.clear();
    this.sources.clear();
    this.outgoingOf.clear();
    this.incomingOf.clear();
    this.targetsOf.clear();
    this.followingCopies.clear();
    this.dependencies.clear();
    this.pending.clear();
    this.ownChanges.clear();
    this.joins.clear();
    this.neighbors.clear();
    this.typed.clear();
    this.deletedCopies.clear();
    this.deletions.clear();
  }

  /** Place the following text of `sources` again. Returns the targets whose view changed. */
  private relocate(placements: ReadonlyMap<LogicalId, TextJoinTarget | null>): Set<LogicalId> {
    this.followingIdsOf.clear();
    this.neighbors.startPlacing();
    const touched = new Set<LogicalId>();
    for (const source of placements.keys())
      for (const target of this.targetsOf.get(source) ?? []) touched.add(target);
    const before = new Map<LogicalId, string>();
    for (const target of touched)
      before.set(target, JSON.stringify(this.incomingOf.get(target) ?? []));
    // A source hides what it passes on, so a source whose outgoing text changes changes too.
    const outgoingBefore = new Map<LogicalId, string>();
    for (const source of placements.keys()) {
      outgoingBefore.set(source, JSON.stringify(this.outgoingOf.get(source)?.positions ?? []));
    }
    for (const target of touched) {
      const kept = (this.incomingOf.get(target) ?? []).filter(
        (following) => !placements.has(following.source)
      );
      if (kept.length > 0) this.incomingOf.set(target, kept);
      else this.incomingOf.delete(target);
    }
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
      const copyPlace = copyPlaceOf(this.textOf(source), identities, following, target);
      following.positions.forEach((position, at) => {
        const identity = following.identities[at] ?? null;
        outgoing.set(position, identity);
        if (identity === null || !isCopyAt(identities, position)) return;
        this.followingCopies.add(identity, copyPlace);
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
    for (const [source, into] of placements) {
      this.deletions.reader = source;
      this.targetsOf.delete(source);
      this.outgoingOf.delete(source);
      this.followingCopies.remove(source);
      this.deletedCopies.forget(source);
      const text = this.sources.has(source) ? this.textOf(source) : null;
      const identities = text ? this.identitiesOf(source, text) : null;
      if (!identities) {
        this.dependencies.update(source, []);
        continue;
      }
      const reads = dependencyRuns(identities, into?.anchors);
      const outgoing = new Map<number, Identity | null>();
      if (!this.isDeleted(source)) outgoingBy.set(source, { identities, outgoing });
      const found = this.followingOf(source, identities, undefined, into);
      this.dependencies.update(source, [...reads, ...this.neighbors.reads(source)]);
      for (const { chain, adjoins, ...following } of found) {
        const target = following.target ?? (chain ? null : this.shownCopy(following.after));
        const at = following.positions[0]!;
        const copied = identities.copiedAfter[at];
        const anchors = copied ? null : identities.anchors[at];
        // `movedAfter` can name an anchor no copy shows. Any shown one goes before such a join.
        const behindText = following.joinRank && !following.atStart;
        const waits = target === null || (behindText && (copied ?? anchors)?.length);
        if (!waits) place(source, identities, following, target, outgoing);
        else if (this.isDeleted(source)) {
          // `movedAfter` gives an anchor no copy shows: then the characters around it count too.
          // Text that names nothing waits only for a deleted character beside it (`placeOf`).
          const named = anchors !== null || identities.moved[at];
          const near = target === null && !copied && named;
          const beside = (anchors ?? []).concat(
            near ? this.neighbors.around(source, identities, at) : []
          );
          const names = beside.map((anchor) => anchor.identity);
          const after = copied ?? (!named || names.length > 0 ? names : [following.after]);
          const before = (index: number) => beside[index]?.before === true;
          const otherwise = target !== null && { otherwise: { following, target } };
          this.readsOtherSources.add(source); // Also when no place shows yet.
          waiting.push({ source, identities, following, after, before, adjoins, ...otherwise });
        } else if (chain) {
          waiting.push({ source, identities, following, after: chain, ownSource: true, adjoins });
        }
      }
    }
    // A deleted source passes nothing on (`outgoingOf`). A live one hides what it passes on.
    const reads = {
      shownCopy: (identity: Identity) => this.shownCopy(identity),
      copyTarget: (identity: Identity) => this.followingCopies.targetOf(identity),
      identitiesOf: (piece: FollowingText) => this.nodes.onlyIn(this.textOf(piece.source), piece),
    };
    const placeWaiting = (
      { source, identities }: (typeof waiting)[number],
      following: FollowingText,
      target: LogicalId
    ): void =>
      place(source, identities, following, target, outgoingBy.get(source)?.outgoing ?? new Map());
    placeAfterFollowing(waiting, this.incomingOf, reads, placeWaiting, ({ source, following }) => {
      this.deletions.reader = source;
      const found = this.deletedCopies.placeOf(source, following.items[0]!);
      // A place beside the text itself says nothing of the text around it.
      if (found && !following.identities.includes(found.identity)) return found;
      return this.inFrontOf(source, following.positions[0]!) ?? found;
    });
    this.deletions.reader = null;
    for (const [source, { identities, outgoing }] of outgoingBy) {
      if (outgoing.size === 0) continue;
      const positions = [...outgoing.keys()].sort((left, right) => left - right);
      this.outgoingOf.set(source, {
        positions,
        identities: positions.map((position) => outgoing.get(position) ?? null),
        items: positions.map((position) => identities.items[position]!),
      });
    }
    // Text from several sources can follow one character (`byIncomingOrder`).
    for (const target of before.keys()) this.incomingOf.get(target)?.sort(byIncomingOrder);
    const changed = new Set<LogicalId>();
    for (const [source, json] of outgoingBefore) {
      if (JSON.stringify(this.outgoingOf.get(source)?.positions ?? []) !== json) {
        changed.add(source);
      }
    }
    for (const [target, json] of before) {
      if (JSON.stringify(this.incomingOf.get(target) ?? []) !== json) changed.add(target);
    }
    // What the holders of a character show changes with the place that shows a copy of it, and
    // so does what the text of its original and of its other copies shows elsewhere.
    for (const { identity, targets } of this.followingCopies.moved()) {
      for (const holder of this.holdersOf(identity)) changed.add(holder);
      for (const target of targets) changed.add(target);
      const original = this.originalParagraph(identity);
      for (const target of (original && this.targetsOf.get(original)) || []) changed.add(target);
    }
    return changed;
  }

  /**
   * The runs of a source's characters that follow a move: each starts with a character typed
   * after one whose copy shows in another paragraph, and takes the characters typed after it.
   */
  private followingOf(
    source: LogicalId,
    identities: TextIdentities,
    asLive?: boolean,
    into = this.joins.placed(source)
  ) {
    let anchored = joinTarget(into?.anchors, this, this.originalParagraph, this.isDeleted);
    const out: OpenFollowing[] = [];
    let open: OpenFollowing | null = null;
    // Where the nearest character in front shows, for moved text with no place of its own.
    let behind: Placement | undefined;
    let start = 0; // Where the item that holds the position starts.
    this.neighbors.startPass(source);
    const ownCopies = copiesIn(identities);
    const isHere = (id: Identity): boolean => (this.shownCopy(id) ?? source) === source;
    const movedHere = movedCopiesIn(identities);
    const live = asLive ?? !this.isDeleted(source);
    for (let position = 0; position < identities.ids.length; position += 1) {
      if (!live && identities.repeats.has(position)) continue; // The run goes on behind it.
      const id = identities.ids[position] ?? null;
      if (identities.starts[position]) start = position;
      // A character that already has a shown copy shows there, not as following text, and an
      // original goes nowhere when this paragraph holds a copy of it, which follows instead.
      const isCopy = isCopyAt(identities, position);
      // A copy an undo or redo wrote holds its character itself: it follows like the typing it
      // copies while no other copy shows that character. A copy a move wrote here stops it.
      const shownIn = id === null ? null : this.shownCopy(id);
      // A copy that adoption wrote here names what it showed after (`adoptFollowingText`): it
      // follows that character, with the rest of its item, as the typing it copies did.
      const adopted =
        identities.moved[position] &&
        (identities.anchors[position] !== null || (open !== null && !identities.starts[position]));
      const elsewhere =
        shownIn !== null &&
        !(shownIn === source && ((identities.restored[position] && !movedHere(id!)) || adopted));
      // After a partial delivery, a character follows the adopted copy of the one before it.
      if (elsewhere && id && shownIn && into?.joinRank?.[0] && !identities.deleted[position])
        anchored = { identity: id, target: shownIn };
      if (
        identities.deleted[position] ||
        (id !== null && (elsewhere || (!isCopy && ownCopies.has(id))))
      ) {
        open = null;
        if (elsewhere) behind = { identity: id!, before: false };
        continue;
      }
      // A split moves a suffix, so text after a character it moves always moves with it, but
      // text before that character stays where its author saw it. Text typed before a copy
      // follows it only out of a paragraph that is gone, or that a deleted table holds.
      // The rest of an item, and an item typed after following text, come along. Text that only
      // may follow (`chain`) takes along no item with anchors of its own.
      const starts = identities.starts[position];
      const leads = standsBehindLeft(identities, position, open?.items);
      const adjoins: boolean =
        open !== null &&
        (!starts ||
          (leads &&
            !(live && this.staysInFront(source, identities.anchors[position])) &&
            !(open.chain && identities.anchors[position])));
      // Behind a picture it was not typed after, it goes along only without a place of its own.
      // Joined text does not wait with typing in front of it: that goes with its paragraph.
      const continues: boolean =
        adjoins &&
        typedRightAfter(identities, position) &&
        !(identities.moved[position] && identities.starts[position] && waits(open!));
      const anchors = identities.anchors[position];
      const anchor: Placement | undefined =
        this.leadingAnchor(source, live, anchors) ??
        (live || continues
          ? undefined
          : (into && this.nodeAnchor(source, anchors, into.paragraph)) ||
            this.movedAfter(source, identities, position, into, anchored, start, behind));
      // Its anchors can also show only as following text (`chainAnchorsOf`).
      const chain: readonly Identity[] | undefined =
        anchor || continues || !anchors?.length
          ? undefined
          : live
            ? this.chainAnchors(source, anchors)
            : anchors.map(({ identity }) => identity);
      // Last, text with a deleted anchor follows what that was typed after (`behind`), and
      // typing in a joined paragraph goes beside a character that shows elsewhere.
      const unplaced: boolean =
        !anchor || (!anchor.target && this.shownCopy(anchor.identity) === null);
      const beside: Placement | undefined =
        unplaced && !continues && !live
          ? this.neighbors.beside(source, identities, position)
          : undefined;
      const placement: Placement | undefined =
        beside ??
        anchor ??
        (live && !continues && !chain && !this.staysBeside(source, anchors)
          ? (this.leadingAnchor(source, live, identities.behind[position]) ??
            this.leadingAnchor(source, true, anchorsBeyond(identities, position, isHere)))
          : undefined) ??
        (live || continues
          ? undefined
          : (this.nodeAnchor(source, anchors) ??
            // Typing that names nothing waits for the characters beside it (`deletedCopies`).
            (id === null || isCopy || into || chain
              ? undefined
              : { identity: id, before: false })));
      if (placement || chain) {
        open = {
          source,
          after: placement ? placement.identity : chain![0]!,
          before: placement ? placement.before : false,
          ...(placement?.target ? { target: placement.target } : {}),
          ...(placement?.atStart ? { atStart: true as const } : {}),
          ...(placement?.joinRank ? { joinRank: placement.joinRank } : {}),
          ...(chain && !placement ? { chain } : {}),
          ...(open && (adjoins || (leads && !live)) ? { adjoins: open.positions.at(-1)! } : {}),
          ...(placement && (placement === behind || placement === beside)
            ? { besideOnly: true as const }
            : {}),
          positions: [position],
          identities: [id],
          items: [identities.items[position]!],
        };
        out.push(open);
        // Text back in its original's place says nothing of where the text behind it stood. Text
        // that waits has no place yet, so the one in front of it still counts.
        if (placement?.target || (placement && placement.identity !== id))
          behind = placement.identity === id ? undefined : placement;
        continue;
      }
      if (open && adjoins) {
        open.positions.push(position);
        open.identities.push(id);
        open.items.push(identities.items[position]!);
        continue;
      }
      open = null;
    }
    return out satisfies FoundFollowing[];
  }

  /** A source's following text, placed as out of a live or a deleted paragraph (`behind`). */
  followingIds(source: LogicalId, live: boolean): (Identity | null)[] {
    const text = this.textOf(source);
    const runs = text ? this.followingOf(source, this.identitiesOf(source, text), live) : [];
    // Text of a deleted paragraph that only may follow (`chain`), or waits, is deleted with it.
    return runs.flatMap((run) => (!live && (run.chain || waits(run)) ? [] : run.identities));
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
  ): Placement | undefined {
    for (const anchor of anchors ?? []) {
      if (anchor.before && live && !this.isGone(source)) continue;
      const target = this.shownCopy(anchor.identity);
      if (target === null) {
        // Text an adoption wrote beside a tab or a picture names that node.
        const node = live ? this.shownNode(anchor.identity) : null;
        if (node === null) continue;
        return node === source ? undefined : { ...anchor, target: node };
      }
      if (anchor.onlyLater) {
        // An undone join or a split leaves the text in a later paragraph. A character in an
        // earlier one is on the other side of a split.
        this.readsOrder.add(source);
        if (this.holders.compare(target, source, null, null) < 0) return undefined;
      }
      if (target !== source) return anchor;
      if (this.shownMovedCopy(anchor.identity) === source) return undefined;
    }
    return undefined;
  }

  /**
   * Last, text in a deleted paragraph goes beside a node it was typed beside and a move took.
   * Typed after a node that a recorded join took `into` a paragraph, it goes there first.
   * Joined behind a paragraph that held only such nodes, it goes behind the last of them.
   */
  private nodeAnchor(
    source: LogicalId,
    anchors: readonly FollowAnchor[] | null | undefined,
    into?: LogicalId
  ): Placement | undefined {
    for (const anchor of anchors ?? []) {
      const target = into && anchor.before ? null : this.shownNode(anchor.identity);
      if (target !== null && target !== source && target === (into ?? target))
        return { ...anchor, target };
    }
    const from = into ? null : this.joins.movedBy(source);
    const node = from && this.neighbors.lastNodeOf(source, from.paragraph);
    return node ? { ...node, joinRank: from!.joinRank } : undefined;
  }

  /** Whether the nearest anchor with a shown copy shows a copy a move wrote in `source`. */
  private staysBeside(source: LogicalId, anchors: readonly FollowAnchor[] | null | undefined) {
    const shown = anchors?.find((anchor) => this.shownCopy(anchor.identity) !== null)?.identity;
    return shown !== undefined && this.shownMovedCopy(shown) === source;
  }

  /** Whether text names a character it was typed in front of, and that one shows in `source`. */
  private staysInFront(source: LogicalId, anchors: readonly FollowAnchor[] | null | undefined) {
    return anchors?.[0]?.before === true && this.staysBeside(source, anchors);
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

  /** Last, joined text of a deleted source goes in front of the next character that shows. */
  private inFrontOf(source: LogicalId, position: number): DeletedCopyPlace | undefined {
    const text = this.textOf(source);
    const identities = text && this.identitiesOf(source, text);
    if (!identities?.moved[position]) return undefined;
    for (let at = position + 1; at < identities.ids.length; at += 1) {
      const identity = identities.ids[at] ?? null;
      const target = identity === null ? null : this.shownCopy(identity);
      if (target !== null && target !== source)
        return { identity: identity!, before: true, target };
    }
    return undefined;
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
    position: number,
    into: TextJoinTarget | null,
    anchored: ReturnType<typeof joinTarget>,
    start: number,
    behind: Placement | undefined
  ): Placement | undefined {
    // Moved text another paragraph still holds shows there. A copy's original does not hold it
    // back: the copy that shows hides its original (`shown`).
    const id = identities.ids[position];
    if (!id) {
      // A picture or another node a peer moved into the paragraph goes where typing there goes.
      if (!namesNode(this.textOf(source), position)) return undefined;
      const item = identities.items[position]!;
      return placementAtJoin(source, item, into, anchored, this.isDeleted, identities, position);
    }
    const holders = this.holdersOf(id);
    if (!isCopyAt(identities, position) && holders.length > 0) return undefined;
    // Only copies share an identity with an original in another source. The dependency index
    // tracks the holders of an original, so an unrelated keystroke rechecks no empty join.
    if (isCopyAt(identities, position)) {
      this.readsOtherSources.add(source);
      // A character can also follow another source's typing without an anchor.
      if (holders.some((holder) => holder !== source && this.followsOutOf(holder, id)))
        return undefined;
    }
    // A participant can delete the start of a copied insert: the rest went in after the same.
    for (const identity of identities.copiedAfter[start] ?? []) {
      const target = this.shownCopy(identity);
      if (target !== null && target !== source) return { identity, before: false };
    }
    const node = this.neighbors.besideNode(source, identities.copiedAfter[start]);
    if (node) return node;
    // Without such a place, the copy gives way to an original that follows out of another source.
    if (isCopyAt(identities, position)) {
      const originals = this.typed.of(id);
      if (originals.some((original) => original.source !== source && this.follows(original)))
        return undefined;
    }
    // The characters it went in after can be deleted, or show only as following text: it goes
    // with the text in front of it.
    if (identities.moved[position] && behind) return behind;
    // Last, a copy that would show nowhere goes back to where its original stood, when that
    // paragraph is live: every paragraph around it was deleted or undone. A paragraph's own
    // text, and text a participant deleted, never come back this way.
    if (identities.moved[position]) {
      const original = this.originalParagraph(id);
      if (original !== null && original !== source && !this.isDeleted(original)) {
        return { identity: id, before: false, target: original };
      }
    }
    const atJoin = placementAtJoin(
      source,
      id,
      into,
      anchored,
      this.isDeleted,
      identities,
      position
    );
    // Joined text that names nothing waits for the characters beside it (`deletedCopies`).
    return (
      atJoin ?? (into || !identities.moved[position] ? atJoin : { identity: id, before: false })
    );
  }
}
