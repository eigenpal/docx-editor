/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Checks the items a participant added to the room under a group's ID.
 *
 * A session has the records of every group from the baseline, so it reads nothing but deletions
 * from a group in the room. The room itself places later edits by these items. If they were not
 * the baseline's, the room could drop an edit that its author keeps.
 */
import * as Y from 'yjs';
import { structsOf, type ClockRange, type SeedLayout, type Struct } from './layout.ts';

/** A position within a struct. */
type Place = readonly [struct: Struct, offset: number];

/**
 * Whether `client` is a group whose items in the room are the ones in `document`, a session's
 * document. Calls `collected` with each range of the session's document that the room holds as
 * collected items: a transaction does not list those among its deletions.
 */
export function holdsBaselineGroup(
  room: Y.Doc,
  document: Y.Doc,
  layout: SeedLayout,
  client: number,
  collected: (range: ClockRange) => void
): boolean {
  if (Y.getState(room.store, client) !== layout.lengthOf(client)) return false;
  const known = structsOf(document, layout.seed);
  const same = itemComparer(room, layout);
  for (const struct of structsOf(room, client)) {
    let offset = 0;
    for (const range of layout.rangesInSession(client, struct.id.clock, struct.length)) {
      if (struct instanceof Y.GC) collected(range);
      const end = range.clock + range.length;
      let at = range.clock;
      for (let index = Y.findIndexSS(known, at); at < end; index += 1) {
        const own = known[index]!;
        const place: Place = [struct, offset + at - range.clock];
        if (!same(place, [own, at - own.id.clock])) return false;
        at = own.id.clock + own.length;
      }
      offset += range.length;
    }
  }
  return true;
}

/** Compares what decides where Yjs places an item, and what it places in it. */
function itemComparer(
  room: Y.Doc,
  layout: SeedLayout
): (ofRoom: Place, ofSession: Place) => boolean {
  const names = new Map<unknown, string>();
  const rootName = (type: Y.AbstractType<unknown>): string => {
    let name = names.get(type);
    if (name === undefined) names.set(type, (name = Y.findRootTypeKey(type)));
    return name;
  };
  const sameId = (ofRoom: Y.ID | null, ofSession: Y.ID | null): boolean =>
    ofRoom === null || ofSession === null
      ? ofRoom === ofSession
      : Y.compareIDs(layout.toSession(ofRoom), ofSession);
  const sameParent = (ofRoom: Y.Item, ofSession: Y.Item): boolean => {
    const [left, right] = [ofRoom.parent, ofSession.parent];
    if (!(left instanceof Y.AbstractType && right instanceof Y.AbstractType)) return false;
    if (ofRoom.parentSub !== ofSession.parentSub) return false;
    return left._item && right._item
      ? sameId(left._item.id, right._item.id)
      : left._item === right._item && rootName(left) === rootName(right);
  };
  /** Yjs collects an item only when it deletes the type that holds it. */
  const canBeCollected = ({ parent }: Y.Item): boolean => {
    const holder = parent instanceof Y.AbstractType ? parent._item : null;
    return holder !== null && Y.getItem(room.store, layout.toRoom(holder.id)).deleted;
  };
  return ([struct, offset], [own, ownOffset]) => {
    // What the session collected, it deleted, and so did the room.
    if (!(own instanceof Y.Item)) return struct.deleted;
    if (!(struct instanceof Y.Item)) return canBeCollected(own);
    return (
      // Deleted items keep their place, but not always their content.
      (struct.deleted || struct.content.constructor === own.content.constructor) &&
      sameId(originAt(struct, offset), originAt(own, ownOffset)) &&
      sameId(struct.rightOrigin, own.rightOrigin) &&
      // Yjs takes the parent from an origin when there is one.
      (own.origin !== null || own.rightOrigin !== null || sameParent(struct, own))
    );
  };
}

const originAt = (item: Y.Item, offset: number): Y.ID | null =>
  offset > 0 ? Y.createID(item.id.client, item.id.clock + offset - 1) : item.origin;
