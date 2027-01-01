/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Which paragraph shows a tab, break, or picture that concurrent splits put in several.
 *
 * A split moves the embeds behind it into the paragraph it creates: it deletes them and embeds
 * the same nodes there. Two peers that split one paragraph at once each do that, so an embed
 * behind both splits, as a picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) or a
 * tab (`w:tab`, CT_Empty, §17.3.3.32), stands in both new paragraphs. A copied character names
 * the character it copies, and shows in the paragraph whose split fell later. An embed has no
 * such name, so it showed in the first paragraph by ID, which a client ID decides.
 *
 * Each paragraph names the paragraphs it was split off (`split-points.ts`). Among paragraphs
 * split off one another or off one paragraph, the last in the document shows the embed: the
 * order of split siblings puts the later split last.
 *
 * The paragraph that was split can hold the embed too. A peer that types in a joined paragraph
 * writes copies of the joined text into it. When another peer splits it at the same time, that
 * peer writes its own copies, and takes those behind the split out again. The split shows the
 * embed then, as it shows the characters beside it. A paragraph that holds the embed in another
 * way, as where a peer dragged a picture to, keeps it.
 *
 * A split can also be joined with the next paragraph, while another peer joins that paragraph
 * to the one that was split. Both then hold copies of the joined text, with its embeds, and an
 * embed shows where the copied characters beside it show.
 *
 * All of this reads record fields, item order, authors, and deletions, which every replica holds
 * alike. It never reads what a deleted item held.
 *
 * A paragraph can hold thousands of tabs, and a key press in it chooses again for each. So one
 * walk over a text answers for all its embeds, and the answer stays until the text changes.
 */
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import { itemIdentity, type Identity } from './paragraph-text-identity.ts';
import { marksOfText, type MarkLookup } from './paragraph-text-marks.ts';
import { splitEntryOf, splitPointsOf } from './split-points.ts';
import { firstItem, structAt } from './yjs-items.ts';

export interface EmbedHolderReads {
  recordOf(paragraph: LogicalId): Y.Map<unknown> | undefined;
  textOf(paragraph: LogicalId): Y.Text | null;
  /** Negative when paragraph `a` comes before paragraph `b` in the document. */
  order(a: LogicalId, b: LogicalId): number;
  /** The paragraph that shows a moved copy of a character, or null when none does. */
  shownCopy(identity: Identity): LogicalId | null;
}

/** What a paragraph's split points say. */
interface SplitLine {
  /**
   * The paragraphs it was split off, farthest first. Each names the paragraph that the split of
   * it created: the next one here, or this paragraph itself for the last.
   */
  readonly sources: ReadonlyMap<LogicalId, LogicalId>;
  /** Who split it off. */
  readonly client: number | null;
}

/** The nearest items met on a walk over a text that end a walk from an embed. */
class WalkEnds {
  private at = 0;
  private taken = -1;
  private text = -1;
  private embed = -1;
  private author: number | null = null;
  private otherEmbed = -1;

  constructor(
    private readonly client: number,
    private readonly isCopy: (item: Y.Item) => boolean,
    /** Nodes the text embeds more than once, as concurrent joins leave them: all but one are copies. */
    private readonly repeated: ReadonlySet<string>
  ) {}

  /**
   * Whether an item that the client wrote and that is deleted stands between an embed of
   * `author` and the first item which is neither removed, nor a copy, nor an embed of `author`.
   */
  meetsTaken(author: number): boolean {
    const foreign = this.author === author ? this.otherEmbed : this.embed;
    return this.taken > Math.max(this.text, foreign);
  }

  pass(item: Y.Item): void {
    this.at += 1;
    if (item.deleted) {
      if (item.id.client === this.client) this.taken = this.at;
    } else if (!item.countable) {
      return;
    } else if (item.content instanceof Y.ContentEmbed) {
      if (this.repeated.has(embeddedNode(item) ?? '')) return;
      if (this.author !== item.id.client) this.otherEmbed = this.embed;
      this.author = item.id.client;
      this.embed = this.at;
    } else if (!this.isCopy(item)) {
      this.text = this.at;
    }
  }
}

/** What a split took out of a text. */
interface TakenOut {
  readonly nodes: ReadonlySet<string>;
  /** Nodes an undo put back, each with the next character that `firstCharactersOf` gives. */
  readonly putBack: ReadonlyMap<string, Identity | null>;
  /**
   * The copied character next to each node: in front of it, and behind it. A copy behind it of a
   * character that stands in front of it says nothing about its place.
   */
  readonly inFront: ReadonlyMap<string, Identity>;
  readonly behind: ReadonlyMap<string, Identity>;
}

/**
 * The nodes that the split which `client` made took out of `text`: those from which a walk over
 * copies and removed items meets an item that the client wrote and that is deleted. An undo can
 * put a node back without having seen that split, so those nodes are told apart.
 */
function nodesTakenOut(text: Y.Text, client: number): TakenOut {
  const marks = marksOfText(text);
  const isCopy = (item: Y.Item): boolean => {
    const { client, clock } = item.id;
    if (marks.origin('move', client, clock) !== null) return true;
    // An undo writes a copy again without its copy mark, but with the character it restores. A
    // text that is there keeps its removed items, so each replica finds that character here or not.
    const restored = marks.origin('restore', client, clock);
    return restored !== null && !!text.doc && structAt(text.doc, restored)?.parent !== text;
  };
  const taken = new Set<string>();
  const putBack = new Map<string, Identity | null>();
  const inFront = new Map<string, Identity>();
  const copyBehind = new Map<string, Identity>();
  const embeds = new Map<Y.Item, string>();
  const seen = new Set<string>();
  const repeated = nodesRepeatedIn(text);
  const forward = new WalkEnds(client, isCopy, repeated);
  let last: Y.Item | null = null;
  let near: Identity | null = null;
  let copies = false;
  const isText = (item: Y.Item): boolean =>
    !item.deleted && item.content instanceof Y.ContentString;
  for (let item = firstItem(text); item; item = item.right) {
    last = item;
    const node = item.deleted ? null : embeddedNode(item);
    // A text that embeds a node twice shows the first.
    if (node !== null && !seen.has(node)) {
      seen.add(node);
      embeds.set(item, node);
      if (near !== null) inFront.set(node, near);
      if (marks.origin('replace', item.id.client, item.id.clock) !== null) putBack.set(node, null);
      else if (forward.meetsTaken(item.id.client)) taken.add(node);
    }
    forward.pass(item);
    if (!isText(item)) continue;
    near = isCopy(item) ? itemIdentity(text, item, item.length - 1) : null;
    copies ||= near !== null;
  }
  const backward = new WalkEnds(client, isCopy, repeated);
  const firsts =
    putBack.size > 0 || (copies && embeds.size > 0) ? firstCharactersOf(text, isCopy, marks) : null;
  let behind: Identity | null = null;
  near = null;
  for (let item = last; item; item = item.left) {
    const node = embeds.get(item);
    if (node !== undefined) {
      if (near !== null) copyBehind.set(node, near);
      if (putBack.has(node)) putBack.set(node, behind);
      else if (backward.meetsTaken(item.id.client)) taken.add(node);
    } else {
      behind = firsts?.get(item) ?? behind;
    }
    backward.pass(item);
    if (isText(item)) near = isCopy(item) ? (firsts?.get(item) ?? null) : null;
  }
  return { nodes: taken, putBack, inFront, behind: copyBehind };
}

/**
 * For each item of copied or restored characters, the first of them that the text does not hold
 * before. Concurrent joins each copy the joined text, one behind the other: what stands behind
 * an embed in one copy is then the next character of that copy, not the start of the next copy.
 */
function firstCharactersOf(
  text: Y.Text,
  isCopy: (item: Y.Item) => boolean,
  marks: MarkLookup
): ReadonlyMap<Y.Item, Identity> {
  const met = new Set<Identity>();
  const firsts = new Map<Y.Item, Identity>();
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
    const counts = isCopy(item) || marks.origin('restore', item.id.client, item.id.clock) !== null;
    for (let offset = 0; offset < item.length; offset += 1) {
      const identity = itemIdentity(text, item, offset);
      if (counts && !met.has(identity) && !firsts.has(item)) firsts.set(item, identity);
      met.add(identity);
    }
  }
  return firsts;
}

/** The nodes a text embeds more than once. */
function nodesRepeatedIn(text: Y.Text): ReadonlySet<string> {
  const met = new Set<string>();
  const repeated = new Set<string>();
  for (let item = firstItem(text); item; item = item.right) {
    const node = item.deleted ? null : embeddedNode(item);
    if (node === null) continue;
    if (met.has(node)) repeated.add(node);
    met.add(node);
  }
  return repeated;
}

/** The characters a text holds. */
function charactersOf(text: Y.Text): ReadonlySet<Identity> {
  const characters = new Set<Identity>();
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
    for (let offset = 0; offset < item.length; offset += 1) {
      const identity = itemIdentity(text, item, offset);
      if (identity !== null) characters.add(identity);
    }
  }
  return characters;
}

function embeddedNode(item: Y.Item): string | null {
  const node = (item.content as { embed?: { n?: unknown } | null }).embed?.n;
  return typeof node === 'string' ? node : null;
}

/** Chooses the paragraph that shows each embed which several paragraphs hold. */
export class EmbedHolderChoice {
  private readonly lines = new Map<LogicalId, SplitLine>();
  /** For each paragraph's text, what each client's split took out of it. */
  private readonly taken = new Map<LogicalId, Map<number, TakenOut>>();
  /** For each paragraph split off one where an undo put a node back, its characters. */
  private readonly characters = new Map<LogicalId, ReadonlySet<Identity>>();

  constructor(private readonly reads: EmbedHolderReads) {}

  /** A paragraph's text or record changed. */
  forget(paragraph: LogicalId): void {
    this.lines.delete(paragraph);
    this.taken.delete(paragraph);
    this.characters.delete(paragraph);
  }

  /** The document order changed, and split points with it. */
  clear(): void {
    this.lines.clear();
    this.taken.clear();
    this.characters.clear();
  }

  /**
   * The paragraph of `holders`, all in the document, that shows the embed of `node`. `first` is
   * the first of them by ID, which shows it when no split relates it to another.
   */
  choose(node: string, holders: ReadonlySet<LogicalId>, first: LogicalId): LogicalId {
    const line = new Set([first, ...this.lineOf(first).sources.keys()]);
    const related = [...holders].filter(
      (holder) =>
        line.has(holder) ||
        [...this.lineOf(holder).sources.keys()].some((source) => line.has(source))
    );
    // A paragraph and one split off it: the split shows the embed only where it took it out.
    const hidden = new Set<LogicalId>();
    for (const holder of related) {
      for (const [source, part] of this.lineOf(holder).sources) {
        if (source === holder || !holders.has(source)) continue;
        hidden.add(this.tookOut(node, holder, source, part) ? source : holder);
      }
    }
    const showing = related.filter((holder) => !hidden.has(holder));
    return (showing.length > 0 ? showing : related).reduce((shown, holder) =>
      this.reads.order(shown, holder) < 0 ? holder : shown
    );
  }

  private lineOf(paragraph: LogicalId): SplitLine {
    let line = this.lines.get(paragraph);
    if (!line) {
      const record = this.reads.recordOf(paragraph);
      const points = splitPointsOf(record);
      const sources = new Map(
        points.map(({ source }, at) => [source, points[at + 1]?.source ?? paragraph])
      );
      line = { sources, client: splitEntryOf(record)?.client ?? null };
      this.lines.set(paragraph, line);
    }
    return line;
  }

  /**
   * Whether the split of `whole` that created `part` took the embed of `node` out of it.
   * `holder` holds the embed now: `part`, or a paragraph split off it later.
   */
  private tookOut(node: string, holder: LogicalId, whole: LogicalId, part: LogicalId): boolean {
    const { client } = this.lineOf(part);
    const text = this.reads.textOf(whole);
    if (client === null || !text) return false;
    let byClient = this.taken.get(whole);
    if (!byClient) this.taken.set(whole, (byClient = new Map()));
    let out = byClient.get(client);
    if (!out) byClient.set(client, (out = nodesTakenOut(text, client)));
    const behind = out.putBack.get(node);
    // The split paragraph keeps the node while it also holds the text behind it. Otherwise that
    // text shows out of the paragraph where the undo put it back, and the node with it.
    if (behind !== undefined) return behind === null || this.charactersIn(holder).has(behind);
    // Two joins, one of them behind the split, copy the same text and its embeds into both
    // paragraphs. The embed shows where the copied characters beside it do.
    // The split can fall between the embed and the character in front of it.
    const inFront = this.showing(out.inFront.get(node));
    const next = this.showing(out.behind.get(node));
    if (inFront === holder || next === holder) return true;
    return out.nodes.has(node) && next !== whole;
  }

  private showing(character: Identity | undefined): LogicalId | null {
    return character === undefined ? null : this.reads.shownCopy(character);
  }

  private charactersIn(paragraph: LogicalId): ReadonlySet<Identity> {
    let characters = this.characters.get(paragraph);
    if (!characters) {
      const text = this.reads.textOf(paragraph);
      characters = text ? charactersOf(text) : new Set();
      this.characters.set(paragraph, characters);
    }
    return characters;
  }
}
