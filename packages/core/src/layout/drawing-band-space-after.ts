// Before compatibility mode 15, a paragraph's last line and its space after (`w:spacing`,
// CT_Spacing, ECMA-376 Part 1 §17.3.1.33) must both clear a drawing of an earlier paragraph that
// leaves the line no passage: a `wp:wrapTopAndBottom` drawing (CT_WrapTopBottom, §20.4.2.20), or
// a `wp:wrapSquare` drawing (CT_WrapSquare, §20.4.2.17) across the text on both sides. A line
// that ends above the drawing while its space after reaches into it moves below the drawing.
// Mode 15 tests the line alone. `table-band-space-after.ts` holds the rule for floating tables.
//
// Limits, each keeping the line: a square that wraps one side only, a tight or through contour,
// drawings that block the line only together, a drawing laid out in a table cell, and any other
// object that crosses the line where it stands or where it would land. The line is already
// broken, so it cannot take the width beside such an object.

import {
  mergeAvailableIntervalsAtY,
  WRAP_EDGE_TOUCH_PT,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import { crossesContent } from './narrow-wrap-clearance.ts';

/** The line under test, in page-content coordinates. */
export interface SpacedLastLine {
  /** The line top without any skip. */
  readonly top: number;
  /** The skip the line already takes below other objects. */
  readonly skip: number;
  readonly height: number;
  /** The space after that counts against a band (`floatingBandSpaceAfter`), above zero. */
  readonly after: number;
  /** The paragraph space above the line, which it keeps once below the drawing. */
  readonly above: number;
  readonly left: number;
  readonly right: number;
}

function crosses(zone: ExclusionZone, top: number, bottom: number): boolean {
  const { y, height } = zone.verticalBand;
  return top < y + height - WRAP_EDGE_TOUCH_PT && bottom > y + WRAP_EDGE_TOUCH_PT;
}

/** Whether a body drawing alone leaves no passage between `left` and `right`. */
function blocksColumn(zone: ExclusionZone, { left, right, height }: SpacedLastLine): boolean {
  if (zone.sourceKind !== undefined || zone.cellSpan) return false;
  if (zone.input.mode === 'topAndBottom') return true;
  return (
    zone.input.mode === 'square' &&
    zone.input.textSide === 'bothSides' &&
    mergeAvailableIntervalsAtY(zone.verticalBand.y, [zone], left, right, height).length === 0
  );
}

/**
 * The full skip of a last line whose space after reaches into a drawing of an earlier paragraph,
 * or `line.skip` when the line keeps its place. The skip already holds `line.above`: do not add
 * it to another one.
 */
export function drawingBandSkip(
  line: SpacedLastLine,
  zones: readonly ExclusionZone[],
  isEarlier: (paragraphId: string) => boolean
): number {
  const { height, after } = line;
  const start = line.top + line.skip;
  // Most lines stand clear of every band, so test the vertical reach first.
  if (!zones.some((zone) => crosses(zone, start, start + height + after))) return line.skip;
  const blocking: ExclusionZone[] = [];
  const others: ExclusionZone[] = [];
  for (const zone of zones) {
    const earlier = zone.earlierSection === true || isEarlier(zone.anchorParagraphId);
    if (earlier && blocksColumn(zone, line)) blocking.push(zone);
    else if (crossesContent(zone, line.left, line.right)) others.push(zone);
  }
  let top = start;
  // Each step clears one band at least, so the line takes at most one step per band.
  for (let step = 0; step < blocking.length; step += 1) {
    let bottom = -Infinity;
    for (const zone of blocking)
      if (crosses(zone, top, top + height + after))
        bottom = Math.max(bottom, zone.verticalBand.y + zone.verticalBand.height);
    if (bottom === -Infinity) break;
    top = bottom + line.above;
  }
  if (top <= start) return line.skip;
  const meets = (y: number, objects: readonly ExclusionZone[]) =>
    objects.some((zone) => crosses(zone, y, y + height));
  // A drawing that already covers the line itself is the line breaker's to clear.
  if (meets(start, zones) || meets(top, others)) return line.skip;
  return top - line.top;
}
