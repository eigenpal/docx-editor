// How far the text on the right of a floating table stays from the table grid.
//
// `w:rightFromText` (ST_TwipsMeasure, ECMA-376 Part 1 §22.9.2.14) of `w:tblpPr` (CT_TblPPr,
// §17.4.57) states a minimum distance from the table, not where the table ends. Captured
// mode-15 controls with single side rules of 0.5 to 4pt and distances of 0 to 15pt measure it
// from the outside of the table's side rules. The text starts at:
//
//   frame left + grid width + half the left rule + right side + max(0.5pt, w:rightFromText)
//
// The right side is half the right rule, nothing when the file turns that rule off
// (`w:val="nil"`, ST_Border, §17.18.2), or 0.75pt when no border states it. The 0.75pt, the
// 0.5pt minimum, and the half rules are measurements. The standard does not define them.
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { SemanticTableCell, SemanticTableStructure } from './semantic-table.ts';
import { effectiveBorderSide } from './table-border-cascade.ts';
import { reservedStrokePt, type TableBorderSide } from './table-borders.ts';
import { simpleRulePt } from './table-cell-geometry.ts';
import type { TableFloatPosition } from './table-float-properties.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

/** The space a right side takes when no border states it: 15 twips. */
const UNSTATED_RIGHT_SIDE_PT = 15 / 20;

/** The least distance between the outside of the table and the text on its right. */
const MIN_RIGHT_DISTANCE_PT = 0.5;

/**
 * What a cell shows on one outer side. `contentBorders` holds the winning rule, but it reads
 * a side that `w:tblBorders` (CT_TblBorders, §17.4.38) turns off as omitted, as it does a side
 * that nothing states. The authored `w:tcBorders` (CT_TcBorders, §17.4.66) and the table
 * borders keep the two apart.
 */
function outerSide(
  cell: SemanticTableCell,
  side: 'left' | 'right',
  structure: SemanticTableStructure
): TableBorderSide {
  const shown = cell.contentBorders?.[side];
  if (shown?.state === 'edge') return shown;
  return effectiveBorderSide(
    cell.borders[side],
    (cell.rowTableBorders ?? structure.tableBorders)[side]
  );
}

/** Half a single rule, or `unstated` for a side no border states; `undefined` when unmeasured. */
function sidePt(side: TableBorderSide, unstated: number): number | undefined {
  if (side.state === 'none') return 0;
  if (side.state === 'omitted') return unstated;
  if (reservedStrokePt(side) === 0) return 0;
  const rule = side.line ? 0 : simpleRulePt(side);
  return rule > 0 ? rule / 2 : undefined;
}

/**
 * How far the outside of the table reaches past the right edge of its grid, or `undefined` for
 * a shape without evidence: right-to-left columns, cell spacing, a side rule that is not a
 * single line, a row that skips an outer grid column, or rows whose outer sides differ.
 */
function trailingEdgePt(structure: SemanticTableStructure): number | undefined {
  if (structure.bidiVisual || !tableBordersCollapse(structure)) return undefined;
  const columns = structure.columnWidthsPt.length;
  let left: number | undefined;
  let right: number | undefined;
  for (const row of structure.rows) {
    const first = row.cells[0];
    const last = row.cells.at(-1);
    if (!first || !last || first.gridColumn !== 0 || last.gridColumn + last.gridSpan !== columns)
      return undefined;
    // A continued vertical merge shows the sides of the cell that starts it.
    if (!first.vMergeContinue) {
      const own = sidePt(outerSide(first, 'left', structure), 0);
      if (own === undefined || (left !== undefined && own !== left)) return undefined;
      left = own;
    }
    if (!last.vMergeContinue) {
      const own = sidePt(outerSide(last, 'right', structure), UNSTATED_RIGHT_SIDE_PT);
      if (own === undefined || (right !== undefined && own !== right)) return undefined;
      right = own;
    }
  }
  if (left === undefined || right === undefined) return undefined;
  // A grid that already starts half the left rule inside its frame carries that half with it.
  return Math.max(0, left - Math.max(0, structure.outerRuleOffsetPt ?? 0)) + right;
}

const positions = new WeakMap<SemanticTableStructure, TableFloatPosition>();

/**
 * The position of a body floating table with its measured right edge. One structure gives one
 * object, so a second read compares equal by identity and scans no rows.
 */
export function bodyFloatPosition(
  structure: SemanticTableStructure | null,
  compatibilityMode: number | undefined
): TableFloatPosition | undefined {
  if (!structure) return undefined;
  const { float } = structure;
  if (
    !float ||
    float.fromTextFrame ||
    !hasCompatibilityRule(compatibilityMode, 'floatingTableTextClearsOuterEdge')
  )
    return float;
  const known = positions.get(structure);
  if (known) return known;
  const edge = trailingEdgePt(structure);
  const position = edge === undefined ? float : { ...float, trailingEdgePt: edge };
  positions.set(structure, position);
  return position;
}

/**
 * How far the text bounds reach past the right edge of the grid, before `w:rightFromText`:
 * the measured edge plus what the stated distance lacks of the minimum. `undefined` when the
 * position has no measured edge.
 */
export function measuredRightReachPt(float: TableFloatPosition): number | undefined {
  if (float.trailingEdgePt === undefined) return undefined;
  return float.trailingEdgePt + Math.max(0, MIN_RIGHT_DISTANCE_PT - (float.distances?.right ?? 0));
}
