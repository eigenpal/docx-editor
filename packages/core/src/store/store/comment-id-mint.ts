// Minting `w:comment/@w:id`. Split from `comment-writes.ts` so that file stays under the
// line cap. The scan and the actor stripe live here; the write that consumes the id stays
// in the writes module.

import {
  ACTOR_ID_STRIPE,
  actorStripe,
  MAX_DECIMAL_ID,
  nextStripedDecimalId,
  resolveAllocationActor,
} from '../package/actor-scoped-ids.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';

function attribute(
  node: OoxmlElement,
  namespaceUri: string,
  localName: string
): string | undefined {
  for (const entry of node.attributes) {
    if (entry.localName === localName && entry.namespaceUri === namespaceUri) return entry.value;
  }
  return undefined;
}

/** Every in-range `w:comment/@w:id` in the part, as canonical decimal strings. */
export function liveCommentIds(part: OoxmlPart): Set<string> {
  const used = new Set<string>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'comment') {
      const raw = attribute(node, WML_NAMESPACE_URI, 'id');
      // `ST_DecimalNumber` is unbounded in the schema, and consumers read comment ids as signed
      // 32-bit, so a value outside that range is ignored for seeding rather than used.
      if (raw !== undefined && /^\d{1,10}$/.test(raw)) {
        const value = Number(raw);
        if (Number.isSafeInteger(value) && value <= MAX_DECIMAL_ID) used.add(String(value));
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return used;
}

/**
 * The next id in the actor's stripe ABOVE every id of that stripe in `known`, or null past the
 * ceiling. A gap below the highest id can be an id that a deleted comment held, and that comment
 * can come back through undo, or it can still be live on a peer that has not synced the delete.
 */
function nextStripedIdAbove(known: ReadonlySet<string>, actorId: string): string | null {
  const stripe = actorStripe(actorId);
  let candidate = stripe;
  for (const id of known) {
    const value = Number(id);
    if (value % ACTOR_ID_STRIPE === stripe && value >= candidate)
      candidate = value + ACTOR_ID_STRIPE;
  }
  return candidate <= MAX_DECIMAL_ID ? String(candidate) : null;
}

let boundRetiredIds: Set<string> | undefined;

/**
 * Bind the comment ids that one package store has seen or minted, for the duration of `run`.
 *
 * `addPackageComment` binds its store's set (see `comment-id-history.ts`) around the write, the
 * way `runWithTransactionActor` binds the actor, so `nextCommentId` keeps its signature.
 */
export function runWithRetiredCommentIds<T>(retired: Set<string>, run: () => T): T {
  const previous = boundRetiredIds;
  boundRetiredIds = retired;
  try {
    return run();
  } finally {
    boundRetiredIds = previous;
  }
}

/**
 * The next `w:comment/@w:id` for a new comment in the part.
 *
 * No actor keeps the dense "one past highest" sequence of a solo document. An attached
 * collaboration actor takes an id in its stripe, so two peers cannot mint the same `@w:id` and
 * then cross-link their anchors after sync.
 *
 * ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`) makes `@w:id` a unique identifier for
 * the annotation (`ST_DecimalNumber`, Part 1, 17.18.10). Under collaboration, the current part
 * does not show every id that is still in use: a deleted comment comes back on undo or redo,
 * and a peer that is offline keeps it until it syncs. A new comment that took such an id joined
 * two comments under one id, and its `w14:paraId` (seeded from the id) keyed two
 * `w15:commentEx` entries with different parents. `w14:paraId` and `w15:commentEx` are
 * extensions with no ECMA-376 subclause.
 *
 * So with an actor and a set bound by {@link runWithRetiredCommentIds}, the mint goes above
 * every id of the actor's stripe in the part or in the set, and adds the new id to the set. The
 * set holds the ids that one package store has seen since it opened. An id that was deleted
 * before the store opened is not in it: a participant that reopens the room with the same
 * actor can take that id again, and another participant's undo can then bring back a second
 * comment with it. Without an actor the set is not read.
 */
export function nextCommentId(part: OoxmlPart | undefined, actorId?: string): string {
  const actor = resolveAllocationActor(actorId);
  const used = part ? liveCommentIds(part) : new Set<string>();
  const retired = boundRetiredIds;
  if (actor && retired) {
    for (const id of used) retired.add(id);
    const known = new Set([...used, ...retired]);
    // Past the stripe ceiling, a gap that no one is known to hold is the best that is left.
    const id =
      nextStripedIdAbove(known, actor) ?? nextStripedDecimalId(known, actor, MAX_DECIMAL_ID);
    retired.add(id);
    return id;
  }
  if (actor) return nextStripedDecimalId(used, actor, MAX_DECIMAL_ID);
  if (!part) return '0';
  let highest = -1;
  for (const id of used) highest = Math.max(highest, Number(id));
  return String(highest + 1);
}
