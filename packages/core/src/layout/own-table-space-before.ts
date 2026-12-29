// A paragraph at the top of a page drops its space before (`w:spacing`, CT_Spacing, ECMA-376
// Part 1 §17.3.1.33). When a floating table that it anchors (`w:tblpPr`, CT_TblPPr, §17.4.57)
// leaves passages too narrow for its first word, the line moves below the table. Since
// compatibility mode 15 that line keeps the dropped space there, once: it no longer opens the
// page. The clauses do not state this, so it is an observed rule. `topAndBottomSkipBeforeLine`
// holds the same rule for a table that leaves no passage.
//
// Limits, each keeping the line at the table's bottom edge: the later part of a table that breaks
// across pages, and any other object that the paragraph would meet on its way down. Its lines are
// already broken, so they cannot take the width beside such an object.

import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { WRAP_EDGE_TOUCH_PT, type ExclusionZone } from './drawing-exclusion.ts';
import { crossesContent } from './narrow-wrap-clearance.ts';
import type { PendingLine } from './pending-line.ts';

/** A paragraph whose first line the line breaker moved, in page-content coordinates. */
export interface LineBelowOwnTable {
  readonly paragraphId: string;
  /** The first line's top without any skip. */
  readonly top: number;
  /** The skip the first line already takes, which includes `above`. */
  readonly skip: number;
  /** The space before that the fragment applied. The page top drops it, so it is then zero. */
  readonly above: number;
  /** The space before that the paragraph has away from the page top. */
  readonly spaceBefore: number;
  readonly left: number;
  readonly right: number;
  /** All lines of the paragraph. */
  readonly lines: readonly Pick<PendingLine, 'height' | 'exclusionSkipBefore'>[];
  readonly regionBottom: () => number;
}

const bottomOf = ({ verticalBand }: ExclusionZone): number => verticalBand.y + verticalBand.height;

/** The full skip of the first line, with the dropped space when its own table moved it down. */
export function skipBelowOwnTable(
  line: LineBelowOwnTable,
  zones: readonly ExclusionZone[],
  compatibilityMode: number | undefined
): number {
  const { skip, above, left, right } = line;
  const dropped = line.spaceBefore - above;
  if (!hasCompatibilityRule(compatibilityMode, 'lineBelowOwnTableKeepsSpaceBefore')) return skip;
  const start = line.top + skip;
  const own = zones.some(
    (zone) =>
      zone.sourceKind === 'table' &&
      zone.anchorParagraphId === line.paragraphId &&
      !zone.continuedTablePart &&
      zone.input.mode === 'square' &&
      Math.abs(bottomOf(zone) + above - start) <= WRAP_EDGE_TOUCH_PT
  );
  if (!own) return skip;
  let end = start + dropped;
  for (const [index, { height, exclusionSkipBefore }] of line.lines.entries())
    end += height + (index > 0 ? (exclusionSkipBefore ?? 0) : 0);
  end = Math.min(end, line.regionBottom());
  const meets = zones.some(
    (zone) =>
      zone.verticalBand.y < end - WRAP_EDGE_TOUCH_PT &&
      bottomOf(zone) > start + WRAP_EDGE_TOUCH_PT &&
      crossesContent(zone, left, right)
  );
  return meets ? skip : skip + dropped;
}
