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
 * All of this reads record fields, item order, authors, and deletions, which every replica holds
 * alike. It never reads what a deleted item held.
 *
 * A paragraph can hold thousands of tabs, and a key press in it chooses again for each. So one
 * walk over a text answers for all its embeds, and the answer stays until the text changes.
 */
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import { itemIdentity, type Identity } from './paragraph-text-identity.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import { splitEntryOf, splitPointsOf } from './split-points.ts';
import { firstItem } from './yjs-items.ts';

export interface EmbedHolderReads {
  recordOf(paragraph: LogicalId): Y.Map<unknown> | undefined;
  textOf(paragraph: LogicalId): Y.Text | null;
  /** Negative when paragraph `a` comes before paragraph `b` in the document. */
  order(a: LogicalId, b: LogicalId): number;
}

/** What a paragraph's split points say: the paragraphs it was split off, and who split it. */
interface SplitLine {
  readonly sources: ReadonlySet<LogicalId>;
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
    private readonly isMoved: (item: Y.Item) => boolean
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
      if (this.author !== item.id.client) this.otherEmbed = this.embed;
      this.author = item.id.client;
      this.embed = this.at;
    } else if (!this.isMoved(item)) {
      this.text = this.at;
    }
  }
}

/** What a split took out of a text. */
interface TakenOut {
  readonly nodes: ReadonlySet<string>;
  /** Nodes an undo put back, each with the next character it put back behind it, if any. */
  readonly putBack: ReadonlyMap<string, Identity | null>;
}

/**
 * The nodes that the split which `client` made took out of `text`: those from which a walk over
 * copies and removed items meets an item that the client wrote and that is deleted. An undo can
 * put a node back without having seen that split, so those nodes are told apart.
 */
function nodesTakenOut(text: Y.Text, client: number): TakenOut {
  const marks = marksOfText(text);
  const isMoved = (item: Y.Item): boolean =>
    marks.origin('move', item.id.client, item.id.clock) !== null;
  const taken = new Set<string>();
  const putBack = new Map<string, Identity | null>();
  const embeds = new Map<Y.Item, string>();
  const seen = new Set<string>();
  const forward = new WalkEnds(client, isMoved);
  let last: Y.Item | null = null;
  for (let item = firstItem(text); item; item = item.right) {
    last = item;
    const node = item.deleted ? null : embeddedNode(item);
    // A text that embeds a node twice shows the first.
    if (node !== null && !seen.has(node)) {
      seen.add(node);
      embeds.set(item, node);
      if (marks.origin('replace', item.id.client, item.id.clock) !== null) putBack.set(node, null);
      else if (forward.meetsTaken(item.id.client)) taken.add(node);
    }
    forward.pass(item);
  }
  const backward = new WalkEnds(client, isMoved);
  /** The nearest character behind that each participant's undo put back. */
  const restored = new Map<number, Identity | null>();
  for (let item = last; item; item = item.left) {
    const node = embeds.get(item);
    if (node !== undefined) {
      if (putBack.has(node)) putBack.set(node, restored.get(item.id.client) ?? null);
      else if (backward.meetsTaken(item.id.client)) taken.add(node);
    } else if (
      !item.deleted &&
      item.content instanceof Y.ContentString &&
      marks.origin('restore', item.id.client, item.id.clock) !== null
    ) {
      restored.set(item.id.client, itemIdentity(text, item, 0));
    }
    backward.pass(item);
  }
  return { nodes: taken, putBack };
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
    const line = new Set([first, ...this.lineOf(first).sources]);
    const related = [...holders].filter(
      (holder) =>
        line.has(holder) || [...this.lineOf(holder).sources].some((source) => line.has(source))
    );
    // A paragraph and one split off it: the split shows the embed only where it took it out.
    const hidden = new Set<LogicalId>();
    for (const holder of related) {
      for (const source of this.lineOf(holder).sources) {
        if (source === holder || !holders.has(source)) continue;
        hidden.add(this.tookOut(node, holder, source) ? source : holder);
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
      const sources = new Set(splitPointsOf(record).map((point) => point.source));
      line = { sources, client: splitEntryOf(record)?.client ?? null };
      this.lines.set(paragraph, line);
    }
    return line;
  }

  /** Whether the split that created `part` took the embed of `node` out of `whole`. */
  private tookOut(node: string, part: LogicalId, whole: LogicalId): boolean {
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
    if (behind !== undefined) return behind === null || this.charactersIn(part).has(behind);
    return out.nodes.has(node);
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
