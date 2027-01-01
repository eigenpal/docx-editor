/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Writing a routed local edit into paragraphs' shared texts.
 *
 * A paragraph's shared text can hold positions its view hides: a moved copy another
 * paragraph shows, or a character behind a copy of it. The diff runs over shown tokens only,
 * and each change is written at its token's position in the shared text, from the end back,
 * so a hidden position keeps its place between two shown ones.
 */
import * as Y from 'yjs';
import { splitJoinedEdit, storyRootOf } from './joined-edit.ts';
import {
  deleteContent,
  deleteItem,
  deleteItemIds,
  deletePositions,
  embedItemAt,
  insertAndFind,
  itemIdsAt,
  positionOfItem,
  type ItemId,
} from './yjs-items.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import {
  deletePastedOriginals,
  markPastedCut,
  type SharedClipboardMove,
} from './paragraph-text-cut-moves.ts';
import { deletedRunsOf, textDeletionsOf } from './paragraph-text-deletions.ts';
import { asLogicalId, isNextClock, type LogicalId } from './identity.ts';
import { rejectDangerousKey } from './limits.ts';
import { isRecord } from './paragraph-text-codec.ts';
import { keepShownOrder, shownInFrontOf, shownOrder } from './paragraph-text-adopted-order.ts';
import { blocksOf, groups } from './paragraph-text-blocks.ts';
import { spliceStartIn } from './paragraph-text-splice.ts';
import type { DocumentRegistry } from './registry.ts';
import {
  attributeChanges,
  diffTokens,
  tokensOfParagraph,
  tokensOfText,
  type Step,
  type Token,
} from './paragraph-text-diff.ts';
import {
  attributeSignature,
  decodeAttributes,
  encodeAttributes,
  type InlineAttributes,
} from './paragraph-text.ts';
import { deleteLeftovers, leftoverValues } from './control-value-leftovers.ts';
import { endValues, lostValues, replaceValues } from './control-value-writes.ts';
import { recordSplitPoints } from './split-points.ts';
import { diffSplits, type OldPlace, type SplitCut } from './paragraph-text-split-diff.ts';
import {
  deletedIdentities,
  deleteHiddenCopies,
  deleteUnheldNodes,
  goes,
  hiddenCopiesInPlan,
  type HeldOriginals,
} from './paragraph-text-hidden-copies.ts';
import { markMovedNode, nodesTakenOut } from './paragraph-text-moved-nodes.ts';
import {
  insertCopy,
  markMoves,
  ORIGIN_KEY,
  STAY,
  type ParagraphWrite,
} from './paragraph-text-moves.ts';
import {
  embedStandsBefore,
  isCopyAt,
  movedCopyAt,
  textIdentities,
  typedAfterMoved,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import { rebaseRevisions } from './paragraph-text-revisions.ts';
import { keepStoredWrappers } from './paragraph-text-wrapper-writes.ts';
import { formatDecidedDeletions } from './paragraph-text-decision-span.ts';
import { formatDecision } from './paragraph-text-decisions.ts';
import { writeInlineText } from './paragraph-text-view.ts';
import { positionsNow, type FollowingText } from './paragraph-text-follow.ts';
import { placeFollowingText } from './paragraph-text-placement.ts';
import type { InlinePlan } from './paragraph-text-writer.ts';
import { recordStrikesSeen, sharedDelta, withoutStrikesSeen } from './paragraph-text-strikes.ts';

/**
 * The follow attribute for text typed at `position`: the copy right before it, or at the
 * start of the text the copy right after it. Null when no copy is next to it. Typed right in
 * front of a moved copy and not after one, it names that copy, so it stays in front of it
 * when an undo takes the paragraph out, as text typed after the undone last line.
 */
export function followAnchorAt(identities: TextIdentities | null, position: number): string | null {
  if (!identities) return null;
  const next = identities.ids[position];
  if (next && movedCopyAt(identities, position) && !movedCopyAt(identities, position - 1))
    return `^${next}`;
  if (position > 0) {
    const left = identities.ids[position - 1];
    return left && isCopyAt(identities, position - 1) ? left : null;
  }
  const right = identities.ids[0];
  return right && isCopyAt(identities, 0) ? `^${right}` : null;
}

/**
 * Insert typed text. Yjs places text typed after a deletion behind the deleted characters,
 * where text typed before a peer's move of them would also be. When a copy of one of them
 * shows, the text names the character it was typed after, so it stays.
 */
export function insertTyped(
  text: Y.Text,
  position: number,
  value: string,
  attributes: Readonly<Record<string, string>>,
  identities: TextIdentities | null,
  hasShownCopy: (identity: string) => boolean
): void {
  const item = insertAndFind(text, position, value, attributes);
  if (!identities || !item || !typedAfterMoved(text, item, hasShownCopy)) return;
  textMarksOf(text.doc!).markFollow(
    item.id.client,
    item.id.clock,
    value.length,
    typedAnchor(identities, position)
  );
}

/**
 * What text typed at `position` names as the character it was typed after: the one before
 * it, or at the start the one after it. A paragraph that shows no character gives nothing to
 * name, so the text stays where it is.
 */
function typedAnchor(identities: TextIdentities, position: number): string {
  if (position > 0) return identities.ids[position - 1] ?? STAY;
  return identities.ids[0] ? `^${identities.ids[0]}` : STAY;
}

/**
 * Insert an embed, as a tab or a picture, and mark it as typed text is marked: it follows a
 * move of the character it was placed after, so it names that character too. Yjs places an
 * insert at a paragraph's end behind text a split moved away, and an unmarked tab typed there
 * followed that text into the next paragraph.
 */
function insertEmbedMarked(
  text: Y.Text,
  position: number,
  embed: object,
  attributes: Readonly<Record<string, string>>,
  /** The item an edit takes the node out of (`paragraph-text-moved-nodes.ts`). */
  movedFrom: string | undefined,
  follow: string | null = null,
  typed: {
    readonly identities: TextIdentities;
    readonly hasShownCopy: (id: string) => boolean;
  } | null = null
): void {
  const item = insertAndFind(text, position, embed, attributes);
  if (!item) return;
  if (movedFrom) markMovedNode(text.doc!, item, movedFrom);
  const anchor =
    follow ??
    (typed && typedAfterMoved(text, item, typed.hasShownCopy)
      ? typedAnchor(typed.identities, position)
      : embedStandsBefore(text, item));
  if (anchor) textMarksOf(text.doc!).markFollow(item.id.client, item.id.clock, 1, anchor);
}

/** Insert text that follows `anchor` wherever its anchor shows, and mark it so. */
export function insertFollowing(
  text: Y.Text,
  position: number,
  value: string,
  attributes: Readonly<Record<string, string>>,
  anchor: string
): void {
  const item = insertAndFind(text, position, value, attributes);
  if (item) textMarksOf(text.doc!).markFollow(item.id.client, item.id.clock, value.length, anchor);
}

/**
 * The attributes of each position of a shared text, hidden positions too, as Yjs stores them:
 * an insert compares its attributes with these and writes a marker for each that differs. A
 * strike a character is left out of (`sharedDelta`) still counts here, so an insert after it
 * carries the strike on in `b` and writes no marker that a peer's decision would not reach.
 */
function attributesByPosition(text: Y.Text): InlineAttributes[] {
  const out: InlineAttributes[] = [];
  for (const op of text.toDelta() as { insert: unknown; attributes?: InlineAttributes }[]) {
    const attributes = op.attributes ?? {};
    const length = typeof op.insert === 'string' ? op.insert.length : 1;
    for (let at = 0; at < length; at += 1) out.push(attributes);
  }
  return out;
}

/** How one attributes object changes into another, and what it changes from. */
interface AttributeChange {
  readonly changes: Record<string, string | null>;
  /** `changes` as a string, to compare two changes. */
  readonly key: string;
  /** The signature of the attributes it changes from. */
  readonly from: string;
}

/** Write `after` into a paragraph's shared text by the edit script `steps` from `before`. */
function writeParagraphText(
  text: Y.Text,
  before: readonly Token[],
  after: readonly Token[],
  steps: readonly Step[],
  identities: TextIdentities | null,
  joinIntoEmpty: boolean,
  hasShownCopy: (identity: string) => boolean,
  /** `wanted` written over `have`: `rebaseRevisions` for this paragraph. */
  rebase: (have: InlineAttributes, wanted: InlineAttributes, inserted: boolean) => InlineAttributes,
  /** The hidden characters this edit deletes as well (`lostValues`). */
  lost: ReadonlySet<string>,
  /** The items this edit takes nodes out of (`nodesTakenOut`). */
  takenOut: ReadonlyMap<string, string>
): void {
  const blocks = blocksOf(before, steps);
  // What an insert at a position takes from its left: the attributes of the item before it.
  let shared: InlineAttributes[] | null = null;
  const leftOf = (position: number): InlineAttributes => {
    if (position <= 0) return {};
    shared ??= attributesByPosition(text);
    return shared[position - 1] ?? {};
  };
  // The characters of one run share one attributes object on each side, so a comparison per
  // pair of objects, not per character, keeps a keystroke in a long paragraph cheap.
  const compared = new Map<InlineAttributes, Map<InlineAttributes, AttributeChange | null>>();
  const changeOf = (from: InlineAttributes, to: InlineAttributes): AttributeChange | null => {
    let row = compared.get(from);
    if (!row) compared.set(from, (row = new Map()));
    let change = row.get(to);
    if (change === undefined) {
      const rebased = rebase(from, to, false);
      const changes = attributeChanges(from, rebased);
      change = changes && {
        changes,
        key: JSON.stringify(changes),
        from: attributeSignature(from),
      };
      row.set(to, change);
    }
    return change;
  };
  formatDecidedDeletions(
    text,
    before,
    after,
    steps,
    (from, to) => changeOf(from, to)?.changes ?? null
  );
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    if (block.kind === 'eq') {
      // Reformat runs of positions that are adjacent and change alike, from the end back.
      const changed: (AttributeChange & { readonly position: number })[] = [];
      for (const step of block.steps as Extract<Step, { op: 'eq' }>[]) {
        const change = changeOf(before[step.before]!.attributes, after[step.after]!.attributes);
        if (change) changed.push({ ...change, position: before[step.before]!.position! });
      }
      const runs: (typeof changed)[] = [];
      for (const entry of changed) {
        const last = runs[runs.length - 1];
        const tail = last?.[last.length - 1];
        if (
          tail &&
          tail.position + 1 === entry.position &&
          tail.from === entry.from &&
          tail.key === entry.key
        ) {
          last!.push(entry);
        } else {
          runs.push([entry]);
        }
      }
      for (let at = runs.length - 1; at >= 0; at -= 1) {
        const run = runs[at]!;
        const changes = identities
          ? recordStrikesSeen(
              run[0]!.changes!,
              // The item each character stands in, not its identity: a reader compares a
              // character's own item ID, and a moved copy has its own.
              run.map(({ position }) => {
                const [client, clock] = (identities.items[position] ?? '-1:-1').split(':');
                return { client: Number(client), clock: Number(clock) };
              })
            )
          : run[0]!.changes!;
        formatDecision(text, changes, identities?.items, run);
      }
      continue;
    }
    // Insert first, then delete: a replacement stands where the text it replaces stood.
    const deletions = block.steps.filter((step) => step.op === 'del');
    const deleted = deletions.map((step) => before[step.before]!.position!);
    const inserted = block.steps
      .filter((step): step is Extract<Step, { op: 'ins' }> => step.op === 'ins')
      .map((step) => after[step.after]!);
    let position = deleted.length > 0 ? deleted[0]! : block.after;
    // Stand in front of a hidden value this edit deletes: its markers go if its author undoes
    // it, and a value inside them then loses its w:sdt (ECMA-376 Part 1 §17.5.2.31).
    if (deleted.length > 0) while (lost.has(identities?.ids[position - 1] ?? '')) position -= 1;
    const start = position;
    // Typing next to a copy names it, in case an undo of the move takes the copy's markers.
    let follow = followAnchorAt(identities, position);
    // At the start of w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), a replacement in front
    // of surviving text belongs before that text if a concurrent edit moves the paragraph.
    // Publish the existing before-character mark. A reader can also use it on redo.
    if (deletions[0]?.before === 0 && inserted.length > 0) {
      const next = before[deletions[deletions.length - 1]!.before + 1];
      const survivor = next?.position === undefined ? null : identities?.ids[next.position];
      if (survivor) follow = `^${survivor}`;
    }
    // Characters with equal attributes are one insert; each embed is its own.
    let embeds = 0;
    let left = leftOf(position);
    // An undo can restore a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) whose
    // w:t (CT_Text, §17.3.3.31) still shows in a peer's joined paragraph.
    // Put the moved text after the hidden original. If the peer restores
    // its deletion, readers follow that original to the surviving copy.
    // Keep the visible formatting above. The hidden run contributes none.
    if (joinIntoEmpty && inserted[0]?.attributes[ORIGIN_KEY] && identities) {
      const last = text.length - 1;
      const id = identities.ids[last];
      if (id && identities.restored[last] && !identities.deleted[last] && hasShownCopy(id)) {
        position = text.length;
      }
    }
    for (const group of groups(inserted, (token) =>
      typeof token.insert === 'string' ? `c${attributeSignature(token.attributes)}` : `e${embeds++}`
    )) {
      const first = {
        ...group[0]!,
        attributes: withoutStrikesSeen(rebase(left, group[0]!.attributes, true)),
      };
      left = first.attributes;
      if (typeof first.insert !== 'string') {
        const typed = identities && position === start ? { identities, hasShownCopy } : null;
        const from = 'n' in first.insert ? takenOut.get(first.insert.n) : undefined;
        insertEmbedMarked(text, position, first.insert, first.attributes, from, follow, typed);
        follow = null;
        position += 1;
        continue;
      }
      const value = group.map((token) => token.insert as string).join('');
      // A moved copy names the identity of the first character it copies.
      const source = first.attributes[ORIGIN_KEY];
      if (source) insertCopy(text, position, value, first.attributes, source);
      else if (follow) insertFollowing(text, position, value, first.attributes, follow);
      else if (position === start) {
        insertTyped(text, position, value, first.attributes, identities, hasShownCopy);
      } else text.insert(position, value, { ...first.attributes });
      follow = null;
      position += value.length;
    }
    const shift = position - start;
    for (let at = deleted.length - 1; at >= 0;) {
      let first = at;
      while (first > 0 && deleted[first - 1]! + 1 === deleted[first]!) first -= 1;
      deleteContent(text, deleted[first]! + shift, at - first + 1);
      at = first - 1;
    }
  }
}

/**
 * Write the text that follows a move into a planned paragraph as its own: a copy marked with
 * the identities of the characters it copies, so they hide where they were typed. Every source
 * keeps its characters, a deleted paragraph's too: the characters keep their follow anchors
 * there, so they follow again when an undo takes the copy out, and an undo that put deleted
 * originals back would give them none. Returns the paragraphs the text came from, and whether
 * it wrote anything: an embed it already moved can still show as incoming until the
 * transaction settles, and adopting it again writes nothing.
 */
function adoptFollowingText(
  registry: DocumentRegistry,
  paragraphId: LogicalId,
  text: Y.Text
): { readonly sources: readonly LogicalId[]; readonly wrote: boolean } {
  const view = registry.inline.viewOf(paragraphId);
  const shown = view.shown(text);
  if (shown.incoming.length === 0) return { sources: [], wrote: false };
  const { ids } = shown.identities;
  // Written where the view shows it, so the write that follows reads the paragraph in the
  // order the editor showed it.
  const placement = placeFollowingText(shown);
  // Only a displaced suffix moves inside this text. A second copy would hide
  // behind its earlier occurrence. Remove those old items after all placements.
  const displaced = itemIdsAt(
    text,
    shown.incoming.flatMap((f) => (f.displaced ? f.positions : []))
  );
  const orderOf = new Map(shown.incoming.map((following, order) => [following, order]));
  interface Placed {
    readonly following: FollowingText;
    readonly order: number;
    /**
     * The character it goes before or after; for a piece at the end, the text length, and for
     * one at the start, -1, so it goes in last, in front of every other piece.
     */
    readonly at: number;
    readonly atEnd?: true;
  }
  const placed: Placed[] = [];
  for (const [at, slot] of placement.atPosition) {
    for (const following of [...slot.before, ...slot.after]) {
      placed.push({ following, order: orderOf.get(following)!, at });
    }
  }
  for (const following of placement.atEnd) {
    placed.push({ following, order: orderOf.get(following)!, at: ids.length, atEnd: true });
  }
  for (const following of placement.atStart) {
    placed.push({ following, order: orderOf.get(following)!, at: -1, atEnd: true });
  }
  // From the end back; at one character, the text after it before the text before it, and
  // of two pieces on one side, the later first: each goes in at the same place, so the
  // pieces keep the order they show in. Pieces at the end show in order, on either side.
  const byPlace = (left: Placed, right: Placed): number =>
    right.at - left.at ||
    (left.atEnd ? 0 : Number(left.following.before)) -
      (right.atEnd ? 0 : Number(right.following.before)) ||
    right.order - left.order;
  placed.sort(byPlace);
  /** The paragraphs the text came from. */
  const sources = new Set<LogicalId>();
  /**
   * Sources whose text this adoption changed. Their cached identities name the positions
   * before the change, and a write of one in the same plan read stale hidden positions.
   */
  const changedSources = new Set<LogicalId>();
  let wrote = false;
  // Embeds this paragraph passed on to itself, by where they stood: each one deleted before a
  // place moves that place back by one.
  const movedOut: number[] = [];
  const now = (at: number): number => at - movedOut.filter((removed) => removed < at).length;
  // Many pieces can follow out of one source. Its text is read once, and again only after
  // this adoption changed it: an embed moved out, or copies written into this paragraph.
  type Delta = readonly { insert: unknown; attributes?: Record<string, unknown> }[];
  const reads = new Map<
    LogicalId,
    { readonly identities: TextIdentities; readonly delta: Delta }
  >();
  const readOf = (id: LogicalId, source: Y.Text) => {
    let read = reads.get(id);
    if (!read) {
      read = { identities: textIdentities(source), delta: sharedDelta(source) as Delta };
      reads.set(id, read);
    }
    return read;
  };
  /** What writing one piece did: where each source position it copied now stands. */
  interface Written {
    /** The piece's source positions, index for index with its `positions` when it was read. */
    readonly positions: readonly number[];
    readonly landed: ReadonlyMap<number, number>;
  }
  /** The nodes this paragraph's own text shows, as a tab that two participants' joins moved. */
  let shownEmbeds: Set<unknown> | null = null;
  const showsEmbed = (node: unknown): boolean => {
    if (!shownEmbeds) {
      shownEmbeds = new Set();
      let at = 0;
      for (const { insert } of sharedDelta(text)) {
        if (typeof insert !== 'string' && isRecord(insert) && !shown.hidden.has(at))
          shownEmbeds.add(insert.n);
        at += typeof insert === 'string' ? insert.length : 1;
      }
    }
    return node !== undefined && shownEmbeds.has(node);
  };
  /** Write one piece at `start`, in front of the character `front` or after its own anchor. */
  const adoptPiece = (
    following: FollowingText,
    start: number,
    front = following.after
  ): Written => {
    const landed = new Map<number, number>();
    const source = registry.inline.textOf(following.source);
    if (!source) return { positions: [], landed };
    const { identities: read, delta } = readOf(following.source, source);
    const positions = positionsNow(following, read);
    const identities = read.ids;
    const wanted = new Set(positions);
    // Characters are copied, so they keep showing in a live source if the copy goes. An embed
    // names one record and can stand in one place only, so it moves.
    type Piece =
      | {
          readonly kind: 'char';
          readonly value: string;
          readonly attributes: Record<string, string>;
          readonly identity: string | null;
          readonly position: number;
        }
      | {
          readonly kind: 'embed';
          readonly embed: object;
          readonly attributes: Record<string, string>;
          readonly item: Y.Item;
          readonly position: number;
        };
    const pieces: Piece[] = [];
    let position = 0;
    for (const op of delta) {
      const length = typeof op.insert === 'string' ? op.insert.length : 1;
      let encoded: Record<string, string> | null = null;
      const attributesOf = (): Record<string, string> =>
        (encoded ??= encodeAttributes(
          decodeAttributes(op.attributes, registry.limits, following.source),
          paragraphId,
          registry.limits
        ));
      if (typeof op.insert === 'string') {
        for (let offset = 0; offset < length; offset += 1) {
          if (!wanted.has(position + offset)) continue;
          pieces.push({
            kind: 'char',
            value: op.insert[offset]!,
            attributes: { ...attributesOf() },
            identity: identities[position + offset] ?? null,
            position: position + offset,
          });
        }
      } else if (wanted.has(position) && isRecord(op.insert)) {
        // Written here again, it stands twice, and two participants can each delete another one.
        // Deleted with its paragraph, it shows nowhere, and an undo looks for it where it was.
        const gone = registry.isTombstoned(asLogicalId(String(op.insert.n)));
        const stays = gone || (source !== text && showsEmbed(op.insert.n));
        const item = stays ? null : embedItemAt(source, position);
        if (item) {
          pieces.push({
            kind: 'embed',
            embed: op.insert,
            attributes: { ...attributesOf() },
            item,
            position,
          });
        }
      }
      position += length;
    }
    // One copy per run of consecutive identities with equal attributes: a copy's characters
    // take their identities from their offsets in its one insert.
    const runs: Piece[][] = [];
    for (const piece of pieces) {
      const run = runs[runs.length - 1];
      const previous = run?.[run.length - 1];
      const continues =
        piece.kind === 'char' &&
        previous?.kind === 'char' &&
        attributeSignature(previous.attributes) === attributeSignature(piece.attributes) &&
        isNextClock(previous.identity, piece.identity);
      if (continues) run!.push(piece);
      else runs.push([piece]);
    }
    let insertAt = start;
    // A copy takes the revision attributes of the character it lands after, as typing does
    // (`rebaseRevisions`), so it writes no marker for another author's revision.
    // Copies are inserted characters: a strike they take covers them, as with any insert.
    const landing = (at: number, attributes: Record<string, string>): InlineAttributes =>
      withoutStrikesSeen(
        rebaseRevisions(
          at > 0 ? (attributesByPosition(text)[at - 1] ?? {}) : {},
          attributes,
          true,
          registry.limits,
          paragraphId
        )
      );
    // What each copy shows after: the character the piece showed after, then the last
    // character copied before it. It follows that character when an undo takes the
    // characters around the copy out of this paragraph.
    let copiedAfter = following.before ? `^${front}` : following.after;
    for (const run of runs) {
      const first = run[0]!;
      const last = run[run.length - 1]!;
      const nextAfter = last.kind === 'char' && last.identity ? last.identity : copiedAfter;
      if (first.kind === 'embed') {
        copiedAfter = nextAfter;
        // Deleted first: a moved embed in the same text must never stand twice.
        const { client, clock } = first.item.id;
        const movedFrom = `${client}:${clock}`;
        const from = source === text ? positionOfItem(text, first.item) : null;
        deleteItem(source, first.item);
        reads.delete(following.source);
        changedSources.add(following.source);
        if (from !== null) {
          movedOut.push(from); // Inserts go from the end back, so other places are the same.
          if (from < insertAt) insertAt -= 1;
        }
        const attributes = landing(insertAt, first.attributes);
        insertEmbedMarked(text, insertAt, first.embed, attributes, movedFrom);
        landed.set(first.position, insertAt);
        insertAt += 1;
        continue;
      }
      const value = run.map((piece) => (piece.kind === 'char' ? piece.value : '')).join('');
      const attributes = landing(insertAt, first.attributes);
      if (first.identity) {
        const copy = insertCopy(text, insertAt, value, attributes, first.identity);
        if (copy)
          textMarksOf(text.doc!).markFollow(
            copy.id.client,
            copy.id.clock,
            value.length,
            copiedAfter
          );
      } else text.insert(insertAt, value, attributes);
      run.forEach((piece, offset) => landed.set(piece.position, insertAt + offset));
      insertAt += value.length;
      copiedAfter = nextAfter;
    }
    // This paragraph's text changed; a later piece can follow out of it too.
    reads.delete(paragraphId);
    sources.add(following.source);
    if (runs.length > 0) wrote = true;
    return { positions, landed };
  };
  /** Pieces whose character inside another piece the write did not copy. */
  const unplaced: FollowingText[] = [];
  /** Write the pieces placed inside `parent`, at the copies of their characters. */
  const adoptInside = (parent: FollowingText, written: Written): void => {
    const slots = placement.inside.get(parent);
    if (!slots) return;
    const kids: Placed[] = [];
    for (const [index, slot] of slots) {
      const position = written.positions[index];
      const at = position === undefined ? undefined : written.landed.get(position);
      for (const following of [...slot.before, ...slot.after]) {
        if (at === undefined) unplaced.push(following);
        else kids.push({ following, order: orderOf.get(following)!, at });
      }
    }
    kids.sort(byPlace);
    for (const kid of kids) {
      const start = kid.following.before ? kid.at : kid.at + 1;
      adoptInside(kid.following, adoptPiece(kid.following, start));
    }
  };
  const isGone = (node: LogicalId): boolean => registry.isTombstoned(node);
  // Read before the first write moves the places.
  const fronts = placed.map(({ following, at, atEnd }) =>
    following.before && !atEnd ? shownInFrontOf(following, at, text, shown, isGone) : undefined
  );
  for (const [index, root] of placed.entries()) {
    const start = root.atEnd ? Math.max(root.at, 0) : root.following.before ? root.at : root.at + 1;
    adoptInside(root.following, adoptPiece(root.following, now(start), fronts[index]));
  }
  // Still written, at the end: lost, the write would have typed it again without its identity.
  for (const following of unplaced) {
    adoptInside(following, adoptPiece(following, text.length));
  }
  deleteItemIds(text, displaced);
  for (const source of changedSources) registry.inline.follow.invalidate(source);
  registry.inline.follow.invalidate(paragraphId);
  registry.inline.noteDrift();
  return { sources: [...sources], wrote };
}

/**
 * Delete the hidden copies of what deleted paragraphs showed. A paragraph deleted whole keeps
 * its own text, for an undo, but a copy another paragraph holds would show in its place.
 * Runs inside the journal's transaction, while the index still describes the state before it.
 */
export function deleteCopiesOfRemoved(
  registry: DocumentRegistry,
  removed: readonly LogicalId[]
): {
  readonly held: HeldOriginals;
  readonly shown: ReadonlyMap<LogicalId, readonly string[]>;
  readonly embeds: ReadonlySet<string>;
} {
  const gone = new Set<string>();
  /** What each removed paragraph showed, for its deletion record. */
  const shownBy = new Map<LogicalId, string[]>();
  /** The records removed paragraphs embedded and showed: they go with the paragraph. */
  const embeds = new Set<string>();
  for (const id of removed) {
    const text = registry.inline.textOf(id);
    if (!text || !registry.isTombstoned(id)) continue;
    const shown = registry.inline.viewOf(id).shown(text);
    let position = 0;
    for (const op of text.toDelta() as { insert: unknown }[]) {
      if (typeof op.insert === 'string') {
        position += op.insert.length;
        continue;
      }
      const node = (op.insert as { n?: unknown } | null)?.n;
      if (typeof node === 'string' && !shown.hidden.has(position)) embeds.add(node);
      position += 1;
    }
    const showing: string[] = [];
    shown.identities.ids.forEach((identity, position) => {
      if (!identity || shown.hidden.has(position)) return;
      showing.push(identity);
      if (isCopyAt(shown.identities, position)) {
        gone.add(identity);
      }
    });
    // Text that followed a move into it showed there too, and goes with it.
    for (const following of shown.incoming) {
      for (const identity of following.identities) if (identity) showing.push(identity);
    }
    // Text that showed in another paragraph only because this one was live, as text whose
    // anchor a participant deleted (`TextIdentities.behind`), goes out of view with it. A
    // peer that moved that text into the other paragraph at the same time must not show it.
    const kept = new Set(registry.inline.follow.followingIds(id, false));
    for (const identity of registry.inline.follow.followingIds(id, true)) {
      if (identity && !kept.has(identity)) showing.push(identity);
    }
    if (showing.length > 0) shownBy.set(id, showing);
  }
  const held: { holder: LogicalId; text: Y.Text; items: ItemId[]; identities: string[] }[] = [];
  if (gone.size === 0) return { held, shown: shownBy, embeds };
  const removedSet = new Set(removed);
  const holders = new Set<LogicalId>();
  for (const identity of gone) {
    for (const holder of registry.inline.follow.holdersOf(identity)) {
      if (!removedSet.has(holder)) holders.add(holder);
    }
  }
  for (const holder of holders) {
    const text = registry.inline.textOf(holder);
    if (!text) continue;
    const identities = textIdentities(text);
    // A copy goes now: of two copies, the later in document order shows. A character in its
    // first place waits for the writes (`deleteHeldOriginals`).
    const copies: number[] = [];
    const originals: number[] = [];
    identities.ids.forEach((identity, position) => {
      if (!identity || !gone.has(identity)) return;
      if (isCopyAt(identities, position)) copies.push(position);
      else originals.push(position);
    });
    if (originals.length > 0) {
      held.push({
        holder,
        text,
        items: itemIdsAt(text, originals),
        identities: originals.map((position) => identities.ids[position]!),
      });
    }
    if (copies.length === 0) continue;
    deletePositions(text, copies);
    registry.inline.follow.invalidate(holder);
    registry.inline.noteDrift();
  }
  return { held, shown: shownBy, embeds };
}

/**
 * Delete the records removed paragraphs embedded, as a drawing with a text box, unless the
 * edit embedded them again elsewhere, as a join does, or another paragraph holds them. A peer
 * who moved one at the same time, as Enter does, then shows nothing of it; an undo of the
 * removal puts the records back with the paragraph.
 */
export function deleteEmbedsOfRemoved(
  registry: DocumentRegistry,
  embeds: ReadonlySet<string>,
  removed: readonly LogicalId[],
  written: InlineWritten
): void {
  const removedSet = new Set<string>(removed);
  for (const node of embeds) {
    if (written.embedded.has(node) || rejectDangerousKey(node)) continue;
    const id = asLogicalId(node);
    if ([...registry.inline.holdersOf(id)].some((holder) => !removedSet.has(holder))) continue;
    if (!registry.hasNode(id) || registry.isTombstoned(id)) continue;
    if (registry.listingParents(id).length === 0) registry.tombstone(id);
  }
}

/**
 * Record what an edit deleted and did not copy elsewhere (`paragraph-text-deletions.ts`): the
 * characters its writes deleted, and the text each paragraph it removed showed.
 */
export function recordDeletions(
  registry: DocumentRegistry,
  written: InlineWritten,
  removedShown: ReadonlyMap<LogicalId, readonly string[]>
): readonly string[] {
  const deleted = new Set(written.deleted);
  for (const identities of removedShown.values()) for (const id of identities) deleted.add(id);
  const runs = deletedRunsOf([...deleted].filter((id) => !written.copied.has(id)));
  return runs.length > 0 ? textDeletionsOf(registry.doc).record(runs) : [];
}

/** What one plan's writes did: the identities they copied and deleted, the records they embed. */
export interface InlineWritten {
  readonly copied: ReadonlySet<string>;
  readonly deleted: ReadonlySet<string>;
  readonly embedded: ReadonlySet<string>;
  /** The characters of an earlier cut that a paste of it copied (`markPastedCut`). */
  readonly pastedCut?: ReadonlySet<string>;
}

/** Write a plan's paragraphs. Runs inside the journal's Yjs transaction, after its records. */
export function applyInlinePlan(
  registry: DocumentRegistry,
  plan: InlinePlan,
  /** Each plan paragraph's tokens, encoded before the write began. */
  encoded: ReadonlyMap<LogicalId, Token[]> = new Map(),
  /** The paragraphs this edit removes: a join moves their text, so they are written. */
  removedHere: ReadonlySet<LogicalId> = new Set(),
  /** Where the edit split paragraphs (`diffSplits`). */
  cuts: readonly SplitCut[] = [],
  /** The id of the cut this edit pastes (`paragraph-text-cut-moves.ts`). */
  pastedCut?: SharedClipboardMove
): InlineWritten {
  const splice = plan.splice;
  const embedsAfter = new Set<string>();
  const writes: (ParagraphWrite<Token> & {
    readonly id: LogicalId;
    readonly record: Y.Map<unknown>;
    readonly text: Y.Text | null;
    readonly shownIdentities: TextIdentities | null;
    readonly hidden: ReadonlySet<number>;
  })[] = [];
  // Following text becomes its target's own first. The plan read it where it was typed too,
  // so a deleted paragraph whose following text moved is not written from that stale read.
  // A live one's view never showed it, so its plan holds only its own edits. A paragraph this
  // edit removes, and one whose text follows within itself, is written: a join that deletes it
  // moves its text, and only its write marks the join's text as copies a peer's delete hides.
  // An adoption changes the texts it takes from, and so what another planned paragraph shows:
  // an embed moving out can leave text beside a hidden duplicate, which then shows as that
  // paragraph's following text. Paragraphs adopt again until a pass writes nothing.
  const routed =
    !cuts.length && !removedHere.size && !pastedCut
      ? splitJoinedEdit(registry, plan, encoded)
      : undefined;
  const adopted = new Set<LogicalId>();
  /** The order each paragraph showed its text in, where text that follows is adopted. */
  const orders = new Map<LogicalId, readonly string[]>();
  for (const { id } of routed || cuts.length > 0 || pastedCut ? [] : plan.paragraphs) {
    const text = registry.inline.textOf(id);
    const shown = text && registry.inline.viewOf(id).shown(text);
    if (shown && shown.incoming.length > 0) orders.set(id, shownOrder(shown));
  }
  for (let pass = 0, again = !routed; again && pass <= plan.paragraphs.length; pass += 1) {
    again = false;
    for (const { id } of plan.paragraphs) {
      const text = registry.inline.textOf(id);
      if (!text) continue;
      const { sources, wrote } = adoptFollowingText(registry, id, text);
      if (wrote) again = true;
      for (const source of sources) {
        if (source === id || removedHere.has(source)) continue;
        if (registry.inline.isDeletedParagraph(source)) adopted.add(source);
      }
    }
  }
  /** Shown characters that stand elsewhere after the adoption. */
  const reordered: OldPlace[] = [];
  const keptHere = new Set<string>();
  for (const paragraph of routed ?? plan.paragraphs) {
    const { id, after } = paragraph;
    const record = registry.schema.nodes.get(id);
    if (!record || adopted.has(id)) continue;
    const tokens = Array.isArray(after)
      ? after
      : (encoded.get(id) ?? tokensOfParagraph(after, registry.limits));
    // A paragraph this edit removes shows nothing, and what its journal left in place for another
    // decision to take out keeps no embed alive: the embed goes unless another paragraph shows it.
    const removedHere = registry.isTombstoned(id);
    for (const token of tokens) {
      if (removedHere) break;
      if (typeof token.insert !== 'string' && 'n' in token.insert) embedsAfter.add(token.insert.n);
    }
    const text = registry.inline.textOf(id);
    const shown = text ? registry.inline.viewOf(id).shown(text) : null;
    const before = text
      ? tokensOfText(text, shown?.hidden, { limits: registry.limits, paragraphId: id })
      : [];
    const identities = shown?.identities.ids ?? [];
    const order = orders.get(id);
    const kept =
      text && order && keepShownOrder(order, before, tokensOfText(text), identities, tokens);
    for (const index of kept?.left ?? []) reordered.push({ paragraph: writes.length, index });
    for (const identity of kept?.copied ?? []) keptHere.add(identity);
    const written = kept?.after ?? tokens;
    const steps =
      kept?.steps.slice() ??
      diffTokens(
        before,
        tokens,
        true,
        'offset' in paragraph ? paragraph.offset : splice && spliceStartIn(paragraph.after, splice)
      );
    writes.push({
      id,
      record,
      text,
      before,
      // Preserve the inline w:sdt (CT_SdtRun, ECMA-376 Part 1 §17.5.2.31) across the splice.
      after: keepStoredWrappers(before, written, steps, registry.limits, id),
      steps,
      identities,
      shownIdentities: shown?.identities ?? null,
      hidden: shown?.hidden ?? new Set(),
    });
  }
  const holderOf = (token: Token, paragraph: number): string =>
    decodeAttributes(token.attributes, registry.limits, writes[paragraph]!.id).text?.id ?? '';
  const scopeOf = (paragraph: number): string => storyRootOf(registry, writes[paragraph]!.id);
  const moves = cuts.length > 0 || pastedCut !== undefined;
  const discarded = moves ? [] : replaceValues(registry, writes);
  const leftovers = moves ? [] : leftoverValues(registry, writes, discarded);
  const split = diffSplits(registry, writes, cuts, (index, steps) => {
    writes[index] = { ...writes[index]!, steps };
  });
  const hiddenCopies = hiddenCopiesInPlan(writes);
  const lost = new Set(lostValues(registry, writes));
  deleteLeftovers(registry, leftovers, lost);
  const copied = markMoves(
    writes,
    (token, origin) => ({ ...token, attributes: { ...token.attributes, [ORIGIN_KEY]: origin } }),
    (token) => {
      const { [ORIGIN_KEY]: _origin, ...rest } = token.attributes;
      return attributeSignature(rest);
    },
    holderOf,
    scopeOf,
    split.pairs,
    split.deleted.concat(discarded, reordered),
    keptHere
  );
  // A paste of a cut moves the cut text: what this edit did not move otherwise.
  const pastedCopies =
    pastedCut === undefined
      ? null
      : markPastedCut(registry, pastedCut.id, writes, pastedCut.landed);
  if (pastedCopies && pastedCopies.copied.size > 0) registry.inline.noteDrift();
  recordSplitPoints(writes);
  const takenOut = nodesTakenOut(writes);
  const cut = cuts.length === 1 && !pastedCut ? cuts[0] : undefined;
  const joined =
    cut &&
    !cut.products.length &&
    !cut.deleted.length &&
    cut.joined.length === 1 &&
    removedHere.has(cut.joined[0]!.paragraphId)
      ? cut.paragraphId
      : null;
  for (const write of writes) {
    const text = write.text ?? writeInlineText(write.record, []);
    writeParagraphText(
      text,
      write.before,
      write.after,
      write.steps,
      write.shownIdentities,
      write.id === joined && !write.before.length && write.hidden.has(text.length - 1),
      // A copy in this paragraph counts too: a later split can move it, and the typed text
      // must stay where its author saw it, not follow the deleted character it sits behind.
      (identity) => registry.inline.follow.shownCopy(identity) !== null,
      (have, wanted, inserted) =>
        rebaseRevisions(have, wanted, inserted, registry.limits, write.id),
      lost,
      takenOut
    );
    endValues(registry, text);
    registry.inline.follow.invalidate(write.id);
  }
  for (const { write, ids, originals } of hiddenCopies) {
    const doomed = ids.filter((_, at) => goes(originals[at]!, copied));
    if (!write.text || doomed.length === 0) continue;
    deleteItemIds(write.text, doomed);
    registry.inline.follow.invalidate(write.id);
    registry.inline.noteDrift();
  }
  deleteHiddenCopies(registry, writes, copied);
  if (pastedCopies) deletePastedOriginals(registry, pastedCopies);
  deleteUnheldNodes(registry, plan, embedsAfter);
  const deleted = new Set<string>(lost);
  for (const write of writes)
    for (const identity of deletedIdentities(write)) deleted.add(identity);
  return {
    copied,
    deleted,
    embedded: embedsAfter,
    ...(pastedCopies && pastedCopies.copied.size > 0 ? { pastedCut: pastedCopies.copied } : {}),
  };
}
