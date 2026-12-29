// The wrap exclusion a placed floating table publishes for the text beside it.
//
// One builder serves the body, header and footer floats (`table-float-exclusion.ts`) and the
// floats a table cell holds (`cell-float-tables.ts`), so a table wraps text the same way
// wherever it floats.
import { TABLE_WRAP_MIN_PASSAGE_PT, type ExclusionZone } from './drawing-exclusion.ts';
import type { ParagraphFragmentRecord, TableFragmentRecord } from './semantic-records.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { authoredLeftDistancePt } from './table-float-frame.ts';
import { measuredRightReachPt } from './table-float-trailing-edge.ts';
import type { TableFloatPosition } from './semantic-table.ts';
import { reservedStrokePt } from './table-borders.ts';

const NO_DISTANCES = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/** Record the anchor interval before a page-framed table can displace it in the next pass. */
export function withTableAnchor(
  zone: ExclusionZone,
  anchor: ParagraphFragmentRecord
): ExclusionZone {
  const top = anchor.box.y;
  if (anchor.fragmentIndex !== 0 || !anchor.paragraphEnd || top >= zone.verticalBand.y)
    return { ...zone, frameAnchorTop: top };
  // Exact w:spacing (CT_Spacing, ECMA-376 Part 1 §17.3.1.33) can leave a
  // text span taller than its line. Keep that text clear of the table too.
  let bottom = top;
  for (const line of anchor.lines) {
    bottom = Math.max(bottom, line.box.y + (line.wrapHeight ?? line.box.height));
    for (const span of line.spans)
      if (span.text.length) bottom = Math.max(bottom, span.box.y + span.box.height);
    if (bottom > zone.verticalBand.y) break;
  }
  return { ...zone, frameAnchorTop: top, frameAnchorBottom: bottom };
}

/**
 * How far a floating table's own outer rules reach past its grid, per side: the full authored
 * width of the widest rule, or nothing without one. The fragment box IS the grid
 * (`columnEdges` run from 0 to `box.width`), so the rule adds a term to
 * `w:leftFromText`/`w:rightFromText` rather than replacing one.
 *
 * Text on the right of a body table that the mode-15 controls cover takes
 * `measuredRightReachPt` instead. There the full width holds only for equal side rules on a
 * grid that starts at its frame: half of each rule, not the whole right one.
 */
function outerRuleWidths(fragment: TableFragmentRecord): {
  readonly left: number;
  readonly right: number;
} {
  const columnCount = Math.max(0, fragment.columnEdges.length - 1);
  let left = 0;
  let right = 0;
  for (const row of fragment.rows) {
    for (const cell of row.cells) {
      const borders = cell.borders;
      if (!borders) continue;
      const first = cell.gridColumn <= 0;
      const last = cell.gridColumn + cell.gridSpan >= columnCount;
      if (first) left = Math.max(left, reservedStrokePt(borders.left));
      if (last) right = Math.max(right, reservedStrokePt(borders.right));
      for (const segment of borders.edgeSegments ?? []) {
        if (first && segment.side === 'left') left = Math.max(left, reservedStrokePt(segment.edge));
        if (last && segment.side === 'right')
          right = Math.max(right, reservedStrokePt(segment.edge));
      }
    }
  }
  return { left, right };
}

/**
 * Whether a table band from `bandLeft` to `bandRight` (its grid plus its side text distances)
 * leaves no passage for text in the column: none wider than a quarter inch on either side.
 */
export function leavesNoPassage(
  bandLeft: number,
  bandRight: number,
  columnLeft: number,
  columnWidth: number
): boolean {
  const passage = Math.max(bandLeft - columnLeft, columnLeft + columnWidth - bandRight);
  return passage <= TABLE_WRAP_MIN_PASSAGE_PT;
}

/**
 * A negative w:tblpY (ST_SignedTwipsMeasure, ECMA-376 Part 1 §17.18.81)
 * raises a text-anchored table (w:tblpPr, CT_TblPPr, §17.4.57).
 */
export function raisedAboveText(float: TableFloatPosition): boolean {
  return float.vertAnchor === 'text' && !float.ySpec && float.yPt < 0;
}

/**
 * The band reaches above the anchor when w:topFromText (ST_TwipsMeasure,
 * ECMA-376 Part 1 §22.9.2.14) exceeds the signed vertical offset.
 */
export function bandRisesAboveText(float: TableFloatPosition): boolean {
  const top = float.distances?.top ?? 0;
  return float.vertAnchor === 'text' && !float.ySpec && float.yPt < top;
}

/**
 * Whether a body table that leaves no passage keeps its place and moves the earlier lines its
 * band covers. A raised table always does. Since mode 15 a w:topFromText (ST_TwipsMeasure,
 * ECMA-376 Part 1 §22.9.2.14) larger than the offset does too. A table that takes its position
 * from a text frame (w:framePr, CT_FramePr, §17.3.1.11) clears the earlier text instead.
 */
export function bandMovesCoveredLines(
  float: TableFloatPosition,
  compatibilityMode: number | undefined
): boolean {
  return (
    raisedAboveText(float) ||
    (bandRisesAboveText(float) &&
      !float.fromTextFrame &&
      hasCompatibilityRule(compatibilityMode, 'floatingTableGapMovesLines'))
  );
}

/** The text column a floating table wraps, and how its zone reaches earlier lines. */
export interface TableWrapColumn {
  readonly left: number;
  readonly width: number;
  readonly columnIndex: number;
  /** A page- or margin-positioned table also wraps the earlier lines it covers. */
  readonly pageFramed: boolean;
  /**
   * Whether a band that leaves no passage moves the earlier lines it covers (see
   * {@link ExclusionZone.reachesEarlierLines}); the caller decides when that applies.
   */
  readonly reachesWhenSpanning: boolean;
  /**
   * Whether a band that leaves a passage wraps the earlier lines it crosses (see
   * {@link ExclusionZone.wrapsEarlierLines}); the caller decides when that applies.
   */
  readonly wrapsWhenRising?: boolean;
}

/** The wrap exclusion of one placed floating table fragment. */
export function floatingTableZone(
  block: TableFragmentRecord,
  metadata: {
    readonly anchorId: string;
    readonly float: TableFloatPosition;
    readonly sourceOrder: number;
  },
  column: TableWrapColumn
): ExclusionZone {
  const grid = block.box;
  const distances = metadata.float.distances ?? NO_DISTANCES;
  // A zero authored distance keeps the plain grid edge here. The authored left distance
  // decides, not the frame indent that `distances.left` also holds.
  const rules = outerRuleWidths(block);
  const ruleLeft = authoredLeftDistancePt(metadata.float) > 0 ? rules.left : 0;
  const ruleRight = distances.right > 0 ? rules.right : 0;
  const box = {
    x: grid.x - ruleLeft,
    y: grid.y,
    width: grid.width + ruleLeft + ruleRight,
    height: grid.height,
  };
  // Only text takes the measured right edge. `verticalBand` keeps the edge above, which places
  // other tables beside this one (`table-float-collision.ts`, `w:tblOverlap`).
  const reach = measuredRightReachPt(metadata.float);
  const textBox = reach === undefined ? box : { ...box, width: grid.width + ruleLeft + reach };
  const { left, width, pageFramed } = column;
  const spans = leavesNoPassage(
    grid.x - distances.left,
    grid.x + grid.width + distances.right,
    left,
    width
  );
  const reaches = !pageFramed && spans && column.reachesWhenSpanning;
  return {
    sourceKind: 'table',
    drawingNodeId: `table:${block.tableId}`,
    anchorParagraphId: metadata.anchorId,
    anchorModelStart: 0,
    sourceOrder: metadata.sourceOrder,
    paintLayer: 'inFront',
    relativeHeight: 0,
    allowOverlap: true,
    columnIndex: column.columnIndex,
    // A page- or margin-positioned table does not move with the text before it, so it also
    // wraps or moves the earlier lines it covers on its page.
    ...(pageFramed ? { pageFramedBand: true } : reaches ? { reachesEarlierLines: true } : {}),
    ...(reaches && !raisedAboveText(metadata.float) ? { keepsSpaceBelow: true } : {}),
    ...(!pageFramed && !spans && column.wrapsWhenRising ? { wrapsEarlierLines: true } : {}),
    ...(block.fragmentIndex > 0 ? { continuedTablePart: true } : {}),
    y: box.y,
    verticalBand: {
      x: box.x - distances.left,
      y: box.y - distances.top,
      width: box.width + distances.left + distances.right,
      height: box.height + distances.top + distances.bottom,
    },
    input: {
      // A band that leaves no passage and moves earlier lines moves empty ones too.
      mode:
        (box.x - distances.left <= left && box.x + box.width + distances.right >= left + width) ||
        (spans && (pageFramed || reaches))
          ? 'topAndBottom'
          : 'square',
      contentBounds: textBox,
      polygon: null,
      clipPolygon: null,
      wrapDistances: distances,
      effectInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      textSide: 'bothSides',
      contentLeft: left,
      contentRight: left + width,
    },
  };
}
