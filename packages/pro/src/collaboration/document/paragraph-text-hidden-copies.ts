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
import type { Token } from './paragraph-text-diff.ts';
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
 * Delete each embedded object, as a picture, a tab or a break, that a plan's paragraphs held
 * and that no live paragraph holds after it, as a removed child is deleted. The inline index
 * updates when the transaction ends, so the paragraphs the plan wrote do not count. Nor does a
 * removed paragraph: its copy shows only beside the text it joined, where the edit deleted it.
 */
export function deleteUnheldNodes(
  registry: DocumentRegistry,
  plan: InlinePlan,
  embedsAfter: ReadonlySet<string>
): void {
  const written = new Set<LogicalId>(plan.paragraphs.map((paragraph) => paragraph.id));
  const keeps = (holder: LogicalId): boolean =>
    !written.has(holder) && !registry.isTombstoned(holder);
  for (const id of plan.embedsBefore) {
    if (embedsAfter.has(id) || !registry.hasNode(id) || registry.isTombstoned(id)) continue;
    if ([...registry.inline.holdersOf(id)].some(keeps)) continue;
    if (registry.listingParents(id).length === 0) registry.tombstone(id);
  }
}
