/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * One diff for a paragraph and the paragraphs a split of it created.
 *
 * A split of a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) keeps its start and moves
 * its end into the new paragraphs after it, as Enter or a paste of several paragraphs does.
 * Diffed alone, the split paragraph keeps whatever letters its new text shares with its old
 * text, wherever they stand: pasting "Item." and "X" before "Item 1. Done" kept "Item" and the
 * period, and moved the rest without them. A kept letter after moved ones then followed the
 * moved text, so every replica showed "Item" and "XItem 1.. Done".
 *
 * The content cannot tell where the split was: "Step 1." with "Step 2." pasted after it reads
 * the same whether "Step 1." stayed or moved. So the store records the split as the edit runs
 * (`split-cut-tracker.ts` in core): the first old character the split moved, the paragraphs
 * an earlier join of the edit merged in, and the old text the edit deleted, as a paste over a
 * selection deletes it. The old text before the cut that stayed is diffed with what the
 * paragraph now holds. The old text from the cut on, and what the joined paragraphs kept,
 * aligns with the new paragraphs after the paragraph and moved there, character by
 * character: its pairs go to `markMoves` as moves. The deleted text goes to `markMoves` as
 * deleted, so no other pass moves it into the pasted text. A paragraph whose split the store
 * did not record, as one an undo restores, is diffed alone.
 *
 * The record names old characters by the text nodes of the paragraph as the editor showed it.
 * The view names text that follows a move from another paragraph by that paragraph's IDs with
 * a tag, and numbers a text element that shows in several pieces, so the shared text's own
 * names miss such characters. The record therefore comes with the old text nodes of each
 * paragraph, and each old character is also found by its place in the old text.
 */
import type * as Y from 'yjs';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { diffTokens, type Step, type Token } from './paragraph-text-diff.ts';
import type { MovePair, ParagraphWrite } from './paragraph-text-moves.ts';
import { decodeAttributes } from './paragraph-text.ts';

/**
 * Comparisons the alignments of one edit make, at most. An alignment it cannot pay for pairs
 * only the common end of the moved text, and `markMoves` matches the rest.
 */
const MAX_SPLIT_ALIGN_CELLS = 1 << 22;

/** Old characters of one text element, in shared identities (`CanonicalOldText` in core). */
export interface SplitOldText {
  readonly paragraphId: LogicalId;
  readonly nodeId: LogicalId;
  readonly offset: number;
  readonly length: number;
}

/** One text node of a paragraph as the editor showed it, in order. */
export interface OldTextNode {
  readonly nodeId: LogicalId;
  readonly text: string;
}

/** The text nodes of a shown paragraph, in document order. */
export function oldTextNodesOf(paragraph: OoxmlNode): OldTextNode[] {
  const nodes: OldTextNode[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') {
      if (node.value.length > 0) nodes.push({ nodeId: node.id as LogicalId, text: node.value });
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(paragraph);
  return nodes;
}

/** Where an edit split a paragraph, in shared identities (`CanonicalSplitCut` in core). */
export interface SplitCut {
  readonly paragraphId: LogicalId;
  /** The first old character or atom of the paragraph the split moved, or null for none. */
  readonly nodeId: LogicalId | null;
  readonly offset: number;
  /**
   * Paragraphs a join of the same edit merged into it, each with the first old character the
   * split moved, or null for none: their old text before it stays in this paragraph.
   */
  readonly joined: readonly {
    readonly paragraphId: LogicalId;
    readonly nodeId: LogicalId | null;
    readonly offset: number;
  }[];
  /** The paragraphs the split created, in order: they hold the text it moved. */
  readonly products: readonly LogicalId[];
  /** Old text of these paragraphs the edit deleted. */
  readonly deleted: readonly SplitOldText[];
  /** The text nodes of each of these paragraphs as the editor showed them before the edit. */
  readonly oldText?: ReadonlyMap<LogicalId, readonly OldTextNode[]>;
}

/** What a write needs here: its paragraph, its record, and its plan. */
type SplitWrite = ParagraphWrite<Token> & {
  readonly id: LogicalId;
  readonly record: Y.Map<unknown>;
};

/** A token of one write's old text: the write's index, and the token's index in it. */
export interface OldPlace {
  readonly paragraph: number;
  readonly index: number;
}

/** The scripts and moves `diffSplits` found. */
export interface SplitDiff {
  /** Characters the split moved, as pairs for `markMoves`. */
  readonly pairs: readonly MovePair[];
  /** Old characters the edit deleted: no move takes them. */
  readonly deleted: readonly OldPlace[];
}

/**
 * The scripts of each split paragraph and the paragraphs it created, and the moves between
 * them. `replace` takes each new script, by the write's index. A cut whose old text the
 * tokens do not hold is skipped: its paragraphs are diffed alone.
 */
export function diffSplits(
  registry: DocumentRegistry,
  writes: readonly SplitWrite[],
  cuts: readonly SplitCut[],
  replace: (index: number, steps: readonly Step[]) => void
): SplitDiff {
  const pairs: MovePair[] = [];
  const deletedPlaces: OldPlace[] = [];
  if (writes.length < 2 || cuts.length === 0) return { pairs, deleted: deletedPlaces };
  const indexOf = new Map(writes.map((write, index) => [write.id, index]));
  const placesOf = new Map<number, ReadonlyMap<string, number>>();
  let oldText: SplitCut['oldText'];
  const place = (paragraph: number, nodeId: string, offset: number): number | undefined => {
    let places = placesOf.get(paragraph);
    if (!places) {
      const write = writes[paragraph]!;
      places = oldPlacesOf(registry, write, oldText?.get(write.id));
      placesOf.set(paragraph, places);
    }
    return places.get(`${offset}:${nodeId}`);
  };
  const budget = { cells: MAX_SPLIT_ALIGN_CELLS };
  for (const recorded of cuts) {
    if (recorded.oldText !== oldText) {
      oldText = recorded.oldText;
      placesOf.clear();
    }
    const source = indexOf.get(recorded.paragraphId);
    if (source === undefined || registry.isTombstoned(recorded.paragraphId)) continue;
    const write = writes[source]!;
    // A paragraph with no old text keeps nothing and moves nothing of its own: its join and
    // the split are left to `markMoves`, as before the store recorded splits.
    if (write.before.length === 0) continue;
    const cut =
      recorded.nodeId === null
        ? write.before.length
        : place(source, recorded.nodeId, recorded.offset);
    // Each joined paragraph's write, and where the split cut its old text.
    const joined = recorded.joined.map((entry) => {
      const paragraph = indexOf.get(entry.paragraphId);
      if (paragraph === undefined) return undefined;
      const at =
        entry.nodeId === null
          ? writes[paragraph]!.before.length
          : place(paragraph, entry.nodeId, entry.offset);
      return at === undefined ? undefined : { paragraph, cut: at };
    });
    const deleted = deletedOf(recorded, indexOf, place);
    if (cut === undefined || deleted === null || joined.some((entry) => entry === undefined)) {
      continue;
    }
    const sources = [
      { paragraph: source, cut },
      ...(joined as { paragraph: number; cut: number }[]),
    ];
    const products = productsOf(recorded, writes, indexOf);
    if (products === null) continue;
    const gone = (paragraph: number, index: number) => deleted.get(paragraph)?.has(index) ?? false;
    const tail: Token[] = [];
    const placeOf: { readonly write: number; readonly at: number }[] = [];
    for (const product of products) {
      if (tail.length > 0) {
        tail.push(BOUNDARY);
        placeOf.push({ write: -1, at: -1 });
      }
      writes[product]!.after.forEach((token, at) => {
        tail.push(token);
        placeOf.push({ write: product, at });
      });
    }
    // The old text that stayed and the old text the split moved, in order: the paragraph's
    // own, then each joined one's. Deleted text is in neither.
    const kept: OldPlace[] = [];
    const moved: OldPlace[] = [];
    for (const { paragraph, cut: at } of sources) {
      writes[paragraph]!.before.forEach((_, index) => {
        if (!gone(paragraph, index)) (index < at ? kept : moved).push({ paragraph, index });
      });
    }
    replace(source, headSteps(writes, source, kept, pairs));
    const keys = moved.map(({ paragraph, index }) => writes[paragraph]!.before[index]!.key);
    for (const [from, to] of alignToEnd(keys, keysOf(tail), budget)) {
      const target = placeOf[to]!;
      if (target.write < 0) continue;
      const { paragraph, index } = moved[from]!;
      pairs.push({ source: paragraph, before: index, target: target.write, after: target.at });
    }
    for (const [paragraph, indexes] of deleted) {
      for (const index of indexes) deletedPlaces.push({ paragraph, index });
    }
  }
  return { pairs, deleted: deletedPlaces };
}

/**
 * The source paragraph's script: the old text that stayed is diffed with what it holds now,
 * and the rest of its own old text goes. Text that stayed from a joined paragraph moved here:
 * the script inserts it, and its pairs go to `pairs`.
 */
function headSteps(
  writes: readonly SplitWrite[],
  source: number,
  kept: readonly OldPlace[],
  pairs: MovePair[]
): Step[] {
  const write = writes[source]!;
  const steps: Step[] = [];
  let next = 0;
  const deleteUpTo = (end: number): void => {
    for (; next < end; next += 1) steps.push({ op: 'del', before: next });
  };
  const old = kept.map(({ paragraph, index }) => writes[paragraph]!.before[index]!);
  for (const step of diffTokens(old, write.after)) {
    if (step.op === 'ins') {
      steps.push(step);
      continue;
    }
    const { paragraph, index } = kept[step.before]!;
    if (paragraph !== source) {
      // The joined paragraph's write deletes all of its text; this copy is a move.
      if (step.op === 'eq') {
        steps.push({ op: 'ins', after: step.after });
        pairs.push({ source: paragraph, before: index, target: source, after: step.after });
      }
      continue;
    }
    deleteUpTo(index);
    if (step.op === 'eq') steps.push({ ...step, before: index });
    else steps.push({ op: 'del', before: index });
    next = index + 1;
  }
  deleteUpTo(write.before.length);
  return steps;
}

/** The deleted old text, by write and token index, or null when the tokens do not hold it. */
function deletedOf(
  cut: SplitCut,
  indexOf: ReadonlyMap<LogicalId, number>,
  place: (paragraph: number, nodeId: string, offset: number) => number | undefined
): Map<number, Set<number>> | null {
  const deleted = new Map<number, Set<number>>();
  for (const text of cut.deleted) {
    const paragraph = indexOf.get(text.paragraphId);
    if (paragraph === undefined) return null;
    let indexes = deleted.get(paragraph);
    if (!indexes) deleted.set(paragraph, (indexes = new Set()));
    for (let offset = text.offset; offset < text.offset + text.length; offset += 1) {
      const index = place(paragraph, text.nodeId, offset);
      if (index === undefined) return null;
      indexes.add(index);
    }
  }
  return deleted;
}

/**
 * Each old token's index, by the character it holds: `offset:node`. A character is named by
 * its text value and its offset in it; an inline element, as a tab, by its node at offset 0.
 * With the paragraph's old text nodes, each character is named by the node that showed it,
 * when the old text and the tokens hold the same characters in the same order. A view that is
 * older or newer than the tokens holds other characters, and the names alone count then.
 */
function oldPlacesOf(
  registry: DocumentRegistry,
  write: SplitWrite,
  shown?: readonly OldTextNode[]
): Map<string, number> {
  const places = new Map<string, number>();
  const seen = new Map<string, number>();
  /** The token indexes of the characters of text values, in order. */
  const characters: number[] = [];
  let text = '';
  // The characters of one text element share their attributes: decode them once.
  const valueIds = new Map<object, string | null | undefined>();
  write.before.forEach((token, index) => {
    if (typeof token.insert !== 'string') {
      if ('n' in token.insert) places.set(`0:${token.insert.n}`, index);
      return;
    }
    let valueId = valueIds.get(token.attributes);
    if (!valueIds.has(token.attributes)) {
      valueId = decodeAttributes(token.attributes, registry.limits, write.id).textValueId;
      valueIds.set(token.attributes, valueId);
    }
    if (valueId === undefined || valueId === null) return;
    const offset = seen.get(valueId) ?? 0;
    seen.set(valueId, offset + 1);
    places.set(`${offset}:${valueId}`, index);
    characters.push(index);
    text += token.insert;
  });
  if (!shown || shown.map((node) => node.text).join('') !== text) return places;
  // Same characters in the same order: a character a node showed is that token, whatever name
  // the shared text gives it.
  let at = 0;
  for (const node of shown) {
    for (let offset = 0; offset < node.text.length; offset += 1) {
      places.set(`${offset}:${node.nodeId}`, characters[at]!);
      at += 1;
    }
  }
  return places;
}

/** Stands between two new paragraphs' text: it matches nothing. */
const BOUNDARY: Token = Object.freeze({
  key: '\u0000paragraph',
  strong: '\u0000paragraph',
  insert: '\u2029',
  attributes: Object.freeze({}),
});

/**
 * The write indexes of the paragraphs the split created, in order, or null when the plan does
 * not hold each of them as a new paragraph.
 */
function productsOf(
  cut: SplitCut,
  writes: readonly SplitWrite[],
  indexOf: ReadonlyMap<LogicalId, number>
): number[] | null {
  const products: number[] = [];
  for (const id of cut.products) {
    const index = indexOf.get(id);
    if (index === undefined || writes[index]!.before.length > 0) return null;
    products.push(index);
  }
  // A join with no split moved nothing on: the record names no new paragraph and no cut.
  const joinOnly = cut.nodeId === null && cut.joined.every((joined) => joined.nodeId === null);
  return products.length === 0 && !joinOnly ? null : products;
}

const keysOf = (tokens: readonly Token[]): string[] => tokens.map((token) => token.key);

/**
 * The positions of `left` and `right` that one longest common subsequence pairs, in order,
 * matched as late as each can be: the moved text is the end of the old text, so a delimiter
 * that occurs twice moves as its second occurrence. The common end first, then a full
 * alignment of what is left when `budget` pays for it.
 */
export function alignToEnd(
  left: readonly string[],
  right: readonly string[],
  budget: { cells: number }
): [number, number][] {
  const pairs: [number, number][] = [];
  let i = left.length;
  let j = right.length;
  while (i > 0 && j > 0 && left[i - 1] === right[j - 1]) {
    i -= 1;
    j -= 1;
    pairs.push([i, j]);
  }
  if (i > 0 && j > 0 && i * j <= budget.cells) {
    budget.cells -= i * j;
    const width = j + 1;
    const table = new Uint32Array((i + 1) * width);
    for (let a = 1; a <= i; a += 1) {
      for (let b = 1; b <= j; b += 1) {
        table[a * width + b] =
          left[a - 1] === right[b - 1]
            ? table[(a - 1) * width + b - 1]! + 1
            : Math.max(table[(a - 1) * width + b]!, table[a * width + b - 1]!);
      }
    }
    for (let a = i, b = j; a > 0 && b > 0;) {
      if (
        left[a - 1] === right[b - 1] &&
        table[a * width + b] === table[(a - 1) * width + b - 1]! + 1
      ) {
        a -= 1;
        b -= 1;
        pairs.push([a, b]);
      } else if (table[(a - 1) * width + b]! >= table[a * width + b - 1]!) a -= 1;
      else b -= 1;
    }
  }
  return pairs.reverse();
}
