/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Hidden copies of the characters a plan deletes. A paragraph can hold a character twice and
 * show it once, so deleting the shown place must also delete the hidden ones, or they show in
 * its place.
 */
import type * as Y from 'yjs';
import { deleteItemIds, deletePositions, itemIdsAt, type ItemId } from './yjs-items.ts';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { diffTokens, type Step, type Token } from './paragraph-text-diff.ts';
import type { ParagraphWrite } from './paragraph-text-moves.ts';
import type { InlinePlan } from './paragraph-text-writer.ts';
import { isCopyAt, textIdentities, type TextIdentities } from './paragraph-text-identity.ts';

/** What a write deletes from where its paragraph showed it, by identity. */
export function deletedIdentities(write: ParagraphWrite<Token>): Set<string> {
  const gone = new Set<string>();
  for (const step of write.steps) {
    if (step.op !== 'del') continue;
    const position = write.before[step.before]!.position;
    const identity = position === undefined ? null : write.identities[position];
    if (identity) gone.add(identity);
  }
  return gone;
}

/**
 * The hidden copies, in the plan's own paragraphs, of what the plan deletes. A paragraph can
 * hold a character twice, as when two peers join the same paragraphs at once, and show it
 * once: deleting the shown one would let the hidden one show in its place. Taken by item ID
 * before the writes, which shift positions; text a write moves gets new items and stays.
 */
export function hiddenCopiesInPlan<
  Write extends ParagraphWrite<Token> & {
    readonly text: Y.Text | null;
    readonly hidden: ReadonlySet<number>;
    readonly shownIdentities: TextIdentities | null;
  },
>(writes: readonly Write[]): HiddenCopies<Write>[] {
  const gone = new Set<string>();
  for (const write of writes) for (const identity of deletedIdentities(write)) gone.add(identity);
  if (gone.size === 0) return [];
  const copies: HiddenCopies<Write>[] = [];
  for (const write of writes) {
    if (!write.text || write.hidden.size === 0) continue;
    const positions = [...write.hidden].filter((position) => {
      const identity = write.identities[position];
      return identity !== null && identity !== undefined && gone.has(identity);
    });
    if (positions.length === 0) continue;
    const shown = write.shownIdentities;
    copies.push({
      write,
      ids: itemIdsAt(write.text, positions),
      originals: positions.map((position) =>
        shown && !shown.moved[position] && !shown.restored[position]
          ? (write.identities[position] ?? null)
          : null
      ),
    });
  }
  return copies;
}

/**
 * Hidden places of deleted characters in one planned paragraph, by item ID, and for each the
 * identity it holds in its first place, or null for a copy.
 */
interface HiddenCopies<Write> {
  readonly write: Write;
  readonly ids: readonly ItemId[];
  readonly originals: readonly (string | null)[];
}

/**
 * Whether a held place of a deleted character goes. Every copy does: of two copies, the later
 * in document order shows. A character in its first place stays when the same edit copies it
 * again, because it hides behind that copy wherever the copy is, and a replica that receives
 * the deletion before the update the copy depends on would otherwise show neither.
 */
export function goes(original: string | null, copied: ReadonlySet<string>): boolean {
  return original === null || !copied.has(original);
}

/**
 * Delete, in paragraphs outside the plan, the characters a planned paragraph showed and no
 * longer shows: hidden copies would otherwise show in their place.
 */
export function deleteHiddenCopies(
  registry: DocumentRegistry,
  writes: readonly (ParagraphWrite<Token> & { readonly id: LogicalId })[],
  copied: ReadonlySet<string>
): void {
  const gone = new Set<string>();
  const planned = new Set<LogicalId>(writes.map((write) => write.id));
  for (const write of writes) for (const identity of deletedIdentities(write)) gone.add(identity);
  if (gone.size === 0) return;
  const holders = new Set<LogicalId>();
  for (const identity of gone) {
    for (const holder of registry.inline.follow.holdersOf(identity)) {
      if (!planned.has(holder)) holders.add(holder);
    }
  }
  for (const holder of holders) {
    const text = registry.inline.textOf(holder);
    if (!text) continue;
    // A character shows once, so every other place it is held is hidden.
    const identities = textIdentities(text);
    const doomed = identities.ids.flatMap((identity, position) => {
      if (!identity || !gone.has(identity)) return [];
      const copy = isCopyAt(identities, position);
      return goes(copy ? null : identity, copied) ? [position] : [];
    });
    if (doomed.length === 0) continue;
    deletePositions(text, doomed);
    registry.inline.follow.invalidate(holder);
    registry.inline.noteDrift();
  }
}

/**
 * Whether `token`, of the text of `paragraph`, is an embed that another paragraph shows. A write
 * deletes it, but the participant never saw it there, so nothing they typed replaces it.
 */
export function showsInAnother(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  { insert }: Token
): boolean {
  if (typeof insert === 'string' || !('n' in insert)) return false;
  const owner = registry.inline.owner(insert.n);
  return owner !== null && owner !== paragraph;
}

/**
 * The tokens of a paragraph without the earlier places of an embed it holds more than once, as
 * when two participants join the same paragraphs at once. Only the last place shows. An edit
 * that leaves it there must leave the others too: each belongs to the join that wrote it, and
 * the undo of one join would otherwise leave the embed nowhere. An edit that moves or deletes
 * the last place takes them all, or an earlier one would show.
 */
export function withoutRepeatedEmbeds(
  held: readonly Token[],
  after: readonly Token[],
  identities: TextIdentities | null,
  offset?: number
): readonly Token[] {
  const nodeOf = ({ insert }: Token): string | null =>
    typeof insert !== 'string' && 'n' in insert ? insert.n : null;
  const last = new Map<string, number>();
  const repeated = new Set<string>();
  held.forEach((token, index) => {
    const node = nodeOf(token);
    if (node === null) return;
    if (last.has(node)) repeated.add(node);
    last.set(node, index);
  });
  if (repeated.size === 0 || !identities) return held;
  // Joined letters carry the embeds beside them to their place after an undo.
  if (identities.ids.some((id, position) => id !== null && isCopyAt(identities, position)))
    return held;
  const shown = held.filter((token, index) => {
    const node = nodeOf(token);
    return node === null || last.get(node) === index;
  });
  const taken = diffTokens(shown, after, true, offset).some((step) => {
    const node = step.op === 'del' ? nodeOf(shown[step.before]!) : null;
    return node !== null && repeated.has(node);
  });
  return taken ? held : shown;
}

/**
 * Write again each embed that an edit brings to a paragraph whose text holds it already, where
 * another paragraph shows it. Nobody sees the held one, so a concurrent edit of the paragraph
 * deletes it: kept as the only one, the embed would be lost. An embed that this transaction
 * wrote stays: an edit moves the text that follows a paragraph into it first, and the inline
 * index names the paragraph the embed came from until the transaction ends.
 */
export function embedsAgain<
  Write extends ParagraphWrite<Token> & { readonly id: LogicalId; readonly text: Y.Text | null },
>(registry: DocumentRegistry, writes: Write[]): void {
  const started = registry.doc._transaction?.beforeState;
  writes.forEach((write, index) => {
    const { text, before } = write;
    if (!text) return;
    const held = write.steps.flatMap((step) => {
      const token = step.op === 'eq' ? before[step.before]! : null;
      const shows = token?.position !== undefined && showsInAnother(registry, write.id, token);
      return shows ? [token.position!] : [];
    });
    if (held.length === 0) return;
    // Steps and items are both in text order.
    const again = new Set(
      itemIdsAt(text, held).flatMap(({ client, clock }, at) =>
        started && clock >= (started.get(client) ?? 0) ? [] : [held[at]!]
      )
    );
    if (again.size === 0) return;
    const steps = write.steps.flatMap((step): Step[] =>
      step.op === 'eq' && again.has(before[step.before]!.position ?? -1)
        ? [
            { op: 'del', before: step.before },
            { op: 'ins', after: step.after },
          ]
        : [step]
    );
    writes[index] = { ...write, steps };
  });
}

/**
 * Characters in their first place that a deleted paragraph's copies hid, kept until the
 * writes of the same edit show whether those writes copy them again.
 */
export type HeldOriginals = readonly {
  readonly holder: LogicalId;
  readonly text: Y.Text;
  readonly items: readonly ItemId[];
  readonly identities: readonly string[];
}[];

/**
 * Delete the held originals that the edit's writes did not copy. An original hides behind a
 * copy of it wherever the copy is, so one the writes copied again can stay. Deleting it
 * anyway showed nothing on a replica that receives this edit before the update its copy
 * depends on: Yjs applies the deletion at once and holds the copy back, so a participant's
 * own typing vanished there until the missing update arrived.
 */
export function deleteHeldOriginals(
  registry: DocumentRegistry,
  held: HeldOriginals,
  copied: ReadonlySet<string>
): void {
  for (const { holder, text, items, identities } of held) {
    const doomed = items.filter((_, at) => goes(identities[at]!, copied));
    if (doomed.length === 0) continue;
    deleteItemIds(text, doomed);
    registry.inline.follow.invalidate(holder);
    registry.inline.noteDrift();
  }
}

/**
 * Delete each embedded object, as a picture, a tab or a break, that a plan's paragraphs showed
 * and that the plan leaves out, as a removed child is deleted. Another live paragraph can hold
 * it too, where concurrent splits both took it along: it goes there as well, or it would show
 * there instead. The inline index updates when the transaction ends, so the paragraphs the plan
 * wrote do not count. Nor does a removed paragraph: its copy shows only beside the text it
 * joined, where the edit deleted it.
 */
export function deleteUnheldNodes(
  registry: DocumentRegistry,
  plan: InlinePlan,
  embedsAfter: ReadonlySet<string>
): void {
  const written = new Set<LogicalId>(plan.paragraphs.map((paragraph) => paragraph.id));
  const inOthers = new Map<LogicalId, Set<string>>();
  for (const id of plan.embedsBefore) {
    if (embedsAfter.has(id) || !registry.hasNode(id) || registry.isTombstoned(id)) continue;
    for (const holder of registry.inline.holdersOf(id)) {
      if (written.has(holder) || registry.inline.isDeletedParagraph(holder)) continue;
      const nodes = inOthers.get(holder);
      if (nodes) nodes.add(id);
      else inOthers.set(holder, new Set([id]));
    }
    if (registry.listingParents(id).length === 0) registry.tombstone(id);
  }
  for (const [holder, nodes] of inOthers) deleteNodesIn(registry, holder, nodes);
}

/** Delete the places where a paragraph's text embeds one of `nodes`. */
function deleteNodesIn(
  registry: DocumentRegistry,
  holder: LogicalId,
  nodes: ReadonlySet<string>
): void {
  const text = registry.inline.textOf(holder);
  if (!text) return;
  const places: number[] = [];
  let at = 0;
  for (const { insert } of text.toDelta() as { insert: unknown }[]) {
    if (typeof insert === 'string') at += insert.length;
    else {
      const { n } = insert as { n?: unknown };
      if (typeof n === 'string' && nodes.has(n)) places.push(at);
      at += 1;
    }
  }
  deletePositions(text, places);
  registry.inline.follow.invalidate(holder);
}
