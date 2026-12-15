import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { anchoredDrawingAtomsInParagraph } from './drawing-atom-walk.ts';
import { knownWithoutDrawingAtoms } from './drawing-inline-walk.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import type { LayoutBox, PageRecord } from './semantic-records.ts';
import { baselineShiftPtOf } from './run-style.ts';
import {
  exclusionLayoutToken,
  exclusionMapsEqual,
  exclusionMapsToken,
  WRAP_EDGE_TOUCH_PT,
  type ExclusionZone,
} from './drawing-exclusion.ts';

type Zones = ReadonlyMap<number, readonly ExclusionZone[]>;

export interface CyclePlacement {
  readonly zones: Zones;
  /** Restore the ordinary cycle once if a retained table moved or obscured content. */
  readonly fallback?: (actual: Zones, pages: readonly PageRecord[]) => Zones | undefined;
}

/** What one reflow pass means for the loop: go on, publish this pass, or publish a cycle. */
export type ExclusionTransition =
  | { readonly kind: 'continue' }
  | { readonly kind: 'stable' }
  /** The passes came back to an earlier map; `zones` (see `cycleZones`) is what it publishes. */
  | ({ readonly kind: 'cycle' } & CyclePlacement);

/** The reflow loop's pass bookkeeping: budget, pass index, and the maps it has reached. */
export interface DrawingExclusionPasses {
  /** The ordinary pass budget, doubled when anchor pages start seeded forward only. */
  readonly maxPasses: number;
  /** The pass index layout receives: negative while anchor pages are seeded forward only. */
  passIndex(pass: number): number;
  /** Notes a map reached outside `advance`, as the pass seeded from the previous pages is. */
  remember(zones: Zones): void;
  /** Compares the zones a pass collected (`next`) with the ones it was laid out under. */
  advance(previous: Zones, next: Zones, stabilization?: boolean): ExclusionTransition;
}

/** Establish anchor pages before later page bands can displace their predecessors. */
export function createDrawingExclusionPasses(
  blocks: readonly OoxmlElement[],
  drawings: InlineDrawingLayoutContext | undefined,
  maxPasses: number,
  compatibilityMode?: number
): DrawingExclusionPasses {
  // Consecutive anchor-only paragraphs depend on earlier objects for their page.
  // Modern layout seeds those dependencies before later fixed bands wrap earlier text.
  let previousAnchorsOnly = false;
  let seedForwardOnly = false;
  if (drawings && hasCompatibilityRule(compatibilityMode, 'anchorOnlyParagraphSeeding'))
    for (const block of blocks) {
      // A table, or a paragraph an earlier walk found no drawing atom in, holds no anchor.
      // This loop runs for every section on every layout pass; such a block costs one read.
      if (block.kind !== 'paragraph' || knownWithoutDrawingAtoms(block)) {
        previousAnchorsOnly = false;
        continue;
      }
      const atoms = anchoredDrawingAtomsInParagraph(block, drawings);
      const anchorsOnly = atoms.length > 0 && paragraphOffsetIndex(block).length === atoms.length;
      if (previousAnchorsOnly && anchorsOnly) {
        seedForwardOnly = true;
        break;
      }
      previousAnchorsOnly = anchorsOnly;
    }
  // The maps reached since the start, or since forward-only seeding last stopped, keyed by token
  // in first-visit order. A pass whose map is stable or already visited when it stops seeding
  // records none.
  const visitedMaps = new Map<string, Zones>();
  const stopSeedingForwardOnly = (): void => {
    seedForwardOnly = false;
    visitedMaps.clear();
  };
  return {
    maxPasses: seedForwardOnly ? maxPasses * 2 : maxPasses,
    passIndex: (pass: number): number => {
      if (seedForwardOnly && pass >= maxPasses) stopSeedingForwardOnly();
      return seedForwardOnly ? -pass - 1 : pass;
    },
    remember: (zones: Zones): void => {
      visitedMaps.set(exclusionMapsToken(zones), zones);
    },
    advance(previous: Zones, next: Zones, stabilization = false): ExclusionTransition {
      if (
        seedForwardOnly &&
        (stabilization ||
          !Array.from(next.values()).some((zones) => zones.some((zone) => zone.pageFramedBand)))
      )
        stopSeedingForwardOnly();
      const stable = exclusionMapsEqual(previous, next);
      const token = exclusionMapsToken(next);
      const cycle = visitedMaps.has(token);
      if (seedForwardOnly && (stable || cycle)) {
        stopSeedingForwardOnly();
        return { kind: 'continue' };
      }
      // A stable result already uses its published zones; do not lay it out again.
      if (stable) return { kind: 'stable' };
      if (cycle) {
        // The cycle is every map from the first visit of `next` on.
        const members: Zones[] = [];
        for (const [visited, zones] of visitedMaps)
          if (members.length > 0 || visited === token) members.push(zones);
        return { kind: 'cycle', ...cycleZones(members) };
      }
      visitedMaps.set(token, next);
      return { kind: 'continue' };
    },
  };
}

/** How many zones one map has that the other lacks, counting both directions. */
export function exclusionZoneChangeCount(previous: Zones, next: Zones): number {
  const tokens = (zonesByPage: Zones): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const [page, zones] of zonesByPage)
      for (const zone of zones) {
        const token = `${page}:${exclusionLayoutToken([zone])}`;
        counts.set(token, (counts.get(token) ?? 0) + 1);
      }
    return counts;
  };
  const before = tokens(previous);
  let changed = 0;
  for (const [token, count] of tokens(next)) {
    const kept = Math.min(count, before.get(token) ?? 0);
    changed += count - kept;
    if (kept > 0) before.set(token, (before.get(token) ?? 0) - kept);
  }
  for (const count of before.values()) changed += count;
  return changed;
}

/**
 * A page-positioned object can push its anchor onto the next page, follow
 * it there, and free the anchor again. Combine the page-framed bands from
 * all passes except headers and footers. For a known anchor, keep the full
 * band on its destination page and turn the anchor away on earlier pages.
 * Use only the first pass for objects that move with their paragraph.
 * Reserving other positions for these objects would leave empty gaps.
 */
export function cycleZones(cycle: readonly Zones[]): CyclePlacement {
  const target = new Map<string, number>();
  for (const zonesByPage of cycle)
    for (const [page, zones] of zonesByPage)
      for (const zone of zones)
        if (zone.frameAnchorTop !== undefined)
          target.set(zone.drawingNodeId, Math.max(page, target.get(zone.drawingNodeId) ?? page));
  const { retained, anchorOnly } = separateTables(cycle, target);
  if (!retained.size) return { zones: mergeCycle(cycle, target) };
  return {
    zones: mergeCycle(cycle, new Map([...target, ...retained]), anchorOnly),
    fallback(actual, pages) {
      // Another band or paragraph spacing can still displace the earlier
      // table. Its new page then needs the band we left out of the trial.
      for (const [id, page] of retained) {
        const table = actual
          .get(page)
          ?.find((zone) => zone.drawingNodeId === id && !zone.continuedTablePart);
        const body = pages[page];
        if (!table || !body || coversBodyContent(table.input.contentBounds, body))
          return mergeCycle(cycle, target);
      }
      return undefined;
    },
  };
}

// Exact w:spacing (CT_Spacing, ECMA-376 Part 1 §17.3.1.33) can let text
// between anchors extend beyond its line. Check the actual w:tblpPr
// (CT_TblPPr, §17.4.57) table after placement, including the offset of
// w:position (CT_SignedHpsMeasure, §17.3.2.24).
function coversBodyContent(table: LayoutBox, page: PageRecord): boolean {
  const overlaps = (box: LayoutBox, rise = 0) =>
    box.x < table.x + table.width - WRAP_EDGE_TOUCH_PT &&
    box.x + box.width > table.x + WRAP_EDGE_TOUCH_PT &&
    box.y - rise < table.y + table.height - WRAP_EDGE_TOUCH_PT &&
    box.y + box.height - rise > table.y + WRAP_EDGE_TOUCH_PT;
  for (const block of page.fragments) {
    if (block.kind === 'table') {
      // A w:tbl (CT_Tbl, §17.4.37) without w:tblpPr stays in the text flow.
      // The positioned fragments include the floating table we are checking.
      if (!block.positioned && overlaps(block.box)) return true;
      continue;
    }
    if (block.marker && overlaps(block.marker.picture?.box ?? block.marker.box)) return true;
    for (const line of block.lines) {
      for (const span of line.spans) {
        if (span.text.trim() && overlaps(span.box, baselineShiftPtOf(span.style))) return true;
      }
      if (line.drawings?.some((drawing) => overlaps(drawing.paintBounds))) return true;
    }
  }
  return false;
}

function mergeCycle(
  cycle: readonly Zones[],
  target: ReadonlyMap<string, number>,
  anchorOnly?: ReadonlySet<string>
): Zones {
  const placed = (zone: ExclusionZone, page: number): ExclusionZone | undefined => {
    const destination = target.get(zone.drawingNodeId);
    if (zone.frameAnchorTop === undefined || destination === undefined || destination === page)
      return zone;
    if (destination < page) return undefined;
    return leftFrameTail(zone, zone.frameAnchorTop, anchorOnly?.has(zone.drawingNodeId) ?? false);
  };
  const merged = new Map<number, readonly ExclusionZone[]>();
  for (const [page, zones] of cycle[0]!)
    merged.set(
      page,
      zones.map((zone) => placed(zone, page)).filter((zone) => zone !== undefined)
    );
  for (const zonesByPage of cycle.slice(1))
    for (const [page, zones] of zonesByPage) {
      const own = merged.get(page) ?? [];
      const known = new Set(own.map((zone) => exclusionLayoutToken([zone])));
      const added = zones
        .filter((zone) => zone.pageFramedBand === true && zone.sourceKind !== 'furniture')
        .map((zone) => placed(zone, page))
        .filter((zone) => zone !== undefined)
        .filter((zone) => !known.has(exclusionLayoutToken([zone])));
      if (added.length) merged.set(page, [...own, ...added]);
    }
  return merged;
}

/**
 * A page- or margin-relative w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57,
 * ST_VAnchor §17.18.100) follows the page of its anchor. When two tables
 * alternate pages together, the later table can cover the first anchor
 * above the first table. Keep the first table there only when its anchor
 * fits above it and the bands share horizontal space. Otherwise the first
 * table can move with its anchor and cover text on the destination page.
 * Only the later anchor must leave. Intervening lines can still fit under
 * the earlier table, even past the later anchor's old position.
 */
function separateTables(cycle: readonly Zones[], target: ReadonlyMap<string, number>) {
  const retained = new Map<string, number>();
  const anchorOnly = new Set<string>();
  if (target.size < 2) return { retained, anchorOnly };
  for (const zonesByPage of cycle) {
    for (const [page, zones] of zonesByPage) {
      let earlier: ExclusionZone | undefined;
      for (const zone of zones) {
        if (
          zone.sourceKind !== 'table' ||
          zone.continuedTablePart ||
          zone.frameAnchorTop === undefined ||
          (retained.get(zone.drawingNodeId) ?? target.get(zone.drawingNodeId) ?? page) <= page
        )
          continue;
        const top = earlier?.frameAnchorTop;
        const band = zone.verticalBand;
        if (
          earlier &&
          top !== undefined &&
          earlier.columnIndex === zone.columnIndex &&
          earlier.sourceOrder < zone.sourceOrder &&
          earlier.verticalBand.x < band.x + band.width &&
          band.x < earlier.verticalBand.x + earlier.verticalBand.width &&
          top < zone.frameAnchorTop &&
          earlier.frameAnchorBottom !== undefined &&
          earlier.frameAnchorBottom <= earlier.verticalBand.y &&
          band.y <= top &&
          top < band.y + band.height
        ) {
          retained.set(earlier.drawingNodeId, page);
          anchorOnly.add(zone.drawingNodeId);
        }
        earlier = zone;
      }
    }
  }
  return { retained, anchorOnly };
}

/**
 * A page-framed text frame (`w:framePr`, CT_FramePr, ECMA-376 Part 1 §17.3.1.11) or floating
 * table (`w:tblpPr`, CT_TblPPr, §17.4.57) that a cycle places on a later page leaves this one: the text before its anchor keeps its place here, and
 * the anchor, with the frame, starts on the later page. So its zone here is only the band from
 * the anchor top down, which turns the anchor away.
 */
function leftFrameTail(zone: ExclusionZone, top: number, anchorOnly: boolean): ExclusionZone {
  const band = { x: zone.verticalBand.x, y: top, width: zone.verticalBand.width, height: 1e4 };
  return {
    ...zone,
    ...(anchorOnly ? { anchorOnlyTail: true as const } : {}),
    y: top,
    verticalBand: band,
    input: { ...zone.input, mode: 'topAndBottom', contentBounds: band, polygon: null },
  };
}
