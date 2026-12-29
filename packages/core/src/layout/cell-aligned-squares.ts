// Where the anchored objects of a cell paragraph sit after its empty mark cleared them.
//
// In a `w:tc` (CT_Tc, ECMA-376 Part 1, §17.4.65), an aligned `wp:wrapSquare` object
// (CT_WrapSquare, §20.4.2.17) can leave no passage for the mark of a paragraph that holds only
// anchored objects. The mark then moves below the object. An object that `wp:positionV`
// (CT_PosV, §20.4.2.11; ST_RelFromV, §20.4.3.5) places from the line keeps the place that the
// line had before the move, so the object does not follow the mark that it pushed.

import type { OoxmlNode } from '@docx-editor.dev/core/store';
import {
  cellAnchorScope,
  holdsOnlyAnchors,
  isAlignedCellSquare,
  type CellAnchorScope,
} from './cell-anchor-layout.ts';
import { anchorParagraphBox } from './cell-lifted-anchors.ts';
import {
  anchoredDrawingAtomsInParagraph,
  drawingModelOffsetsInParagraph,
} from './drawing-atom-walk.ts';
import { synthesizeParagraphWrapExclusionZones } from './drawing-exclusion.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import { DEFAULT_REVISION_DISPLAY_MODE } from './revision-projection.ts';
import type { LayoutBox, LineRecord, ParagraphBorderStrokeRecord } from './semantic-records.ts';
import type { TableFlowDeps } from './table-flow-deps.ts';

const TOUCH = 0.01;

/** Whether the paragraph holds only anchored objects, one of them an aligned square. */
export function holdsAlignedCellSquare(
  paragraph: OoxmlNode,
  drawings: InlineDrawingLayoutContext
): boolean {
  const atoms = anchoredDrawingAtomsInParagraph(paragraph, drawings);
  return (
    atoms.some((atom) => isAlignedCellSquare(atom.projection)) &&
    holdsOnlyAnchors(paragraph, atoms.length)
  );
}

/** The lines that the anchored objects of a placed cell paragraph follow. */
export function cellAnchorLines(
  paragraph: OoxmlNode,
  fragment: {
    readonly box: LayoutBox;
    readonly lines: readonly LineRecord[];
    readonly spacing: { readonly before: number };
    readonly borders?: readonly ParagraphBorderStrokeRecord[];
    readonly undrawnBorderSpace?: { readonly above: number };
    readonly anchorDisplacement?: number;
  },
  deps: TableFlowDeps,
  scope: CellAnchorScope = cellAnchorScope(true, deps, paragraph.id)
): readonly LineRecord[] {
  const { lines } = fragment;
  const [first, ...rest] = lines;
  const drawings = deps.inlineDrawingLayout;
  if (!first || !drawings || !scope.inTableCell || scope.headerFooterCell) return lines;
  const rule = fragment.borders?.find((stroke) => stroke.side === 'top');
  const origin =
    fragment.box.y +
    fragment.spacing.before +
    (fragment.undrawnBorderSpace?.above ?? 0) +
    (rule ? rule.box.height + rule.edge.spacePt : 0);
  const moved = first.box.y - origin;
  if (moved <= TOUCH || !holdsAlignedCellSquare(paragraph, drawings)) return lines;
  const { x, width } = anchorParagraphBox(fragment);
  const own = synthesizeParagraphWrapExclusionZones({
    paragraph,
    paragraphId: paragraph.id,
    drawingLayout: drawings,
    contentLeft: 0,
    contentRight: width,
    paragraphStartY: 0,
    anchorLineTopByModelStart: new Map(
      [...drawingModelOffsetsInParagraph(paragraph).values()].map((start) => [start, 0])
    ),
    anchorCellBox: { x: 0, y: 0, width, height: 1 },
    cellAnchorScope: scope,
    displayMode: deps.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
    ...(deps.revisionAuthorFilter ? { revisionAuthorFilter: deps.revisionAuthorFilter } : {}),
    ...(deps.hostedStory ? { layoutTextboxStory: deps.hostedStory.layoutTextboxStoryFor } : {}),
  });
  const feet = own
    .filter((zone) => zone.cellPlaced)
    .map(({ verticalBand: band }) => band.y + band.height);
  // An exact w:trHeight (CT_Height, §17.4.80) stops the mark at the row bottom, above the foot.
  // Then only a float of another paragraph can also have moved the line.
  const crossed = (): boolean =>
    (deps.pageExclusionZones?.() ?? []).some(
      ({ anchorParagraphId, verticalBand: band }) =>
        anchorParagraphId !== paragraph.id &&
        band.x < x + width &&
        band.x + band.width > x &&
        band.y < first.box.y &&
        band.y + band.height > origin
    );
  const cleared =
    feet.some((foot) => Math.abs(foot - moved) <= TOUCH) ||
    (feet.some((foot) => foot > moved) && !crossed());
  return cleared ? [{ ...first, box: { ...first.box, y: origin } }, ...rest] : lines;
}
