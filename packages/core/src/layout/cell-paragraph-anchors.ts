// The anchored objects of a cell-flow paragraph: their publication, and the room they claim.
//
// A wrapping object laid out in a table cell and positioned from its paragraph or line stays
// inside its cell: a negative offset stops at the cell box top (`anchor-content-top.ts`), and
// the cell grows until it holds the whole object, so the next row starts below it. The text
// after it in the same cell still wraps around it, so only the cell's bottom moves, never
// the paragraph's. An object that does not wrap (`wrapNone`, in front of or behind the
// text) keeps its offset and claims no room.
//
// Near the page bottom (`cellAnchorPageFit`), a line whose object would end below the page
// waits for the row's next page in modern modes; in legacy modes the row moves whole.

import { layoutBoxBottomBelowExtentTop } from './turned-float-layout.ts';
import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { wrapsText } from './anchor-content-top.ts';
import { anchorParagraphBox } from './cell-lifted-anchors.ts';
import { cellAnchorLines } from './cell-aligned-squares.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import {
  alignsToCellFrameTop,
  anchorLaidOutInCell,
  cellAnchorScope,
  holdsOnlyAnchors,
  isAlignedCellSquare,
  type CellAnchorScope,
} from './cell-anchor-layout.ts';
import {
  anchoredDrawingAtomsInParagraph,
  drawingModelOffsetsInParagraph,
} from './drawing-atom-walk.ts';
import {
  emuToPointsSafe,
  measureInlineDrawing,
  publishAnchoredDrawingsForParagraph,
} from './drawing-layout.ts';
import { revisionMarkupHidesDrawing } from './revision-markup-projection.ts';
import { textSizedProjection } from './textbox-placement.ts';
import {
  DEFAULT_REVISION_DISPLAY_MODE,
  projectedRevisions,
  type RevisionAttribution,
} from './revision-projection.ts';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  LineRecord,
  ParagraphBorderStrokeRecord,
  ParagraphSpacing,
} from './semantic-records.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import type { CellParagraphPlacementOptions } from './table-cell-paragraph-options.ts';

/** Publish (or defer to the row) the anchored objects of one placed cell paragraph. */
export function publishCellParagraphAnchors(
  deps: TableFlowDeps,
  placed: {
    readonly paragraph: OoxmlNode;
    readonly paragraphId: string;
    readonly paragraphBox: LayoutBox;
    readonly lines: readonly LineRecord[];
    readonly originX: number;
    readonly top: number;
    readonly maxBottom: number;
    readonly cellContentWidth: number;
    readonly anchorScope: CellAnchorScope;
  }
): void {
  if (!deps.inlineDrawingLayout || !deps.anchorFrameBase || !deps.pageContentClip) return;
  const { paragraph, paragraphId, paragraphBox, lines } = placed;
  if (deps.deferAnchoredDrawings) {
    deps.deferAnchoredDrawings({
      paragraph,
      paragraphId,
      paragraphBox,
      lines,
      cellOriginX: placed.originX,
      cellContentWidth: placed.cellContentWidth,
    });
    return;
  }
  if (!deps.collectAnchoredDrawings) return;
  const cellBox = Object.freeze({
    x: placed.originX,
    y: placed.top,
    width: placed.cellContentWidth,
    height: Math.max(0, placed.maxBottom - placed.top),
  });
  deps.collectAnchoredDrawings(
    publishAnchoredDrawingsForParagraph({
      paragraph,
      paragraphId,
      paragraphBox,
      lines,
      drawingLayout: deps.inlineDrawingLayout,
      frameBase: deps.anchorFrameBase(),
      columnBox: deps.columnBoxForParagraph?.(paragraphBox) ?? paragraphBox,
      cellBox,
      cellContentBox: cellBox,
      pageClip: deps.pageContentClip(),
      cellAnchorScope: placed.anchorScope,
      measurer: deps.measurer,
      ...(deps.hostedStory ? { layoutTextboxStory: deps.hostedStory.layoutTextboxStoryFor } : {}),
      ...(deps.displayMode ? { displayMode: deps.displayMode } : {}),
      ...(deps.revisionAuthorFilter ? { revisionAuthorFilter: deps.revisionAuthorFilter } : {}),
    })
  );
}

/**
 * A cell object and its offset from the paragraph, line, or content margin.
 * `start` is its model offset in the paragraph. The display mode filters its revisions.
 */
interface ParagraphAnchorEntry {
  readonly atomId: string;
  readonly projection: DrawingProjection;
  readonly start: number;
  readonly revisions: readonly RevisionAttribution[];
  readonly frame: 'paragraph' | 'line' | 'margin';
  readonly offset: number;
  /** The object wraps text, so it claims room in its cell; others only align with it. */
  readonly wraps: boolean;
  /** An aligned square of a paragraph that holds only anchored objects; its offset is zero. */
  readonly aligned: boolean;
}

/** A {@link ParagraphAnchorEntry} with how far below its frame's top the object ends. */
interface ParagraphAnchorReach extends ParagraphAnchorEntry {
  readonly reach: number;
}

/** Page fit, row growth, and vertical alignment measure the same object from the same origin. */
function anchorBottomAt(
  anchor: ParagraphAnchorReach,
  cellTop: number,
  paragraphTop: number,
  lineTop: number
): number {
  if (anchor.frame === 'margin') return cellTop + anchor.reach;
  return (anchor.frame === 'line' ? lineTop : paragraphTop) + anchor.reach;
}

/**
 * Per immutable paragraph node: every layout pass asks this of every cell paragraph, and most
 * hold no object, so the walk runs once per paragraph. The entries hold for every display
 * mode; the caller filters them by revision.
 */
const entriesByParagraph = new WeakMap<OoxmlElement, readonly ParagraphAnchorEntry[]>();

/** The entries that claim room in their cell: the objects that wrap text. */
const wrappingByParagraph = new WeakMap<OoxmlElement, readonly ParagraphAnchorEntry[]>();

function wrappingAnchorEntries(
  paragraph: OoxmlElement,
  drawingLayout: NonNullable<TableFlowDeps['inlineDrawingLayout']>
): readonly ParagraphAnchorEntry[] {
  const cached = wrappingByParagraph.get(paragraph);
  if (cached) return cached;
  const all = paragraphAnchorEntries(paragraph, drawingLayout);
  const wrapping = all.every((entry) => entry.wraps)
    ? all
    : Object.freeze(all.filter((entry) => entry.wraps));
  wrappingByParagraph.set(paragraph, wrapping);
  return wrapping;
}

function paragraphAnchorEntries(
  paragraph: OoxmlElement,
  drawingLayout: NonNullable<TableFlowDeps['inlineDrawingLayout']>
): readonly ParagraphAnchorEntry[] {
  const cached = entriesByParagraph.get(paragraph);
  if (cached) return cached;
  const entries: ParagraphAnchorEntry[] = [];
  const atoms = anchoredDrawingAtomsInParagraph(paragraph, drawingLayout);
  const offsets = atoms.length > 0 ? drawingModelOffsetsInParagraph(paragraph) : null;
  const anchorOnly = holdsOnlyAnchors(paragraph, atoms.length);
  for (const atom of atoms) {
    const projection = atom.projection;
    const vertical = projection.position?.vertical;
    // In a w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65), a wp:anchor (CT_Anchor,
    // §20.4.2.3) with wp:wrapSquare (CT_WrapSquare, §20.4.2.17) can have a
    // wp:posOffset (ST_PositionOffset, §§20.4.2.12 and 20.4.3.3) from the
    // content margin. An aligned square starts at the top of its frame. Beside text,
    // fixedCellSquares holds the ones that align to the margin.
    const aligned = anchorOnly && isAlignedCellSquare(projection);
    const marginOffset =
      vertical?.relativeFrom === 'margin' &&
      vertical.offsetEmu !== null &&
      vertical.offsetEmu >= 0 &&
      projection.wrap === 'square';
    if (
      projection.hidden ||
      projection.anchor?.simplePos ||
      (vertical?.relativeFrom !== 'paragraph' &&
        vertical?.relativeFrom !== 'line' &&
        vertical?.relativeFrom !== 'margin') ||
      (!aligned &&
        (vertical.align !== null || (vertical.relativeFrom === 'margin' && !marginOffset)))
    )
      continue;
    const offset = aligned ? 0 : emuToPointsSafe(vertical.offsetEmu ?? 0);
    const start = offsets?.get(atom.atomId);
    if (offset === null || start === undefined) continue;
    const frame = vertical.relativeFrom;
    const wraps = wrapsText(projection.wrap);
    // A wrapping object's negative paragraph offset stops at the cell top; a line offset
    // counts from its line. An object that does not wrap keeps its offset.
    const top = wraps && frame === 'paragraph' ? Math.max(0, offset) : offset;
    entries.push({
      atomId: atom.atomId,
      projection,
      start,
      revisions: atom.revisions,
      frame,
      offset: top,
      wraps,
      aligned,
    });
  }
  const frozen = Object.freeze(entries);
  entriesByParagraph.set(paragraph, frozen);
  return frozen;
}

/**
 * The entry with its reach. A text box or drawing group that fits its text (`a:spAutoFit`,
 * CT_TextShapeAutofit, ECMA-376 Part 1, 21.1.2.1.4) reaches to its fitted bottom, not to its
 * saved `wp:extent` (CT_PositiveSize2D, 20.4.2.7), so the cell grows only to hold the box as
 * it is drawn.
 */
function withReach(entry: ParagraphAnchorEntry, deps: TableFlowDeps): ParagraphAnchorReach {
  // The cache outlives a settings edit, which keeps the paragraph node but can change how a
  // turned object lays out. The current drawing context holds that, so read the projection again.
  const current = deps.inlineDrawingLayout?.projectionForAtom?.(entry.atomId) ?? entry.projection;
  const projection = textSizedProjection(current, deps.hostedStory?.layoutTextboxStoryFor);
  // A turned object ends at the bottom of its turned box (`turned-float-layout.ts`).
  const reach = layoutBoxBottomBelowExtentTop(projection, measureInlineDrawing(projection));
  return { ...entry, projection: current, reach: entry.offset + reach };
}

/**
 * The bottom of the lowest wrapping in-cell object this paragraph fragment positions, if any.
 * As in publishing, an object counts only on the line that holds it and only when the display
 * mode shows it, so a split paragraph grows only the cell part that draws the object.
 */
function paragraphAnchorBottom(
  paragraph: OoxmlElement,
  fragment: {
    readonly box: LayoutBox;
    readonly lines: readonly LineRecord[];
    readonly spacing: ParagraphSpacing;
    readonly borders?: readonly ParagraphBorderStrokeRecord[];
    readonly anchorDisplacement?: number;
  },
  deps: TableFlowDeps,
  scope: CellAnchorScope,
  cellTop: number,
  wrappingOnly: boolean
): number | undefined {
  if (!deps.inlineDrawingLayout) return undefined;
  // A paragraph moved below its own lifted object keeps that object where it was.
  const paragraphTop = anchorParagraphBox(fragment).y;
  let lowest: number | undefined;
  const anchors = visibleInCellReaches(paragraph, deps, scope, wrappingOnly);
  if (anchors.length === 0) return undefined;
  const lines = cellAnchorLines(paragraph, fragment, deps, scope);
  for (const anchor of anchors) {
    // w:vAlign (CT_VerticalJc, §17.4.83) moves the text, not an object that the margin holds.
    if (!wrappingOnly && anchor.aligned && anchor.frame === 'margin') continue;
    const line = lines.find(
      (candidate) => anchor.start >= candidate.range.start && anchor.start < candidate.range.end
    );
    if (!line) continue;
    const bottom = anchorBottomAt(anchor, cellTop, paragraphTop, line.box.y);
    if (lowest === undefined || bottom > lowest) lowest = bottom;
  }
  return lowest;
}

/** The paragraph's wrapping objects a display mode shows and the cell lays out in it. */
function visibleInCellReaches(
  paragraph: OoxmlElement,
  deps: TableFlowDeps,
  scope: CellAnchorScope,
  wrappingOnly = true
): readonly ParagraphAnchorReach[] {
  if (!deps.inlineDrawingLayout) return [];
  const displayMode = deps.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const entries = wrappingOnly
    ? wrappingAnchorEntries(paragraph, deps.inlineDrawingLayout)
    : paragraphAnchorEntries(paragraph, deps.inlineDrawingLayout);
  if (entries.length === 0) return [];
  return entries
    .filter(
      ({ projection, revisions, aligned }) =>
        !(aligned && scope.headerFooterCell) &&
        !revisionMarkupHidesDrawing(revisions, displayMode, deps.revisionAuthorFilter) &&
        projectedRevisions(revisions, displayMode, deps.revisionAuthorFilter) !== null &&
        anchorLaidOutInCell(projection, scope)
    )
    .map((entry) => withReach(entry, deps));
}

/**
 * The page-fit test for a table-cell paragraph's lines, or null when no rule or object applies.
 * A line whose object would end below the row's page bottom (`cellPageBottom`) waits for the
 * row's next page in modern modes (`wrappedAnchorsEndAtBottomMargin`), unless nothing of the
 * cell is placed yet on a row at the page top. In legacy modes (`wrappedAnchorsEndOnSheet`) the
 * line stays and the crossing goes to `onCellAnchorCrossing`, so the row-start probe moves the
 * row whole. An exact row has no page bottom here: it clips its content instead. Frames are
 * those publishing uses: the cell content top, the paragraph top, or the line top.
 */
export function cellAnchorPageFit(
  paragraph: OoxmlElement,
  deps: TableFlowDeps,
  top: number,
  options: CellParagraphPlacementOptions | undefined
): ((line: AnchorLineRange, lineTop: number, placed: number) => boolean) | null {
  const maxBottom = deps.cellPageBottom;
  if (options?.inTableCell !== true || maxBottom === undefined || !Number.isFinite(maxBottom))
    return null;
  if (!deps.inlineDrawingLayout) return null;
  if (wrappingAnchorEntries(paragraph, deps.inlineDrawingLayout).length === 0) return null;
  const modern = hasCompatibilityRule(deps.compatibilityMode, 'wrappedAnchorsEndAtBottomMargin');
  const reports =
    !modern &&
    deps.onCellAnchorCrossing !== undefined &&
    deps.rowAtPageStart === false &&
    hasCompatibilityRule(deps.compatibilityMode, 'wrappedAnchorsEndOnSheet');
  if (!modern && !reports) return null;
  const anchors = visibleInCellReaches(paragraph, deps, cellAnchorScope(true, deps, paragraph.id));
  if (anchors.length === 0) return null;
  // The margin base of wp:positionV (CT_PosV, §20.4.2.11; ST_RelFromV,
  // §20.4.3.5) excludes the height of earlier paragraphs in the same cell.
  const cellTop = top - (options.contentAbove ?? 0);
  const holdsAligned = anchors.some((anchor) => anchor.aligned);
  return (line, placedTop, placed) => {
    // An aligned square keeps its line's place when only the empty mark moves below it.
    const lineTop =
      holdsAligned && line.anchorClearanceBefore !== undefined
        ? placedTop - Math.max(0, (line.exclusionSkipBefore ?? 0) - line.anchorClearanceBefore)
        : placedTop;
    const crosses = anchors.some(
      (anchor) =>
        anchor.start >= line.start &&
        anchor.start < line.end &&
        anchorBottomAt(anchor, cellTop, top, lineTop) > maxBottom + BOTTOM_TOLERANCE
    );
    if (!crosses) return false;
    if (reports) deps.onCellAnchorCrossing!();
    return modern && !(options.aloneOnPage === true && placed === 0);
  };
}

/** The model range of a broken line. */
interface AnchorLineRange {
  readonly start: number;
  readonly end: number;
  readonly exclusionSkipBefore?: number;
  readonly anchorClearanceBefore?: number;
}

/** Points a bottom may pass the page by and still count as ending on it (float rounding). */
const BOTTOM_TOLERANCE = 0.01;

/**
 * A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) that aligns to the
 * top margin inside a w:tc (CT_Tc, §17.4.65) stays at that cell's top.
 * Use the same wp:positionV (CT_PosV, §20.4.2.11) and wp:align (ST_AlignV,
 * §§20.4.2.2 and 20.4.3.2) as placement while the cell height is unknown.
 * Only the owning cell uses its wp:wrapSquare (CT_WrapSquare, §20.4.2.17)
 * before the anchor paragraph. A column span alone cannot identify a row.
 */
export function fixedCellSquares(
  blocks: readonly OoxmlElement[],
  deps: TableFlowDeps,
  maxBottom: number
): ReadonlySet<ExclusionZone> | undefined {
  const layout = deps.inlineDrawingLayout;
  const zones = layout && deps.pageExclusionZones?.();
  if (!layout || !zones?.length) return undefined;
  let fixed: Set<ExclusionZone> | undefined;
  for (const zone of zones) {
    if (!zone.cellSpan || !zone.pageFramedBand || zone.input.mode !== 'square') continue;
    // Row pagination still owns a band that would cross this fragment's limit.
    if (zone.verticalBand.y + zone.verticalBand.height > maxBottom + 0.001) continue;
    const paragraph = paragraphById(blocks, zone.anchorParagraphId);
    if (!paragraph) continue;
    const atom = anchoredDrawingAtomsInParagraph(paragraph, layout).find(
      (entry) => entry.projection.drawingNodeId === zone.drawingNodeId
    );
    const vertical = atom?.projection.position?.vertical;
    if (
      vertical?.relativeFrom === 'margin' &&
      (vertical.align === 'top' || alignsToCellFrameTop(vertical.relativeFrom, vertical.align)) &&
      !atom?.projection.anchor?.simplePos
    )
      (fixed ??= new Set()).add(zone);
  }
  return fixed;
}

/**
 * A table cell's content bottom, grown to hold the wrapping objects its paragraphs lay out
 * in it. Story boxes that reuse cell flow (headers, footers, text boxes) keep their bottom.
 */
export function cellBottomWithAnchors(
  contentTop: number,
  bottom: number,
  blocks: readonly OoxmlElement[],
  fragments: readonly BlockFragmentRecord[],
  deps: TableFlowDeps,
  inTableCell: boolean | undefined,
  fixed?: ReadonlySet<ExclusionZone>
): number {
  if (inTableCell !== true) return bottom;
  // A split cell holds the square only on the fragment with the anchor.
  if (fixed)
    for (const zone of fixed) {
      if (
        fragments.some(
          (f) =>
            f.kind === 'paragraph' &&
            f.paragraphId === zone.anchorParagraphId &&
            f.lines.some(
              (l) => l.range.start <= zone.anchorModelStart && zone.anchorModelStart < l.range.end
            )
        )
      )
        bottom = Math.max(bottom, zone.verticalBand.y + zone.verticalBand.height);
    }
  return Math.max(bottom, lowestAnchorBottom(blocks, fragments, deps, contentTop, true));
}

/**
 * The lowest bottom edge of the cell's offset objects, or `-Infinity` when there is none.
 * It reads the same entries, reach and display-mode filter as {@link cellBottomWithAnchors},
 * so alignment and row height measure each object the same way.
 */
export function cellAnchorsAlignedBottom(
  contentTop: number,
  blocks: readonly OoxmlElement[],
  fragments: readonly BlockFragmentRecord[],
  deps: TableFlowDeps
): number {
  return lowestAnchorBottom(blocks, fragments, deps, contentTop, false);
}

/** Block id to paragraph, per immutable block list: a cell asks once per fragment. */
const paragraphsByBlocks = new WeakMap<readonly OoxmlElement[], Map<string, OoxmlElement>>();

function paragraphById(blocks: readonly OoxmlElement[], id: string): OoxmlElement | undefined {
  let byId = paragraphsByBlocks.get(blocks);
  if (!byId) {
    byId = new Map();
    for (const block of blocks) if (block.kind === 'paragraph') byId.set(block.id, block);
    paragraphsByBlocks.set(blocks, byId);
  }
  return byId.get(id);
}

function lowestAnchorBottom(
  blocks: readonly OoxmlElement[],
  fragments: readonly BlockFragmentRecord[],
  deps: TableFlowDeps,
  cellTop: number,
  wrappingOnly: boolean
): number {
  let lowest = Number.NEGATIVE_INFINITY;
  const drawingLayout = deps.inlineDrawingLayout;
  if (!drawingLayout || fragments.length === 0) return lowest;
  for (const fragment of fragments) {
    if (fragment.kind !== 'paragraph') continue;
    const paragraph = paragraphById(blocks, fragment.paragraphId);
    if (!paragraph) continue;
    const entries = wrappingOnly
      ? wrappingAnchorEntries(paragraph, drawingLayout)
      : paragraphAnchorEntries(paragraph, drawingLayout);
    if (entries.length === 0) continue;
    const scope = cellAnchorScope(true, deps, fragment.paragraphId);
    const anchorBottom = paragraphAnchorBottom(
      paragraph,
      fragment,
      deps,
      scope,
      cellTop,
      wrappingOnly
    );
    if (anchorBottom !== undefined && anchorBottom > lowest) lowest = anchorBottom;
  }
  return lowest;
}
