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
      // A comment holds paragraphs, not other comments.
      return;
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
 * Bind the comment ids that one package store has seen, for the duration of `run`.
 *
 * `addPackageComment` binds its store's set (see `comment-id-history.ts`) around the write, the
 * way `runWithTransactionActor` binds the actor, so `nextCommentId` keeps its signature. The
 * mint reads the set and does not change it.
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
 * With no collaboration actor, the id is one past the highest id in the part, the dense
 * sequence of a solo document. With an actor, the id is the first id in the actor's stripe that
 * no comment in the part uses, so two peers cannot mint the same `@w:id` and cross-link their
 * anchors after sync.
 *
 * ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`) makes `@w:id` a unique identifier for
 * the annotation (`ST_DecimalNumber`, Part 1, 17.18.10). Under collaboration, a deleted comment
 * can come back through undo, or stay live on a peer that is offline, so the part does not show
 * every id in use. So when `addPackageComment` mints the id with an actor, the id is in the
 * actor's stripe and above every stripe id that its package store has seen. When no such id is
 * left below the stripe ceiling, it takes a stripe id that no seen comment held. A direct call of
 * this function, or of `addComment`, reads the part only and does not use that history.
 */
export function nextCommentId(part: OoxmlPart | undefined, actorId?: string): string {
  return mintCommentId(part ? liveCommentIds(part) : null, actorId);
}

/** `count` new ids for the part, each as {@link nextCommentId} gives the next one. */
export function nextCommentIds(part: OoxmlPart, count: number, actorId?: string): string[] {
  const used = liveCommentIds(part);
  return Array.from({ length: count }, () => {
    const id = mintCommentId(used, actorId);
    used.add(id);
    return id;
  });
}

function mintCommentId(live: ReadonlySet<string> | null, actorId?: string): string {
  const actor = resolveAllocationActor(actorId);
  const used = live ?? new Set<string>();
  const retired = boundRetiredIds;
  if (actor && retired) {
    const known = new Set([...used, ...retired]);
    // Past the stripe ceiling, a gap that no one is known to hold is the best that is left.
    return nextStripedIdAbove(known, actor) ?? nextStripedDecimalId(known, actor, MAX_DECIMAL_ID);
  }
  if (actor) return nextStripedDecimalId(used, actor, MAX_DECIMAL_ID);
  if (!live) return '0';
  let highest = -1;
  for (const id of used) highest = Math.max(highest, Number(id));
  return String(highest + 1);
}
