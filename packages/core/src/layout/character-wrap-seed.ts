// Bounded re-settle for a picture whose own wrap can move the text that places it: one that
// follows a character horizontally and the page vertically, or one that follows the line of its
// anchor character. See `settleExclusionLayout` in `exclusion-layout-steps.ts`.

import {
  exclusionLayoutToken,
  pageFramedVertically,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import { wrapProducesExclusion } from './float-wrap-input.ts';
import { createLayoutSession, replaceLayoutSession, type LayoutSession } from './layout-session.ts';
import { firstCheckpointAtPage, resumeLimitBeforePage } from './flow-checkpoint.ts';
import type { AnchoredDrawingRecord } from './drawing-layout.ts';
import type { PageRecord } from './semantic-records.ts';
import type { BlockLayoutResult } from './column-balance-layout.ts';

type Zones = ReadonlyMap<number, readonly ExclusionZone[]>;

/** A flow key no block produces, so a pass cannot resume across it. */
const STALE_FLOW_KEY = '\u0000stale-wrap';

/** The pictures that can move with their anchor character, and the pages that hold them. */
export interface CharacterWraps {
  readonly ids: ReadonlySet<string>;
  readonly firstPage: number;
  readonly lastPage: number;
}

/**
 * A wp:positionV (CT_PosV, ECMA-376 Part 1 §20.4.2.11) relative to a line
 * (ST_RelFromV, §20.4.3.5) moves when wrapping moves its anchor line. A
 * page-relative band can also move an anchor to a different page. With
 * interacting pictures or a previous cycle, recheck both kinds of band.
 */
function wrapCanMoveItsAnchor(drawing: AnchoredDrawingRecord, recheckBands: boolean): boolean {
  if (!wrapProducesExclusion(drawing.wrap)) return false;
  if (
    recheckBands &&
    (drawing.verticalFrame === 'line' || pageFramedVertically(drawing.verticalFrame))
  )
    return true;
  return drawing.horizontalFrame === 'character' && pageFramedVertically(drawing.verticalFrame);
}

function addCharacterWraps(
  pages: readonly PageRecord[],
  from: number,
  until: number,
  found: { ids: Set<string>; firstPage: number; lastPage: number },
  recheckBands: boolean
): void {
  for (let index = from; index < until; index += 1) {
    for (const drawing of pages[index]!.anchoredDrawings ?? []) {
      if (wrapCanMoveItsAnchor(drawing, recheckBands)) {
        found.ids.add(drawing.drawingNodeId);
        found.firstPage = Math.min(found.firstPage, index);
        found.lastPage = Math.max(found.lastPage, index);
      }
    }
  }
}

/**
 * A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) can follow a character
 * horizontally (wp:positionH, CT_PosH, §20.4.2.10, ST_RelFromH, §20.4.3.4) and
 * the page vertically (wp:positionV, CT_PosV, §20.4.2.11, ST_RelFromV,
 * §20.4.3.5). Its previous wrap can move the character to a different line and
 * keep itself in place. Returns such pictures on pages whose layout inputs can
 * have changed, with their pages in the previous and the current layout. Reads
 * pages between the unchanged prefix and the reused tail. An edit that adds or removes an
 * earlier page still finds the picture.
 *
 * `recheckBands` includes the other pictures that can move an anchor.
 */
export function characterWrapMayMove(
  previous: readonly PageRecord[],
  result: BlockLayoutResult,
  recheckBands = false
): CharacterWraps | undefined {
  const unchanged = result.unchangedPageCount ?? 0;
  const found = { ids: new Set<string>(), firstPage: Infinity, lastPage: -1 };
  const end = result.reusedTailStart ?? result.pages.length;
  let from = unchanged;
  // Pages that the pass returned by identity keep their inputs.
  while (from < end && previous[from] === result.pages[from]) from += 1;
  addCharacterWraps(result.pages, from, end, found, recheckBands);
  if (found.ids.size === 0) return undefined;
  // The same pictures on the previous pages: the seed holds their zones there.
  const ids = found.ids;
  for (let index = unchanged; index < (result.reusedTailStart ?? previous.length); index += 1) {
    if (previous[index]!.anchoredDrawings?.some((drawing) => ids.has(drawing.drawingNodeId))) {
      found.firstPage = Math.min(found.firstPage, index);
      found.lastPage = Math.max(found.lastPage, index);
    }
  }
  return found;
}

/**
 * The seed without the zones of `wraps.ids` on pages from `fromPage` on, and
 * without any zone on the pages from `fromPage` to `wraps.lastPage`.
 *
 * A fresh layout places every picture on those pages from unwrapped text. A
 * seed that keeps another picture's zone there, such as a page-framed band of
 * the same paragraph, can lead the reflow to a placement that the fresh passes
 * never visit. Pages after `wraps.lastPage` keep the seed, as the probe does
 * (`withProbedPages`), so the reflow stays on the picture pages.
 */
export function withoutCharacterWrap(zones: Zones, wraps: CharacterWraps, fromPage: number): Zones {
  const out = new Map<number, readonly ExclusionZone[]>();
  for (const [page, list] of zones) {
    if (page >= fromPage && page <= wraps.lastPage) continue;
    const kept = page < fromPage ? list : list.filter((zone) => !wraps.ids.has(zone.drawingNodeId));
    if (kept.length > 0) out.set(page, kept.length === list.length ? list : Object.freeze(kept));
  }
  return out;
}

/**
 * An edit before a w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9)
 * changes the offset that determines which lines wrap. When the bands and
 * their paragraphs stay put, only pages with a different offset can change.
 * Keep the ordinary reflow when a drawing moves to or from offset zero:
 * it can then change wrapping in the preceding paragraph.
 */
export function onlyAnchorOffsetsMoved(before: Zones, after: Zones): boolean {
  if (before.size !== after.size) return false;
  let changed = false;
  for (const [page, next] of after) {
    const prev = before.get(page);
    if (!prev || prev.length !== next.length) return false;
    if (prev === next) continue;
    for (let i = 0; i < next.length; i++) {
      const zone = next[i]!;
      const old = prev[i]!;
      if (zone === old) continue;
      const start = zone.anchorModelStart;
      const moved = start !== old.anchorModelStart;
      if (
        moved &&
        (old.anchorModelStart === 0 ||
          start === 0 ||
          zone.sourceKind ||
          zone.cellPlaced ||
          zone.storyPlaced)
      )
        return false;
      const adjusted = moved ? { ...old, anchorModelStart: start } : old;
      if (exclusionLayoutToken([adjusted]) !== exclusionLayoutToken([zone])) return false;
      changed ||= moved;
    }
  }
  return changed;
}

/** The first and last page whose zones differ, or undefined when no page differs. */
function changedPageRange(left: Zones, right: Zones): { first: number; last: number } | undefined {
  let first = Infinity;
  let last = -1;
  for (const page of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(page);
    const b = right.get(page);
    if (a && b && exclusionLayoutToken(a) === exclusionLayoutToken(b)) continue;
    first = Math.min(first, page);
    last = Math.max(last, page);
  }
  return last < 0 ? undefined : { first, last };
}

/**
 * A copy of `base` for a pass under `next` zones, when `base.previous` was laid
 * out under `laidUnder`. The pass resumes before the first page whose zones
 * changed. It can join the previous tail only after the last such page, where
 * the earlier pass used the same zones. A section with more than one column
 * cannot resume, so its pass lays out every page again.
 */
export function sessionForZoneChange(
  base: LayoutSession,
  laidUnder: Zones,
  next: Zones
): LayoutSession {
  const session = createLayoutSession();
  replaceLayoutSession(session, base);
  const range = changedPageRange(laidUnder, next);
  if (!range) return session;
  const { checkpoints } = base;
  const from = resumeLimitBeforePage(checkpoints, range.first);
  const to = Math.max(from + 1, firstCheckpointAtPage(checkpoints, range.last + 1));
  const keys = base.keys.slice();
  for (let index = from; index < Math.min(to, keys.length); index += 1)
    keys[index] = STALE_FLOW_KEY;
  session.keys = keys;
  return session;
}

/**
 * A pass that only places the pictures of `range`: it resumes before its first
 * page and stops one page after its last page, by the previous checkpoints. A
 * page without the removed zones usually holds at least as much text, so the
 * probe closes the last page. The caller checks that. Undefined when the probe
 * would reach the end of the section: the full passes then place the pictures.
 */
export function characterWrapProbe(
  base: LayoutSession,
  range: { readonly firstPage: number; readonly lastPage: number },
  blockCount: number
):
  | {
      /** A new session for each probe pass. */
      readonly session: () => LayoutSession;
      readonly blockLimit: number;
    }
  | undefined {
  if (base.keys.length !== blockCount) return undefined;
  const { checkpoints } = base;
  const blockLimit = firstCheckpointAtPage(checkpoints, range.lastPage + 2);
  if (blockLimit >= blockCount) return undefined;
  // Only a prefix of keys: the probe resumes there and joins no tail.
  const keys = base.keys.slice(0, resumeLimitBeforePage(checkpoints, range.firstPage));
  const session = (): LayoutSession => {
    const probe = createLayoutSession();
    replaceLayoutSession(probe, base);
    probe.keys = keys;
    return probe;
  };
  return { session, blockLimit };
}

/** `seed` with the zones the probe placed on the pages of `range`. */
export function withProbedPages(seed: Zones, probed: Zones, range: CharacterWraps): Zones {
  const { firstPage: first, lastPage: last } = range;
  const out = new Map<number, readonly ExclusionZone[]>();
  for (const [page, zones] of seed) if (page < first || page > last) out.set(page, zones);
  for (const [page, zones] of probed) if (page >= first && page <= last) out.set(page, zones);
  return new Map([...out].sort(([a], [b]) => a - b));
}
