/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Text a peer typed into paragraphs that this participant cut, carried into the paste.
 *
 * A cut removes whole paragraphs (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22), or a table
 * (`w:tbl`, CT_Tbl, §17.4.37) with the paragraphs in its cells (`w:tc`, CT_Tc, §17.4.65).
 * A peer can type into one of those paragraphs before the cut reaches it. That text arrives
 * in a paragraph that no longer shows, and the paste writes new paragraphs from the
 * clipboard, which the cut filled before the text arrived. So the typing showed nowhere.
 *
 * The participant remembers what each paragraph its last removal took out showed. When a
 * later write of the same participant inserts exactly that text again, the text that arrived
 * in the removed paragraph since then moves with it: it is deleted there and inserted as a
 * moved copy (`paragraph-text-moves.ts`) at the same place among the pasted characters. Every
 * replica then shows it once, in the pasted paragraph, and an undo of the paste puts it back
 * in the removed paragraph, where an undo of the cut shows it again.
 *
 * The memory is local and never replicated: only the participant that cut knows the paste
 * that follows. Text that arrives after the paste still lands in the removed paragraph.
 */
import type * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { textDeletionsOf, type TextDeletions } from './paragraph-text-deletions.ts';
import type { MovePair, ParagraphWrite } from './paragraph-text-moves.ts';
import { diffTokens, tokensOfText, type Token } from './paragraph-text-diff.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';

/** What one paragraph showed when a removal took it out. */
interface RemovedParagraph {
  /** The identities of the characters it showed. */
  readonly identities: ReadonlySet<string>;
  /** Those characters in order, an object as U+FFFC; read on first use. */
  cut?: string;
}

/** The last removal of each replica's own edits. Local state, never in shared state. */
const lastRemovalOf = new WeakMap<DocumentRegistry, Map<LogicalId, RemovedParagraph>>();

/** The most paragraphs one removal is remembered for; a larger cut carries nothing. */
const MAX_REMEMBERED_PARAGRAPHS = 4096;

/** The most characters one removal is remembered for; a larger cut carries nothing. */
const MAX_REMEMBERED_CHARACTERS = 1 << 18;

/** A planned paragraph write, as `applyInlinePlan` builds it. */
export type CarryWrite = ParagraphWrite<Token> & {
  readonly id: LogicalId;
  readonly record: Y.Map<unknown>;
  readonly text: Y.Text | null;
  readonly shownIdentities: TextIdentities | null;
  readonly hidden: ReadonlySet<number>;
};

/**
 * Remember what the paragraphs a local edit removed showed. An edit that removes nothing
 * keeps the memory of the last one that did, so typing between a cut and its paste keeps it.
 */
export function rememberRemovedText(
  registry: DocumentRegistry,
  shownBy: ReadonlyMap<LogicalId, readonly string[]>
): void {
  if (shownBy.size === 0) return;
  lastRemovalOf.delete(registry);
  if (shownBy.size > MAX_REMEMBERED_PARAGRAPHS) return;
  let characters = 0;
  for (const identities of shownBy.values()) characters += identities.length;
  if (characters > MAX_REMEMBERED_CHARACTERS) return;
  const removed = new Map<LogicalId, RemovedParagraph>();
  for (const [paragraph, identities] of shownBy) {
    if (identities.length > 0) removed.set(paragraph, { identities: new Set(identities) });
  }
  lastRemovalOf.set(registry, removed);
}

/** Whether a paragraph, or a node that holds it, is out of the document. */
function outOfDocument(registry: DocumentRegistry, paragraph: LogicalId): boolean {
  let at: LogicalId | null = paragraph;
  for (let depth = 0; at !== null && depth <= registry.limits.maxTreeDepth; depth += 1) {
    if (registry.isTombstoned(at)) return true;
    const parent: LogicalId | null = registry.parentOf(at);
    if (parent === null) {
      const root = at;
      return !registry.partEntries().some((part) => part.rootLogicalId === root);
    }
    at = parent;
  }
  return true;
}

/** The characters a removed paragraph showed, in the order its text holds them. */
function cutTextOf(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  removed: RemovedParagraph
): string {
  if (removed.cut !== undefined) return removed.cut;
  const text = registry.inline.textOf(paragraph);
  let cut = '';
  if (text) {
    const ids = registry.inline.viewOf(paragraph).shown(text).identities.ids;
    const context = { limits: registry.limits, paragraphId: paragraph };
    for (const token of tokensOfText(text, undefined, context)) {
      const identity = ids[token.position!];
      if (identity && removed.identities.has(identity)) cut += valueOf(token);
    }
  }
  removed.cut = cut;
  return cut;
}

const OBJECT = '￼';
const valueOf = (token: Token): string =>
  typeof token.insert === 'string' ? token.insert : OBJECT;

/** A character a peer typed into a removed paragraph after the removal. */
interface LateCharacter {
  /** Its index in the removed paragraph's write. */
  readonly index: number;
  /** How many of the removed characters come before it. */
  readonly at: number;
}

/** Whether a character still counts: no participant deleted it, and no copy of it shows. */
function isLate(registry: DocumentRegistry, deletions: TextDeletions, identity: string): boolean {
  const parsed = parseClientClock(identity);
  if (!parsed || deletions.isDeleted(parsed.client, parsed.clock)) return false;
  return registry.inline.follow.shownCopy(identity) === null;
}

/**
 * Add the moves of late text to a plan's writes: a write that deletes it from each removed
 * paragraph, and its insert among the pasted characters. Returns the pairs for `markMoves`,
 * which marks the inserts as copies of the deleted characters.
 */
export function carryLateText(registry: DocumentRegistry, writes: CarryWrite[]): MovePair[] {
  const removed = lastRemovalOf.get(registry);
  if (!removed || removed.size === 0) return [];
  // Only an edit that inserts characters can paste them.
  const inserting = writes.filter((write) => write.steps.some((step) => step.op === 'ins'));
  if (inserting.length === 0) return [];
  const inserted = inserting.map((write) => write.after.map(valueOf).join(''));
  const deletions = textDeletionsOf(registry.doc);
  const pairs: MovePair[] = [];
  /** Positions of each target's `after` that a removed paragraph's text already took. */
  const claimed = new Map<number, Set<number>>();
  for (const [paragraph, entry] of removed) {
    // A cheap test first: most edits after a cut insert other text.
    const cutText = cutTextOf(registry, paragraph, entry);
    if (cutText.length === 0 || !inserted.some((value) => value.includes(cutText))) continue;
    if (writes.some((write) => write.id === paragraph)) continue;
    const identities = entry.identities;
    const text = registry.inline.textOf(paragraph);
    if (!text || text.length === 0 || !outOfDocument(registry, paragraph)) continue;
    const shown = registry.inline.viewOf(paragraph).shown(text);
    const context = { limits: registry.limits, paragraphId: paragraph };
    // The removed characters in order, and each later character with how many come before it.
    // A removed paragraph shows nothing, so its view hides every position; a later character
    // is one no participant deleted and no other paragraph shows a copy of.
    let cut = '';
    const lateAt = new Map<number, number>();
    for (const token of tokensOfText(text, undefined, context)) {
      const identity = shown.identities.ids[token.position!];
      if (!identity) continue;
      if (identities.has(identity)) cut += valueOf(token);
      else if (typeof token.insert === 'string' && isLate(registry, deletions, identity)) {
        lateAt.set(token.position!, cut.length);
      }
    }
    if (lateAt.size === 0 || cut.length === 0) continue;
    const hidden = new Set<number>();
    for (let position = 0; position < text.length; position += 1) {
      if (!lateAt.has(position)) hidden.add(position);
    }
    const before = tokensOfText(text, hidden, context);
    if (before.length !== lateAt.size) continue;
    const late: LateCharacter[] = before.map((token, index) => ({
      index,
      at: lateAt.get(token.position!)!,
    }));
    const found = findPaste(writes, cut, claimed);
    if (!found) continue;
    // Its text moves once; a second paste of the same clipboard carries nothing.
    removed.delete(paragraph);
    const after: Token[] = [];
    const source = writes.length;
    writes.push({
      id: paragraph,
      record: registry.schema.nodes.get(paragraph) as Y.Map<unknown>,
      text,
      before,
      after,
      steps: diffTokens(before, after, true),
      identities: shown.identities.ids,
      shownIdentities: shown.identities,
      hidden,
    });
    const target = writes[found.write]!;
    const landed = [...target.after];
    const placed: number[] = [];
    // From the last, so each insert leaves the places before it as they were.
    for (let index = late.length - 1; index >= 0; index -= 1) {
      const { index: from, at } = late[index]!;
      const place = found.start + at;
      const neighbour = landed[at > 0 ? place - 1 : place]!;
      const token = before[from]!;
      const { position: _position, ...like } = neighbour;
      landed.splice(place, 0, {
        ...like,
        key: token.key,
        strong: token.key + neighbour.strong.slice(neighbour.key.length),
        insert: token.insert,
      });
      for (let other = 0; other < placed.length; other += 1) placed[other]! += 1;
      placed.push(place);
    }
    placed.reverse();
    // The claimed places after each landed character move with it, and it is claimed too.
    const taken = claimed.get(found.write)!;
    const shifted = new Set<number>(placed);
    for (const place of taken) {
      shifted.add(place + late.filter(({ at }) => found.start + at <= place).length);
    }
    claimed.set(found.write, shifted);
    writes[found.write] = {
      ...target,
      after: landed,
      steps: diffTokens(target.before, landed, true),
    };
    late.forEach(({ index }, at) =>
      pairs.push({ source, before: index, target: found.write, after: placed[at]! })
    );
    // The landed characters are not in the editor's tree, so it takes the shared view.
    registry.inline.noteDrift();
  }
  return pairs;
}

/** How many times `cut` occurs in `value`, overlapping ones included. */
function occurrences(value: string, cut: string): number {
  let count = 0;
  for (let at = value.indexOf(cut); at >= 0; at = value.indexOf(cut, at + 1)) count += 1;
  return count;
}

/**
 * The first write that makes a new occurrence of `cut`: its text after the edit holds it
 * more often than before, and the occurrence holds an inserted character. The diff can keep
 * equal characters of the old text inside pasted text, so not every character is inserted.
 * Places another removed paragraph took are left out, and the places this one takes are
 * claimed. Returns the write's index and the first place.
 */
function findPaste(
  writes: readonly CarryWrite[],
  cut: string,
  claimed: Map<number, Set<number>>
): { readonly write: number; readonly start: number } | null {
  for (let index = 0; index < writes.length; index += 1) {
    const write = writes[index]!;
    const value = write.after.map(valueOf).join('');
    if (occurrences(value, cut) <= occurrences(write.before.map(valueOf).join(''), cut)) continue;
    const inserted = new Set<number>();
    for (const step of write.steps) if (step.op === 'ins') inserted.add(step.after);
    const taken = claimed.get(index) ?? new Set<number>();
    for (let start = value.indexOf(cut); start >= 0; start = value.indexOf(cut, start + 1)) {
      let fresh = false;
      let free = true;
      for (let at = start; at < start + cut.length && free; at += 1) {
        free = !taken.has(at);
        fresh ||= inserted.has(at);
      }
      if (!free || !fresh) continue;
      for (let at = start; at < start + cut.length; at += 1) taken.add(at);
      claimed.set(index, taken);
      return { write: index, start };
    }
  }
  return null;
}
