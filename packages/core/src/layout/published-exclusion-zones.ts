// The exclusion zones that a published layout was laid out under, kept with its checkpoints.
//
// An edit collects the zones of the previous pages again, with the drawings of the edited part.
// A deleted `w:drawing` (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) has no projection there, and an
// edited `wp:anchor` (CT_Anchor, §20.4.2.3) has another band. Its old band can have moved blocks
// before its paragraph: a table (`raised-picture-tables.ts`), or the lines beside a page-framed
// picture. Those blocks did not change, so a pass would resume after them and keep the move.
// The zones kept here say which pages the pass must lay out again.

import { sessionForZoneChange } from './character-wrap-seed.ts';
import { exclusionLayoutToken, type ExclusionZone } from './drawing-exclusion.ts';
import { createLayoutSession, replaceLayoutSession, type LayoutSession } from './layout-session.ts';

type Zones = ReadonlyMap<number, readonly ExclusionZone[]>;

const NO_ZONES: Zones = new Map();

interface PublishedZones {
  /** The zones that the published pages give. */
  readonly zones: Zones;
  /** Whether the pages were laid out under any zone, theirs or another map of a cycle. */
  readonly wrapped: boolean;
}

const publishedByCheckpoints = new WeakMap<LayoutSession['checkpoints'], PublishedZones>();

/**
 * Records that the layout `session` holds gives `zones`. A reflow that published without a fixed
 * point laid its pages out under other zones, `laidUnder`. When that map is empty, `zones` can be
 * the same empty map without a scan of the pages: an edit that then collects a zone from them
 * finds a difference and lays out from scratch.
 */
export function rememberPublishedZones(
  session: LayoutSession | undefined,
  zones: Zones,
  laidUnder: Zones = zones
): void {
  if (session)
    publishedByCheckpoints.set(session.checkpoints, { zones, wrapped: laidUnder.size > 0 });
}

/** A block added before an object moves its source order, which moves no band. */
const bandToken = (zone: ExclusionZone): string =>
  exclusionLayoutToken([{ ...zone, sourceOrder: 0 }]);

function sameBands(left: Zones, right: Zones): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [page, zones] of left) {
    const others = right.get(page);
    if (zones === others) continue;
    if (
      zones.length !== others?.length ||
      zones.some((zone, at) => zone !== others[at] && bandToken(zone) !== bandToken(others[at]!))
    )
      return false;
  }
  return true;
}

/**
 * Makes the next pass over `session`, under `next`, lay out each page again whose bands an edit
 * took away or changed. `settled` says that the previous layout was a fixed point: only then do
 * its zones explain its pages. False when they do not, and the caller lays out from scratch.
 */
export function resumeUnderZones(
  session: LayoutSession | undefined,
  next: Zones,
  settled: boolean
): boolean {
  const published = session && publishedByCheckpoints.get(session.checkpoints);
  if (!published || sameBands(published.zones, next)) return true;
  if (!settled) return false;
  replaceLayoutSession(session, sessionForZoneChange(session, published.zones, next));
  return true;
}

/**
 * The same for a flow that holds no wrapping object any more, so an ordinary pass follows and no
 * reflow. The pass starts over when the previous layout was no fixed point.
 */
export function resumeWithoutZones(session: LayoutSession, settled: boolean): void {
  const published = publishedByCheckpoints.get(session.checkpoints);
  if (!published?.wrapped) return;
  replaceLayoutSession(
    session,
    settled ? sessionForZoneChange(session, published.zones, NO_ZONES) : createLayoutSession()
  );
}
