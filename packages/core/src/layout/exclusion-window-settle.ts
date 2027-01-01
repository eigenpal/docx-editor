// Settles the wrap around floating tables and paragraph frames a few pages at a time.
//
// Text that wraps around a table moves the tables after it, so the zones settle from the first
// page to the last. A pass over every page settles a few of them and lays out all the later pages
// again under zones that will change. With many tables that is one long pass for each two or
// three pages. Here a pass ends a few pages after the first page whose zones changed, and the
// next one starts at the page where the zones do not hold yet.

import { cycleZones } from './drawing-exclusion-passes.ts';
import { exclusionLayoutToken, type ExclusionZone } from './drawing-exclusion.ts';
import { firstCheckpointAtPage, resumeLimitBeforePage } from './flow-checkpoint.ts';
import { createLayoutSession, replaceLayoutSession, type LayoutSession } from './layout-session.ts';
import type { LayoutSteps } from './layout-steps.ts';
import type { BlockLayoutResult } from './column-balance-layout.ts';
import type { PageRecord } from './semantic-records.ts';

type Zones = ReadonlyMap<number, readonly ExclusionZone[]>;

/** The pages of a window after the first page whose zones changed. */
const WINDOW_PAGES = 4;

/** Passes that may start at one page before the ordinary passes take over. */
const MAX_PASSES_AT_ONE_PAGE = 16;

/** A pass, the zones it was laid out under, and the zones its pages give. */
export interface LaidOutZones {
  readonly session: LayoutSession;
  readonly laidUnder: Zones;
  readonly zones: Zones;
}

/** The last pass of the windows. */
export interface SettledWindows extends LaidOutZones {
  /** Whether a page came back to earlier zones, so its pages do not give the zones it used. */
  readonly cycled: boolean;
}

export interface WindowSettleInput {
  /** The last pass over every block. */
  readonly start: LaidOutZones;
  readonly blockCount: number;
  /** Whether to settle a page that cycles. An edit does not: a fresh layout decides. */
  readonly settleCycles: boolean;
  /** Lays out the first `blockLimit` blocks, or returns null when windows cannot settle them. */
  readonly layout: (
    session: LayoutSession,
    zones: Zones,
    blockLimit: number
  ) => LayoutSteps<BlockLayoutResult | null>;
  readonly collect: (pages: readonly PageRecord[]) => Zones;
}

function sameZones(left: Zones, right: Zones, page: number): boolean {
  const a = left.get(page) ?? [];
  const b = right.get(page) ?? [];
  return a === b || exclusionLayoutToken(a) === exclusionLayoutToken(b);
}

/**
 * Whether the pages whose zones changed span more pages than one window. An ordinary pass over
 * fewer pages joins the previous layout after them.
 */
export function needsWindows(laidUnder: Zones, zones: Zones): boolean {
  const end = Math.max(pageLimit(laidUnder), pageLimit(zones));
  const first = firstChange(laidUnder, zones, 0, end);
  return (
    first !== undefined &&
    firstChange(laidUnder, zones, first + WINDOW_PAGES + 1, end) !== undefined
  );
}

/** The first page from `from` to before `end` whose zones differ. */
function firstChange(left: Zones, right: Zones, from: number, end: number): number | undefined {
  for (let page = from; page < end; page += 1) if (!sameZones(left, right, page)) return page;
  return undefined;
}

const pageLimit = (zones: Zones): number => {
  let last = -1;
  for (const page of zones.keys()) last = Math.max(last, page);
  return last + 1;
};

/** `zones` with the zones that a pass gave to the pages from `from` to before `end`. */
function withPages(zones: Zones, given: Zones, from: number, end: number): Zones {
  const out = new Map<number, readonly ExclusionZone[]>();
  for (const [page, list] of zones) if (page < from || page >= end) out.set(page, list);
  for (const [page, list] of given)
    if (page >= from && page < end && list.length > 0) out.set(page, list);
  return out;
}

/**
 * The zones for `page`, which came back to the zones it had in `cycle[0]`. The next page takes
 * the objects that leave this one. Undefined when the rule needs the final pages to decide.
 */
function zonesOfCycle(cycle: readonly Zones[], page: number): readonly ExclusionZone[] | undefined {
  const nothing: Zones = new Map();
  const placement = cycleZones(cycle.map((zones) => withPages(nothing, zones, page, page + 2)));
  return placement.fallback ? undefined : (placement.zones.get(page) ?? []);
}

/** A session for a pass that starts at block `resume` and joins no tail of `base`. */
function sessionFrom(base: LayoutSession, resume: number): LayoutSession {
  const session = createLayoutSession();
  replaceLayoutSession(session, base);
  session.keys = base.keys.slice(0, resume);
  return session;
}

/**
 * The last pass of the windows, over every block, or undefined when they do not settle.
 *
 * A w:tblpPr table (CT_TblPPr, ECMA-376 Part 1 §17.4.57) and a w:framePr frame (CT_FramePr,
 * §17.3.1.11) wrap text on their own page only, and a later object never moves an earlier
 * table (`WholeWrapOrder`). The pages before the first change therefore keep their lines. The
 * last page of a window is left out, because it is not complete.
 */
export function* settleZonesByWindow({
  start,
  blockCount,
  settleCycles,
  layout,
  collect,
}: WindowSettleInput): LayoutSteps<SettledWindows | undefined> {
  // Where the blocks sit in a pass over all of them. Windows move them by a few lines only.
  const whole = start.session.checkpoints;
  let { session, zones } = start;
  const changedPage = firstChange(
    start.laidUnder,
    zones,
    0,
    Math.max(pageLimit(start.laidUnder), pageLimit(zones))
  );
  if (changedPage === undefined || whole.length <= blockCount) return undefined;
  let first = changedPage;
  let span = WINDOW_PAGES;
  /** The page whose cycle ended, and the zones it keeps whatever its pages give. */
  let kept: Zones | undefined;
  let cycled = false;
  /** The maps that reached `first`, by the zones they give to it. */
  let reached = new Map<string, Zones>();
  const moveTo = (page: number): void => {
    first = page;
    reached = new Map();
  };
  for (;;) {
    const resume = resumeLimitBeforePage(session.checkpoints, first);
    const blockLimit = Math.min(
      blockCount,
      firstCheckpointAtPage(whole, whole[resume]!.pageCount + span + 1)
    );
    const window = sessionFrom(session, resume);
    const laidUnder = zones;
    const pass = yield* layout(window, zones, blockLimit);
    if (!pass) return undefined;
    session = window;
    const complete = blockLimit === blockCount;
    const end = complete ? Math.max(pass.pages.length, pageLimit(zones)) : pass.pages.length - 1;
    if (end <= first) {
      if (complete) return undefined;
      span *= 2;
      continue;
    }
    zones = withPages(zones, collect(pass.pages), first, end);
    if (kept?.has(first)) zones = withPages(zones, kept, first, first + 1);
    const changed = firstChange(laidUnder, zones, first, end);
    if (changed === undefined) {
      if (complete) return { session, laidUnder, zones, cycled };
      // These pages hold. Text that joins the earlier lines again holds to the end, so each
      // window that finds no change makes the next one longer.
      moveTo(end);
      span *= 2;
      continue;
    }
    if (changed > first) moveTo(changed);
    span = WINDOW_PAGES;
    const token = exclusionLayoutToken(zones.get(first) ?? []);
    if (reached.has(token)) {
      if (!settleCycles) return undefined;
      const maps = [...reached];
      const cycle = maps.slice(maps.findIndex(([known]) => known === token)).map(([, map]) => map);
      const settled = zonesOfCycle(cycle, first);
      if (!settled) return undefined;
      cycled = true;
      kept = new Map([[first, settled]]);
      zones = withPages(zones, kept, first, first + 1);
      continue;
    }
    if (reached.size >= MAX_PASSES_AT_ONE_PAGE) return undefined;
    reached.set(token, zones);
  }
}
