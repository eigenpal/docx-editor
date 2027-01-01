/**
 * Where a transaction split each paragraph, in the paragraphs' text before the transaction.
 *
 * A split of a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) keeps its start and moves
 * its end into new paragraphs. A collaboration writer receives the transaction as a journal
 * of tree effects, which names no split, and two readings of the result can explain it alike:
 * "Step 1." with "Step 2." pasted after it either kept "Step 1." or moved it. So the store
 * records the split itself, while the ops run.
 *
 * For each paragraph a transaction inserts into, deletes from, joins, or splits, the tracker
 * keeps, for each position of the paragraph's current text, the character or atom of the old
 * text it holds, or none for inserted text. It also keeps the old text the transaction
 * deleted, and the paragraphs a join merged in. A split then names the first old character
 * it moved: a paste over a selection deletes the selection, joins the paragraphs it spans,
 * and splits.
 *
 * States, for one transaction:
 *
 * 1. Lazy. Until an op splits a paragraph, typing does no work here. Before each insert,
 *    delete, join, or suggested merge, the tracker keeps the edited paragraph's node as the
 *    transaction found it (a lookup in the live part), and after it, the op in a log. A
 *    deletion in suggesting mode also keeps the node of the paragraph it left.
 * 2. Replay. The first `splitParagraph`, `splitParagraphMany`, or `insertFragment` builds each
 *    logged paragraph's old units from its old node, replays the log, and checks each
 *    followed paragraph's text against the live part once.
 * 3. Eager. From then on, each op is followed as it runs, and each paragraph it changes is
 *    checked against the op's result.
 * 4. Record. When the transaction publishes, each split paragraph is checked once more, and
 *    each that passes gives one record (`CanonicalSplitCut`). The record is exact or absent.
 *    A transaction that joined paragraphs without a split replays its log here, once, and
 *    each paragraph a join merged into gives a record with no cut and no new paragraphs: a
 *    deletion across paragraphs moves the joined text, and only the tracker knows which old
 *    characters it deleted and which it moved.
 *
 * A paragraph gets no record when:
 * - an earlier op of the transaction changed it before the tracker first saw it;
 * - an op it cannot follow changes its text, as an inserted tab or field does;
 * - a deletion in suggesting mode leaves text other than its own-insertion rule predicts;
 * - a fragment insert's result matches neither place the old text after the offset can take;
 * - it is split twice, or an op edits a paragraph the split created;
 * - a package write changes its part, unless the write only changes paragraphs the tracker
 *   already reads and keeps their text, as a merge of the text elements of a run does;
 * - it is longer than `MAX_TRACKED_LENGTH`, more than `MAX_TRACKED_PARAGRAPHS` paragraphs are
 *   followed, or the transaction's reads pass `MAX_CHECKED_CHARACTERS`;
 * - a check finds text other than the prediction.
 */

import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { findNode } from '../package/ooxml-edit.ts';
import type {
  CanonicalJoinedCut,
  CanonicalOldText,
  CanonicalSplitCut,
} from '../package/canonical-primitive-journal.ts';
import {
  notePastedFragment,
  splitCutSlot,
  type SplitCutSource,
} from '../package/canonical-primitive-capture.ts';
import { fragmentLanding } from './fragment-landing.ts';
import { isParagraph, segmentsOf } from './tree-op-segments.ts';
import { changedParagraphs } from './split-cut-package-edit.ts';
import { parentOf } from './tree-op-nodes.ts';
import { insertionAuthor } from './tree-op-retraction.ts';
import { paragraphModelTextOf } from './paragraph-model-text.ts';
import type { TreeDocOp, TreeOpEffect, TreeOpResult } from './tree-op-types.ts';

/** Paragraphs one transaction follows, at most. More are left without a recorded split. */
const MAX_TRACKED_PARAGRAPHS = 64;
/** Characters of one paragraph the tracker follows, at most. A longer one is not followed. */
const MAX_TRACKED_LENGTH = 1 << 20;
/** Characters one transaction's checks read, at most. Past it, nothing more is recorded. */
const MAX_CHECKED_CHARACTERS = 1 << 22;

/** The characters the trackers read while {@link splitCutCharactersReadBy} runs; else null. */
let charactersRead: { count: number } | null = null;

/** A paragraph's model text, counted for {@link splitCutCharactersReadBy}. */
function textOf(paragraph: Parameters<typeof paragraphModelTextOf>[0]): string {
  const text = paragraphModelTextOf(paragraph);
  if (charactersRead) charactersRead.count += text.length;
  return text;
}

/**
 * @internal The characters of paragraph text the split trackers read while `run` runs. Tests
 * use it to show that typing reads no text.
 */
export function splitCutCharactersReadBy(run: () => void): number {
  const outer = charactersRead;
  const counter = { count: 0 };
  charactersRead = counter;
  try {
    run();
  } finally {
    charactersRead = outer;
  }
  return counter.count;
}

/** An op the tracker replays when the transaction splits a paragraph. */
type TextOp = Extract<TreeDocOp, { op: 'insertText' | 'deleteText' | 'joinParagraphs' }>;

/** An old character or atom: its paragraph, its node, and the offset in the node. */
interface OldUnit {
  readonly paragraphId: string;
  readonly nodeId: string;
  readonly offset: number;
}

interface Tracked {
  readonly partName: string;
  units: (OldUnit | null)[];
  text: string;
  /** The first old unit the split moved, null when it moved none; undefined before a split. */
  cut: OldUnit | null | undefined;
  /** Old units the transaction deleted, in the order it deleted them. */
  deleted: OldUnit[];
  /** After a split: each joined paragraph's first old unit it moved, or null for none. */
  joinedCuts: CanonicalJoinedCut[];
  /** The paragraphs the split created, in order: they hold the text it moved. */
  products: string[];
  /** Whether a join merged another paragraph into it. */
  joins: boolean;
  valid: boolean;
}

class SplitCutTracker implements SplitCutSource {
  private readonly tracked = new Map<string, Tracked>();
  private checked = 0;
  /** Nodes earlier ops of the transaction changed, created, or deleted. */
  private readonly touched = new Set<string>();
  /** Each part as the transaction's last op left it. */
  private readonly current = new Map<string, OoxmlPart>();
  /** Parts a write the tracker cannot follow changed: none of their splits is recorded. */
  private readonly forgotten = new Set<string>();
  /** The paragraphs each split created, and the paragraph it split. */
  private readonly productOf = new Map<string, string>();
  /**
   * Each paragraph an op edits, as the transaction found it: its node before the first op
   * that edits it, or null when an earlier op already changed it.
   */
  private readonly oldNodes = new Map<string, { partName: string; node: OoxmlNode | null }>();
  /** Before the first split: the text ops to replay, in order. */
  private readonly log: {
    readonly partName: string;
    readonly op: TextOp;
    /** After a deletion in suggesting mode: the paragraph it left, read only on a split. */
    readonly shown: OoxmlNode | null;
  }[] = [];
  /** Each old paragraph's nodes, with the author of their nearest insertion, when needed. */
  private readonly authors = new Map<string, Map<string, string | null>>();
  private readonly owns: OwnInsertion = (unit, author) => {
    let authors = this.authors.get(unit.paragraphId);
    if (!authors) {
      authors = new Map();
      const node = this.oldNodes.get(unit.paragraphId)?.node;
      if (node) insertionAuthors(node, null, authors);
      this.authors.set(unit.paragraphId, authors);
    }
    return authors.get(unit.nodeId) === author;
  };
  /** The paragraphs a suggested merge addresses, between its `prepare` and its `note`. */
  private merge: { firstId: string; secondId: string } | null = null;
  /** Whether a split came: from then on each op is followed as it runs. */
  private eager = false;

  cuts(): readonly CanonicalSplitCut[] {
    // A join with no split still needs its record: the joined text moved into the first
    // paragraph, and its deleted text is known only here. Replayed once, at publish, so
    // typing does no work.
    if (!this.eager && this.log.some(({ op }) => op.op === 'joinParagraphs')) this.replay();
    const cuts: CanonicalSplitCut[] = [];
    for (const [id, entry] of this.tracked) {
      if (!entry.valid || (entry.cut === undefined && !entry.joins)) continue;
      // The transaction's last check: the paragraph holds what the tracker predicts.
      this.check(id, entry, this.current.get(entry.partName));
      if (!entry.valid) continue;
      if (entry.cut === undefined) {
        // Joined, not split: all of its old text, and the joined text it kept, stays here.
        cuts.push({
          paragraphId: id,
          nodeId: null,
          offset: 0,
          joined: joinedStaying(entry, id),
          products: [],
          deleted: runsOf(entry.deleted),
        });
        continue;
      }
      cuts.push({
        paragraphId: id,
        nodeId: entry.cut?.nodeId ?? null,
        offset: entry.cut?.offset ?? 0,
        joined: entry.joinedCuts,
        products: entry.products,
        deleted: runsOf(entry.deleted),
      });
    }
    return cuts;
  }

  /** Follow every paragraph the logged ops edited, from its old node, and check each once. */
  private replay(fallback?: OoxmlPart): void {
    this.eager = true;
    for (const { partName, op, shown } of this.log) this.follow(partName, op, shown);
    for (const [id, entry] of this.tracked) {
      if (entry.valid) this.check(id, entry, this.current.get(entry.partName) ?? fallback);
    }
  }

  /**
   * A package write changed these parts. A part stays followed when the write changed only
   * paragraphs the tracker already reads, and kept the text of each: the tracker reads old
   * text from each paragraph's node before its first op, and the rest by offsets in the
   * text, so the write changes nothing it follows. Any other write is one it cannot follow.
   */
  packageEdited(partNames: readonly string[], before: OoxmlPackage, after: OoxmlPackage): void {
    for (const name of partNames) {
      if (this.forgotten.has(name)) continue;
      const old = before.parts.get(name);
      const now = after.parts.get(name);
      if (old && now && this.keepsFollowedText(old, now)) this.current.set(name, now);
      else this.forget([name]);
    }
  }

  private keepsFollowedText(old: OoxmlPart, now: OoxmlPart): boolean {
    const changed = changedParagraphs(old.root, now.root);
    if (changed === null) return false;
    return changed.every(({ id, before, after }) => {
      if (!this.oldNodes.has(id) || !isParagraph(before) || !isParagraph(after)) return false;
      this.checked += 2;
      if (this.checked > MAX_CHECKED_CHARACTERS) return false;
      const text = textOf(before);
      this.checked += text.length * 2;
      return this.checked <= MAX_CHECKED_CHARACTERS && textOf(after) === text;
    });
  }

  forget(partNames: Iterable<string>): void {
    for (const name of partNames) this.forgotten.add(name);
    for (const entry of this.tracked.values()) {
      if (this.forgotten.has(entry.partName)) entry.valid = false;
    }
  }

  /**
   * Before an op runs: start following the paragraphs it edits, from the part as it stands.
   * A paragraph an earlier op of the transaction changed holds no old text the tracker knows.
   * Only the part before the op is read here: the op moves the part's node index to its
   * result, and a lookup in the old part would walk the whole part again.
   */
  prepare(partName: string, op: TreeDocOp, part: OoxmlPart): void {
    if (this.forgotten.has(partName)) return;
    if (op.op === 'proposeParagraphMerge') {
      // A suggested merge into the paragraph before, which joins the two when the author's
      // own suggestion made the mark between them (`note`).
      const firstId = previousParagraph(part, op.paragraphId);
      this.merge = firstId === null ? null : { firstId, secondId: op.paragraphId };
      if (this.merge) {
        this.remember(partName, part, firstId!);
        this.remember(partName, part, op.paragraphId);
        if (this.eager) {
          this.entryOf(firstId!);
          this.entryOf(op.paragraphId);
        }
      }
      return;
    }
    const target = targetOf(op);
    if (target === null) return;
    this.remember(partName, part, target);
    if (op.op === 'joinParagraphs') this.remember(partName, part, op.secondId);
    // The first split: follow every paragraph the earlier ops edited, from its old node.
    if (!this.eager && !isTextOp(op)) this.replay(part);
    if (this.eager) {
      this.entryOf(target);
      if (op.op === 'joinParagraphs') this.entryOf(op.secondId);
    }
  }

  /** Keep the paragraph's node as the transaction found it: a cheap lookup in the live part. */
  private remember(partName: string, part: OoxmlPart, id: string): void {
    if (this.oldNodes.has(id) || this.oldNodes.size >= MAX_TRACKED_PARAGRAPHS) return;
    this.oldNodes.set(id, {
      partName,
      node: this.touched.has(id) ? null : findNode(part, id),
    });
  }

  /** The paragraph's entry, started from its old node; undefined when none was kept. */
  private entryOf(id: string): Tracked | undefined {
    let entry = this.tracked.get(id);
    const old = this.oldNodes.get(id);
    if (!entry && old) {
      const budget = MAX_CHECKED_CHARACTERS - this.checked;
      entry = start(old.partName, old.node, id, budget);
      this.checked += entry.text.length + 1;
      this.tracked.set(id, entry);
    }
    return entry;
  }

  /** Apply one text op, replayed from the log. */
  private follow(partName: string, op: TextOp, shown: OoxmlNode | null): void {
    if (this.forgotten.has(partName)) return;
    if (op.op === 'joinParagraphs') {
      this.entryOf(op.firstId);
      this.entryOf(op.secondId);
      this.join(op.firstId, op.secondId);
      return;
    }
    const entry = this.entryOf(op.paragraphId);
    if (entry?.valid) applyOp(entry, op.paragraphId, op, null, null, shown, this.owns);
  }

  note(partName: string, applied: TreeDocOp, after: OoxmlPart, effect: TreeOpEffect): void {
    const op = this.asJoin(applied, effect);
    for (const id of effect.dirty) this.touched.add(id);
    for (const id of effect.created) this.touched.add(id);
    for (const id of effect.deleted) this.touched.add(id);
    if (this.forgotten.has(partName)) return;
    this.current.set(partName, after);
    if (!this.eager) {
      if (isTextOp(op)) this.log.push({ partName, op, shown: suggestedDeletion(op, after) });
      return;
    }
    const changed = new Set([...effect.dirty, ...effect.deleted]);
    const target = targetOf(op);
    if (target !== null) changed.add(target);
    // A split's record covers the paragraphs it created as the split left them.
    for (const id of changed) {
      const source = this.productOf.get(id);
      if (source !== undefined) this.invalidate(source);
    }
    if (op.op === 'joinParagraphs') {
      this.join(op.firstId, op.secondId);
      changed.add(op.secondId);
    } else if (target !== null) {
      const entry = this.tracked.get(target);
      if (entry?.valid) {
        applyOp(entry, target, op, after, effect, suggestedDeletion(op, after), this.owns);
      }
      if (entry?.valid && entry.cut !== undefined) {
        for (const id of effect.created) this.productOf.set(id, target);
      }
    }
    for (const id of changed) {
      const entry = this.tracked.get(id);
      if (entry?.valid && entry.partName === partName) this.check(id, entry, after);
    }
  }

  /** A suggested merge that removed its paragraph is a join of the two. */
  private asJoin(op: TreeDocOp, effect: TreeOpEffect): TreeDocOp {
    if (op.op !== 'proposeParagraphMerge') return op;
    const merge = this.merge;
    this.merge = null;
    return merge && effect.deleted.includes(op.paragraphId)
      ? { op: 'joinParagraphs', ...merge }
      : op;
  }

  private invalidate(id: string): void {
    const entry = this.tracked.get(id);
    if (entry) entry.valid = false;
  }

  /** The second paragraph's text, with its old units, follows the first's. */
  private join(firstId: string, secondId: string): void {
    const first = this.tracked.get(firstId);
    const second = this.tracked.get(secondId);
    if (!first?.valid) return;
    if (
      !second?.valid ||
      first.cut !== undefined ||
      second.cut !== undefined ||
      first.text.length + second.text.length > MAX_TRACKED_LENGTH
    ) {
      first.valid = false;
      return;
    }
    first.units = first.units.concat(second.units);
    first.text += second.text;
    first.deleted = first.deleted.concat(second.deleted);
    first.joins = true;
    // The second paragraph's text is the first's now: only the first's record counts.
    second.valid = false;
  }

  private check(id: string, entry: Tracked, part: OoxmlPart | undefined): void {
    this.checked += entry.text.length + 1;
    const paragraph = part === undefined ? null : findNode(part, id);
    if (
      this.checked > MAX_CHECKED_CHARACTERS ||
      !isParagraph(paragraph) ||
      textOf(paragraph) !== entry.text
    ) {
      entry.valid = false;
    }
  }
}

/** The paragraph an op edits in a way the tracker follows, or null. */
function targetOf(op: TreeDocOp): string | null {
  switch (op.op) {
    case 'insertText':
    case 'deleteText':
    case 'splitParagraph':
    case 'splitParagraphMany':
    case 'insertFragment':
      return op.paragraphId;
    case 'joinParagraphs':
      return op.firstId;
    default:
      return null;
  }
}

/**
 * The paragraph a deletion in suggesting mode left, as a node: a cheap lookup in the live part.
 * Its text, read only when a split comes, tells whether the deletion removed the text or
 * marked it deleted.
 */
function suggestedDeletion(op: TreeDocOp, after: OoxmlPart): OoxmlNode | null {
  return op.op === 'deleteText' && op.revision ? findNode(after, op.paragraphId) : null;
}

const isTextOp = (op: TreeDocOp): op is TextOp =>
  op.op === 'insertText' || op.op === 'deleteText' || op.op === 'joinParagraphs';

/** A paragraph the tracker does not follow. */
const unknownEntry = (partName: string): Tracked => ({
  partName,
  units: [],
  text: '',
  cut: undefined,
  deleted: [],
  joinedCuts: [],
  products: [],
  joins: false,
  valid: false,
});

/**
 * Follow a paragraph from its node before the transaction. Its text counts against the
 * transaction's `budget` of characters to read.
 */
function start(partName: string, paragraph: OoxmlNode | null, id: string, budget: number): Tracked {
  const unknown = unknownEntry(partName);
  if (!isParagraph(paragraph)) return unknown;
  const text = textOf(paragraph);
  if (text.length > MAX_TRACKED_LENGTH || text.length >= budget) return unknown;
  const units: (OldUnit | null)[] = new Array(text.length).fill(null);
  for (const segment of segmentsOf(paragraph)) {
    const { node } = segment;
    if (node.kind === 'textValue' && segment.end - segment.start !== node.value.length) {
      return unknown;
    }
    for (let at = segment.start; at < segment.end && at < units.length; at += 1) {
      units[at] = { paragraphId: id, nodeId: node.id, offset: at - segment.start };
    }
  }
  if (units.some((unit) => unit === null)) return unknown;
  return { ...unknown, units, text, valid: true };
}

/** Apply an op's change to the tracked text, as the op describes it. */
function applyOp(
  entry: Tracked,
  id: string,
  op: TreeDocOp,
  after: OoxmlPart | null,
  effect: TreeOpEffect | null,
  shown: OoxmlNode | null = null,
  owns: OwnInsertion = () => false
): void {
  switch (op.op) {
    case 'insertText':
      insert(entry, op.offset, op.text);
      return;
    case 'deleteText':
      if (op.revision) {
        suggestedDelete(entry, op, op.revision.author, shown, owns);
        return;
      }
      for (const unit of entry.units.slice(op.start, op.end)) if (unit) entry.deleted.push(unit);
      entry.units.splice(op.start, op.end - op.start);
      entry.text = entry.text.slice(0, op.start) + entry.text.slice(op.end);
      return;
    case 'splitParagraph':
    case 'splitParagraphMany': {
      // The op's offsets are in ascending order (`validateTreeOp`): the first is the split.
      split(entry, id, op.op === 'splitParagraph' ? op.offset : op.offsets[0]!);
      const created = after && effect ? createdAfter(after, id, effect.created) : [];
      entry.products = created.filter(isParagraph).map((node) => node.id);
      if (entry.products.length === 0) entry.valid = false;
      return;
    }
    case 'insertFragment': {
      // Content inside a named control can replace its prompt, so the offsets do not follow.
      if (after === null || effect === null || op.inside !== undefined) {
        entry.valid = false;
        return;
      }
      const paragraph = findNode(after, id);
      const now = isParagraph(paragraph) ? textOf(paragraph) : null;
      const created = createdAfter(after, id, effect.created);
      if (now === null) {
        entry.valid = false;
      } else if (created.length > 0) {
        fragmentSplit(entry, id, op, now, created);
      } else {
        // A fragment of one paragraph inserts its text at the offset, without a split.
        const head = entry.text.slice(0, op.offset);
        const tail = entry.text.slice(op.offset);
        if (!now.startsWith(head) || !now.endsWith(tail) || now.length < entry.text.length) {
          entry.valid = false;
          return;
        }
        insert(entry, op.offset, now.slice(head.length, now.length - tail.length));
      }
      return;
    }
    default:
      entry.valid = false;
  }
}

/** Whether an old unit sits in an insertion `author` suggested: the nearest `w:ins` is theirs. */
type OwnInsertion = (unit: OldUnit, author: string) => boolean;

/**
 * A deletion in suggesting mode marks text deleted (w:del, CT_RunTrackChange, §17.13.5.14)
 * and keeps it in the paragraph's text, but removes text inside the author's own insertion
 * (w:ins, CT_RunTrackChange, §17.13.5.18): text this transaction inserted, or old text whose
 * nearest insertion the author made. The paragraph the op left must show exactly that.
 */
function suggestedDelete(
  entry: Tracked,
  op: Extract<TreeDocOp, { op: 'deleteText' }>,
  author: string,
  shown: OoxmlNode | null,
  owns: OwnInsertion
): void {
  const text = isParagraph(shown) ? textOf(shown) : null;
  const units: (OldUnit | null)[] = entry.units.slice(0, op.start);
  let predicted = entry.text.slice(0, op.start);
  const removed: OldUnit[] = [];
  for (let at = op.start; at < op.end; at += 1) {
    const unit = entry.units[at] ?? null;
    if (unit === null || owns(unit, author)) {
      if (unit) removed.push(unit);
      continue;
    }
    units.push(unit);
    predicted += entry.text[at];
  }
  predicted += entry.text.slice(op.end);
  if (text !== predicted) {
    entry.valid = false;
    return;
  }
  entry.units = units.concat(entry.units.slice(op.end));
  entry.text = predicted;
  for (const unit of removed) entry.deleted.push(unit);
}

/** Each node of an old paragraph, by id, with the author of its nearest insertion. */
function insertionAuthors(
  node: OoxmlNode,
  author: string | null,
  out: Map<string, string | null>
): void {
  if (node.kind === 'textValue') {
    out.set(node.id, author);
    return;
  }
  const own = node.kind === 'revisionInsert' ? (insertionAuthor([node]) ?? '') : author;
  out.set(node.id, own);
  for (const child of node.children) insertionAuthors(child, own, out);
}

/** The length of a fragment paragraph's text, or null for another block. */
function fragmentTextLength(block: OoxmlNode | undefined): number | null {
  return block !== undefined && isParagraph(block) ? textOf(block).length : null;
}

/**
 * A fragment insert that split the paragraph: the fragment's first paragraph joins the head,
 * its other blocks follow as new blocks, and a new paragraph takes the old text after the
 * offset. That paragraph is the fragment's last block, when it is a paragraph whose mark the
 * fragment did not bring, or a paragraph of its own after the fragment, as after a table or a
 * list item. The counts of blocks and the text lengths must give one of these shapes exactly.
 */
function fragmentSplit(
  entry: Tracked,
  id: string,
  op: Extract<TreeDocOp, { op: 'insertFragment' }>,
  now: string,
  created: readonly OoxmlNode[]
): void {
  const head = entry.text.slice(0, op.offset);
  const tail = entry.text.slice(op.offset);
  const last = created[created.length - 1]!;
  const lastText = isParagraph(last) ? textOf(last) : null;
  const firstLength = fragmentTextLength(op.blocks[0]);
  // The first block joins the head when it is a paragraph; else the head stands alone.
  const joinsHead = firstLength !== null && now.length === head.length + firstLength;
  if (!now.startsWith(head) || (!joinsHead && now.length !== head.length)) {
    entry.valid = false;
    return;
  }
  const rest = op.blocks.length - (joinsHead ? 1 : 0);
  const restLast = fragmentTextLength(op.blocks[op.blocks.length - 1]);
  const intoLast =
    created.length === rest &&
    rest > 0 &&
    restLast !== null &&
    lastText !== null &&
    lastText.length === restLast + tail.length &&
    lastText.endsWith(tail);
  const ownParagraph = created.length === rest + 1 && lastText === tail;
  if (lastText === null || (!intoLast && !ownParagraph)) {
    entry.valid = false;
    return;
  }
  split(entry, id, op.offset);
  insert(entry, op.offset, now.slice(op.offset));
  entry.products = created.filter(isParagraph).map((node) => node.id);
}

/** The paragraph listed right before `id` in its parent, or null. */
function previousParagraph(part: OoxmlPart, id: string): string | null {
  const siblings = parentOf(part, id)?.children ?? [];
  const previous = siblings[siblings.findIndex((child) => child.id === id) - 1];
  return previous && isParagraph(previous) ? previous.id : null;
}

/** The blocks the op created right after `id` in its parent, in order. */
function createdAfter(part: OoxmlPart, id: string, created: readonly string[]): OoxmlNode[] {
  const parent = parentOf(part, id);
  if (!parent || created.length === 0) return [];
  const made = new Set(created);
  const siblings = parent.children;
  const blocks: OoxmlNode[] = [];
  for (let at = siblings.findIndex((child) => child.id === id) + 1; at > 0; at += 1) {
    const sibling = siblings[at];
    if (!sibling || !made.has(sibling.id)) break;
    blocks.push(sibling);
  }
  return blocks;
}

/**
 * Inserted text holds no old unit. Past `MAX_TRACKED_LENGTH` the paragraph is not followed.
 * The units are concatenated, not spread into a call: a spread of a long insert overflows
 * the call stack.
 */
function insert(entry: Tracked, at: number, text: string): void {
  if (entry.text.length + text.length > MAX_TRACKED_LENGTH) {
    entry.valid = false;
    return;
  }
  const inserted = new Array<OldUnit | null>(text.length).fill(null);
  entry.units = entry.units.slice(0, at).concat(inserted, entry.units.slice(at));
  entry.text = entry.text.slice(0, at) + text + entry.text.slice(at);
}

/**
 * The paragraph keeps its text before `at` and moves the rest: the split's cut. The text of
 * each paragraph a join merged in stays in order, so the split cuts it once too: what stood
 * before `at` stays in this paragraph, and the rest moves.
 */
function split(entry: Tracked, id: string, at: number): void {
  if (entry.cut !== undefined) {
    entry.valid = false;
    return;
  }
  const moved = entry.units.slice(at).find((unit) => unit !== null && unit.paragraphId === id);
  entry.cut = moved ?? null;
  // Each joined paragraph that still holds old text here, with the first of it that moved.
  const joined = new Map<string, OldUnit | null>();
  entry.units.forEach((unit, index) => {
    if (!unit || unit.paragraphId === id) return;
    if (!joined.has(unit.paragraphId) || (index >= at && joined.get(unit.paragraphId) === null)) {
      joined.set(unit.paragraphId, index >= at ? unit : null);
    }
  });
  entry.joinedCuts = [...joined].map(([paragraphId, unit]) => ({
    paragraphId,
    nodeId: unit?.nodeId ?? null,
    offset: unit?.offset ?? 0,
  }));
  entry.units = entry.units.slice(0, at);
  entry.text = entry.text.slice(0, at);
}

/**
 * The paragraphs a join merged into `id` that still hold old text there, in order, for a
 * paragraph no split cut: none of their old text moved on.
 */
function joinedStaying(entry: Tracked, id: string): CanonicalJoinedCut[] {
  const joined = new Set<string>();
  for (const unit of entry.units) if (unit && unit.paragraphId !== id) joined.add(unit.paragraphId);
  return [...joined].map((paragraphId) => ({ paragraphId, nodeId: null, offset: 0 }));
}

/** Old units as runs of neighbors in one text element. */
function runsOf(units: readonly OldUnit[]): CanonicalOldText[] {
  const runs: CanonicalOldText[] = [];
  for (const unit of units) {
    const last = runs[runs.length - 1];
    if (
      last &&
      last.paragraphId === unit.paragraphId &&
      last.nodeId === unit.nodeId &&
      last.offset + last.length === unit.offset
    ) {
      runs[runs.length - 1] = { ...last, length: last.length + 1 };
    } else {
      runs.push({ ...unit, length: 1 });
    }
  }
  return runs;
}

/**
 * Run one op of an observed transaction with the tracker around it: it reads the old text of
 * what the op edits before the op runs, and follows the op after it applied.
 */
export function applySplitTrackedOp(
  partName: string,
  op: TreeDocOp,
  part: OoxmlPart,
  apply: () => TreeOpResult
): TreeOpResult {
  const tracker = splitCutSlot(() => new SplitCutTracker());
  tracker?.prepare(partName, op, part);
  const result = apply();
  if (result.ok) tracker?.note(partName, op, result.part, result.effect);
  // A paste of a cut's copy names where each copied paragraph landed (`runAsPasteOfCut`).
  if (result.ok && op.op === 'insertFragment') {
    notePastedFragment(() => fragmentLanding(op, result.part, result.effect));
  }
  return result;
}

/**
 * The names of the parts a package write changed. The tracker records no split in them,
 * unless the write kept the text of every paragraph it changed and the tracker already read
 * each of those (`packageEdited`).
 */
export function forgetChangedParts(before: OoxmlPackage, after: OoxmlPackage): string[] {
  const changed: string[] = [];
  for (const [name, part] of after.parts) {
    if (before.parts.get(name) !== part) changed.push(name);
  }
  splitCutSlot(() => new SplitCutTracker())?.packageEdited(changed, before, after);
  return changed;
}
