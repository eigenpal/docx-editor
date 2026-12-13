// Cell-box geometry shared by row layout and fragment finalize: where a cell's content box
// sits inside its border box on each page fragment.

import { borderExtentPt, type CellBorderBox, type TableBorderSide } from './table-borders.ts';
import { effectiveBorderSide } from './table-border-cascade.ts';
import type { CellMarginsPt, SemanticTableCell } from './semantic-table.ts';

/** Per-side content inset, including the applicable border clearance. */
export interface CellContentInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export function borderContentInset(
  margin: number,
  edge: CellBorderBox['top'],
  shared = false,
  collapsedHorizontal = false
): number {
  if (edge.state !== 'edge') return margin;
  const widthPt = borderExtentPt(edge);
  // Horizontal padding starts at the middle of a collapsed side rule.
  const halfInset =
    shared || (collapsedHorizontal && (edge.style === 'single' || edge.style === 'thick'));
  // Preserve the painted clearance of a hairline below the two-eighth
  // minimum for w:sz (CT_Border, ECMA-376 Part 1 §17.3.4). At zero
  // padding, truncating that clearance would put text into the stroke.
  const clearance = edge.widthPt < 0.25 ? edge.widthPt : widthPt;
  return Math.max(margin + widthPt * (halfInset ? 0.5 : 1), clearance * (shared ? 0.5 : 1));
}

/** Width reserved for a simple outer rule when placing its table. */
export function simpleRulePt(side: TableBorderSide | undefined): number {
  if (side?.state !== 'edge' || (side.style !== 'single' && side.style !== 'thick')) return 0;
  return Number.isFinite(side.widthPt) && side.widthPt > 0 ? borderExtentPt(side) : 0;
}

/**
 * The content insets of one cell, including its authored-row band clearance.
 *
 * Prefer this over {@link contentInsets} wherever a `SemanticTableCell` is in hand: it keeps
 * the span-scoped content borders and the row-scoped band clearance together, which a cell
 * that continues a vertical merge carries separately.
 */
export function cellContentInsets(
  cell: SemanticTableCell,
  collapsedBorders: boolean
): CellContentInsets {
  return contentInsets(
    cell.margins,
    cell.insetBorders ?? cell.contentBorders ?? cell.borders,
    cell.legacyContentAlignment === true && collapsedBorders,
    collapsedBorders,
    cell.contentBottomIsOuter,
    cell.centeredSideRules,
    cell.topBandClearancePt
  );
}

/**
 * Clearance a receiving cell reserves for the collapsed horizontal band above it, in points.
 *
 * The receiving row reserves the band and the row above reserves nothing. Inside one table
 * fragment the reserve is the band's full painted width, the conflict winner, whichever side
 * authored it: a narrower authored top under a wider bottom reserves the wider rule, and a
 * `w:val="nil"` on either side does not suppress a rule the other side still paints.
 *
 * Below a repeated header, `repeatBoundaryBandPt` passes the header row's bottom rule as
 * `bandPt` before mode 15, and the row keeps this authored band from mode 15.
 *
 * `bandPt` is the resolved band's painted width and `tableSide` what an inherited edge falls
 * back to. A vMerge seam paints nothing yet still reserves its inherited rule, which is why
 * the result takes the larger of the two.
 */
export function ownTopBandWidthPt(
  own: TableBorderSide,
  tableSide: TableBorderSide,
  bandPt = 0
): number {
  return Math.max(borderExtentPt(effectiveBorderSide(own, tableSide)), bandPt);
}

export function contentInsets(
  margins: CellMarginsPt,
  borders: SemanticTableCell['borders'],
  legacyCollapsedContentAlignment = false,
  collapsedBorders = true,
  bottomIsOuter = false,
  centeredSideRules = false,
  topBandClearancePt?: number
): CellContentInsets {
  const leftExtent = borderExtentPt(borders.left);
  const rightExtent = borderExtentPt(borders.right);
  const simpleRules = [borders.left, borders.right].every(
    (edge) => edge.state !== 'edge' || edge.style === 'single' || edge.style === 'thick'
  );
  // The admitted legacy table centres its simple side rules on the grid lines: content starts
  // at the margin, or at a single rule's inner half where the margin is narrower than that.
  // A thick rule wider than its margin keeps the ordinary collapsed clearance.
  const centredLegacy =
    legacyCollapsedContentAlignment &&
    simpleRules &&
    ((margins.left >= leftExtent && margins.right >= rightExtent) ||
      [borders.left, borders.right].every(
        (edge) => edge.state !== 'edge' || edge.style === 'single'
      ));
  const centred = (centeredSideRules && collapsedBorders) || centredLegacy;
  // Collapsed horizontal rules are shared by adjacent rows. Each row reserves half
  // the authored thickness; separated cells reserve an independent full border.
  // A captured reference charges a collapsed horizontal band ENTIRELY to the row below it,
  // at that row's own authored top rule, and charges the row above nothing.
  const band = collapsedBorders && topBandClearancePt !== undefined;
  const bandBottom = band && !bottomIsOuter;
  return {
    top: band
      ? margins.top + topBandClearancePt
      : borderContentInset(margins.top, borders.top, collapsedBorders),
    right: centred
      ? Math.max(margins.right, rightExtent / 2)
      : borderContentInset(margins.right, borders.right, false, collapsedBorders),
    bottom: bandBottom
      ? margins.bottom
      : borderContentInset(margins.bottom, borders.bottom, collapsedBorders && !bottomIsOuter),
    left: centred
      ? Math.max(margins.left, leftExtent / 2)
      : borderContentInset(margins.left, borders.left, false, collapsedBorders),
  };
}
