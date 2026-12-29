// Clear blocked rectangular passages and combined table/contour bands.
// Curved-only exclusions retain their existing scanline placement path.
import {
  mergeAvailableIntervalsAtY,
  TABLE_WRAP_MIN_PASSAGE_PT,
  WRAP_EDGE_TOUCH_PT,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import { intersectScanlineIntervals, type ScanlineInterval } from './drawing-wrap.ts';
import type { DrawingPoint } from './drawing-geometry.ts';

const EPSILON = 0.001;
const MAX_CLEARANCE_STEPS = 32;
const MAX_CURVED_SCANLINES = 128;
/** Each step of `skipToPassages` clears a band or moves down by one line height. */
const MAX_PASSAGE_STEPS = 128;

export function crossesContent(zone: ExclusionZone, left: number, right: number): boolean {
  if (zone.input.mode === 'topAndBottom') return true;
  const input = zone.input;
  let start = input.contentBounds.x;
  let end = start + input.contentBounds.width;
  for (const polygon of [input.polygon, input.clipPolygon]) {
    for (const point of polygon ?? []) {
      start = Math.min(start, point.x);
      end = Math.max(end, point.x);
    }
  }
  start -= input.wrapDistances.left + input.effectInsets.left;
  end += input.wrapDistances.right + input.effectInsets.right;
  return start < right - EPSILON && end > left + EPSILON;
}

/** Events where a polygon's expanded horizontal contour can change slope. */
function contourEvents(
  zones: readonly ExclusionZone[],
  from: number,
  to: number
): readonly number[] | undefined {
  const events = new Set<number>();
  const add = (event: number) => {
    if (event > from && event < to) events.add(event);
  };
  for (const zone of zones) {
    if (zone.verticalBand.y >= to || zone.verticalBand.y + zone.verticalBand.height <= from)
      continue;
    add(zone.verticalBand.y);
    add(zone.verticalBand.y + zone.verticalBand.height);
    const top = zone.input.wrapDistances.top + zone.input.effectInsets.top;
    const bottom = zone.input.wrapDistances.bottom + zone.input.effectInsets.bottom;
    for (const polygon of [zone.input.polygon, zone.input.clipPolygon]) {
      for (const point of polygon ?? []) {
        add(point.y - top);
        add(point.y + bottom);
        if (events.size > MAX_CURVED_SCANLINES) return undefined;
      }
    }
    if (events.size > MAX_CURVED_SCANLINES) return undefined;
  }
  return [...events].filter(Number.isFinite).sort((a, b) => a - b);
}

function isRectangularContour(polygon: readonly DrawingPoint[] | null): boolean {
  if (!polygon || polygon.length < 4) return false;
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const point of polygon) {
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  if (!(right > left && bottom > top)) return false;
  return polygon.every((point, index) => {
    const next = polygon[(index + 1) % polygon.length]!;
    const onPerimeter =
      Math.abs(point.x - left) < EPSILON ||
      Math.abs(point.x - right) < EPSILON ||
      Math.abs(point.y - top) < EPSILON ||
      Math.abs(point.y - bottom) < EPSILON;
    return (
      onPerimeter && (Math.abs(point.x - next.x) < EPSILON || Math.abs(point.y - next.y) < EPSILON)
    );
  });
}

/** Tight and through wraps follow a contour; a blocked line steps down past them. */
function steppedMode(zone: ExclusionZone): boolean {
  return zone.input.mode === 'tight' || zone.input.mode === 'through';
}

/**
 * What a passage beside floating objects must offer the line that opens in it, when the plain
 * glyph width is not the whole test (`story-own-anchors.ts`).
 */
export interface LinePassage {
  /** The narrowest passage that holds text, measured between its two edges. */
  readonly minWidth: number;
  /** The first-line indent, which the line keeps from the left edge of its passage. */
  readonly lead: number;
}

/**
 * Return a bounded vertical skip for an empty line, in page-content coordinates. With
 * `passage`, `left` is the paragraph's left edge without the first-line indent: a passage
 * must be `minWidth` wide, and the glyph must fit after `lead` from its left edge.
 *
 * `blankLinePassage` is the narrowest passage that holds a blank line on the right of a floating
 * table, between the edges of the passage. It replaces the glyph width there, and equality fits.
 * It applies only at a height where nothing but tables narrows the line.
 */
export function narrowRectangularWrapSkip(
  y: number,
  height: number,
  zones: readonly ExclusionZone[],
  left: number,
  right: number,
  glyphWidth: number,
  passage?: LinePassage,
  blankLinePassage?: number
): number {
  if (
    !(height > 0 && glyphWidth >= 0 && glyphWidth <= right - left) ||
    !Number.isFinite(glyphWidth) ||
    zones.length === 0
  )
    return 0;
  /** Whether only tables narrow the line at the tested height, so `blankLinePassage` applies. */
  let blankBesideTable = false;
  const holds = (interval: ScanlineInterval): boolean => {
    const width = interval.end - interval.start;
    if (passage)
      return (
        width >= passage.minWidth - EPSILON &&
        interval.start + passage.lead + glyphWidth <= interval.end + EPSILON
      );
    if (blankBesideTable) {
      if (interval.start > left + EPSILON) return width >= blankLinePassage! - EPSILON;
      // A passage on the left of the table keeps the test for text.
      if (interval.end < right - EPSILON && width <= TABLE_WRAP_MIN_PASSAGE_PT + EPSILON)
        return false;
    }
    return width >= glyphWidth - EPSILON;
  };
  // Rectangles alone can prove that no passage fits. A curved contour can only
  // remove more space; it cannot reopen those passages as its later bands widen.
  const rectangular = zones.filter(
    (zone) =>
      zone.input.mode === 'square' ||
      zone.input.mode === 'topAndBottom' ||
      (steppedMode(zone) && isRectangularContour(zone.input.polygon))
  );
  const contour = zones.filter(
    (zone) => steppedMode(zone) && !rectangular.includes(zone) && crossesContent(zone, left, right)
  );
  let relevant: readonly ExclusionZone[] | undefined;
  const relevantZones = () =>
    (relevant ??= zones.filter((zone) => crossesContent(zone, left, right)));
  const clearBlockingBands = (position: number): number => {
    let bottom = position;
    const ordered = [...relevantZones()].sort((a, b) => a.verticalBand.y - b.verticalBand.y);
    for (const zone of ordered) {
      if (zone.verticalBand.y >= bottom + height - WRAP_EDGE_TOUCH_PT) break;
      bottom = Math.max(bottom, zone.verticalBand.y + zone.verticalBand.height);
    }
    return bottom - y;
  };
  let scanlines = 0;
  let combinedBlocked = false;
  /** A floating table took part, so contour events, not line steps, pace the scan. */
  let besideTable = false;
  let current = y;
  for (let attempt = 0; attempt < MAX_CLEARANCE_STEPS; attempt++) {
    // A band that only touches the line's top or bottom edge does not block it (`WRAP_EDGE_TOUCH_PT`).
    const active = rectangular.filter(
      (zone) =>
        zone.verticalBand.y < current + height - WRAP_EDGE_TOUCH_PT &&
        zone.verticalBand.y + zone.verticalBand.height > current + WRAP_EDGE_TOUCH_PT
    );
    // A contour that the rectangles cannot stand for also blocks the line when it leaves no
    // passage as wide as the glyph. Without this check the glyph was put into a narrower gap.
    const contourActive = contour.some(
      (zone) =>
        zone.verticalBand.y < current + height - WRAP_EDGE_TOUCH_PT &&
        zone.verticalBand.y + zone.verticalBand.height > current + WRAP_EDGE_TOUCH_PT
    );
    if (active.length === 0 && !combinedBlocked && !contourActive) return current - y;
    const wrapsTable = active.some(
      (zone) => zone.sourceKind === 'table' && crossesContent(zone, left, right)
    );
    blankBesideTable =
      blankLinePassage !== undefined &&
      wrapsTable &&
      !contourActive &&
      active.every((zone) => zone.sourceKind === 'table' || !crossesContent(zone, left, right));
    // A leading control still needs the table's minimum passage. Clear before
    // publishing its zero-width span, which would prevent later line clearance.
    if (glyphWidth === 0 && !passage && !wrapsTable && !combinedBlocked) return current - y;

    // A line can start above the float while its lower glyph band intersects it.
    // Intersect all relevant scanlines instead of probing only the line's top.
    let available: readonly ScanlineInterval[] = [{ start: left, end: right }];
    const samples = [current + EPSILON, current + height - WRAP_EDGE_TOUCH_PT];
    for (const zone of active) samples.push(Math.max(current, zone.verticalBand.y) + EPSILON);
    for (const sample of samples) {
      available = intersectScanlineIntervals(
        available,
        mergeAvailableIntervalsAtY(sample, rectangular, left, right, 0, blankBesideTable)
      ).filter(holds);
      if (available.length === 0) break;
    }
    if (available.length > 0) {
      // Probe the full contours when one crosses the line, or when a table's minimum
      // passage can remove the last space beside a curved drawing.
      const tableCombined = wrapsTable && rectangular.length !== zones.length;
      besideTable ||= tableCombined;
      if (!combinedBlocked && !tableCombined && !contourActive) return current - y;
      const events = contourEvents(relevantZones(), current, current + height);
      if (!events)
        return combinedBlocked || tableCombined ? clearBlockingBands(current) : current - y;
      let combined: readonly ScanlineInterval[] = [{ start: left, end: right }];
      const probes = [current + EPSILON, current + height - WRAP_EDGE_TOUCH_PT];
      for (const event of events) {
        if (event > current && event < current + height) {
          probes.push(Math.max(current + EPSILON, event - EPSILON));
          probes.push(Math.min(current + height - EPSILON, event + EPSILON));
        }
      }
      for (const probe of probes) {
        if (++scanlines > MAX_CURVED_SCANLINES) return clearBlockingBands(current);
        combined = intersectScanlineIntervals(
          combined,
          mergeAvailableIntervalsAtY(probe, zones, left, right, 0, blankBesideTable)
        ).filter(holds);
        if (combined.length === 0) break;
      }
      if (combined.length > 0) return current - y;
      combinedBlocked = true;
      // Beside a table, recheck at the next contour event or line-height step: unlike
      // rectangles, a curved exclusion can release a passage before its vertical band ends.
      // A line blocked by a contour wrap alone steps down by its own height.
      current = Math.min(
        current + height,
        besideTable ? (events.find((event) => event > current + EPSILON) ?? Infinity) : Infinity
      );
      continue;
    }
    if (wrapsTable && rectangular.length !== zones.length) combinedBlocked = besideTable = true;
    let next = Infinity;
    for (const zone of active) {
      const bottom = zone.verticalBand.y + zone.verticalBand.height;
      if (!(bottom > current + EPSILON)) continue;
      // A line blocked by a contour wrap moves down in steps of its own height, to the first
      // step clear of the contour. A square or full-width band moves it to the band's bottom.
      next = Math.min(
        next,
        steppedMode(zone)
          ? current + Math.max(1, Math.ceil((bottom - current - EPSILON) / height)) * height
          : bottom
      );
    }
    if (!Number.isFinite(next) || next <= current || next - y > 100_000)
      return combinedBlocked ? clearBlockingBands(current) : current - y;
    current = next;
  }
  return combinedBlocked ? clearBlockingBands(current) : current - y;
}

/**
 * How far an empty line at `y` moves down to the first height where `holds` accepts the passages
 * beside the floats. A line that no float touches is accepted. Square and full-width bands move
 * the line to their bottom, and a contour wrap moves it by its own height, as in
 * {@link narrowRectangularWrapSkip}. Returns 0 when the bounded search finds no such height.
 */
export function skipToPassages(
  y: number,
  height: number,
  zones: readonly ExclusionZone[],
  left: number,
  right: number,
  holds: (passages: readonly ScanlineInterval[]) => boolean
): number {
  if (!(height > 0)) return 0;
  const relevant = zones.filter((zone) => crossesContent(zone, left, right));
  let current = y;
  for (let step = 0; step < MAX_PASSAGE_STEPS; step += 1) {
    const active = relevant.filter(
      (zone) =>
        // The line has already cleared the full-width bands at its first height.
        (step > 0 || zone.input.mode !== 'topAndBottom') &&
        zone.verticalBand.y < current + height - WRAP_EDGE_TOUCH_PT &&
        zone.verticalBand.y + zone.verticalBand.height > current + WRAP_EDGE_TOUCH_PT
    );
    if (
      active.length === 0 ||
      (!active.some((zone) => zone.input.mode === 'topAndBottom') &&
        holds(mergeAvailableIntervalsAtY(current + EPSILON, zones, left, right, height)))
    )
      return current - y;
    let next = Infinity;
    for (const zone of active)
      next = Math.min(
        next,
        steppedMode(zone) ? current + height : zone.verticalBand.y + zone.verticalBand.height
      );
    if (!Number.isFinite(next) || next <= current || next - y > 100_000) return 0;
    current = next;
  }
  return 0;
}
