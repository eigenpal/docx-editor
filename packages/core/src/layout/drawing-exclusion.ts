import type { BodyAnchorFrameBase } from './body-flow-helpers.ts';
import { resolveParagraphAnchorPosition } from './paragraph-anchor-position.ts';
import {
  storyOwnAnchorsCarved,
  storyOwnAnchorTop,
  storyOwnBand,
  storySheetFrame,
} from './story-own-anchors.ts';
import { revisionMarkupHidesDrawing } from './revision-markup-projection.ts';
// Anchored drawing exclusion zones and paint-layer ordering (typed-drawings-and-images task 9).
//
// Wrap exclusions feed paragraph line breaking; behind/inFront wrapNone produce none.

import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import {
  anchoredDrawingAtomsInParagraph,
  emuToPointsSafe,
  drawingModelOffsetsInParagraph,
  measureInlineDrawing,
  resolveAnchoredDrawingPosition,
  type AnchoredDrawingLayoutFallback,
  type AnchoredDrawingRecord,
  type InlineDrawingLayoutContext,
} from './drawing-layout.ts';
import {
  anchoredOutOfCell,
  breakTimeCellPlacement,
  holdsOnlyAnchors,
  isAlignedCellSquare,
  type CellAnchorScope,
} from './cell-anchor-layout.ts';
import { legacyCellMarkBand } from './legacy-cell-mark-band.ts';
import { followsParagraphTop } from './following-anchor-tops.ts';
import { drawingGeometryFromProjection } from './drawing-geometry.ts';
import { paintLayerOf, sortDrawingsForPaint, type DrawingPaintLayer } from './drawing-overlap.ts';
import { paragraphBandTop, topAndBottomBandAnchorY } from './top-and-bottom-clearance.ts';
import {
  DEFAULT_REVISION_DISPLAY_MODE,
  revisionsVisible,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from './revision-projection.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import {
  paragraphTextIntervalsOverBand,
  verticalBandOfExclusion,
  type ScanlineInterval,
  type WrapExclusionInput,
} from './drawing-wrap.ts';
import type { LayoutBox } from './semantic-records.ts';
import type { TextboxStoryLayouter } from './inline-textbox-flow.ts';
import { textSizedProjection } from './textbox-placement.ts';
import { layoutBoxSize } from './turned-float-layout.ts';
import { wrapExclusionInputForProjection, wrapProducesExclusion } from './float-wrap-input.ts';

export { wrapExclusionInputForProjection, wrapProducesExclusion } from './float-wrap-input.ts';

export { compareDrawingPaintOrder, paintLayerOf, sortDrawingsForPaint } from './drawing-overlap.ts';
export type { DrawingPaintLayer } from './drawing-overlap.ts';

/** Maximum page-to-page deferrals before publishing with {@link AnchoredDrawingLayoutFallback}. */
export const MAX_ANCHOR_PAGE_DEFERRALS = 8;

/**
 * Maximum full-document reflow passes while wrap exclusions converge.
 *
 * The loop already ends the moment it revisits a zone state, so this budget bounds a LONG
 * NON-REPEATING drift, not an oscillation — and exhausting it refuses the document outright.
 * Eight was too tight to be that guard: `float-wrap-comprehensive-test.docx` with only its
 * font family changed, so the floats and anchors are identical and only the line metrics
 * differ, needs TWELVE passes and then settles. At eight it exported nothing at all.
 *
 * Measured: that document converges at 12, 16, 24 and 64 and fails at 8. Sixteen keeps the
 * guard against genuinely pathological input with headroom over the worst case seen. A pass
 * costs a full layout, but the loop only runs again while the zone map actually changed,
 * which for ordinary documents is once or twice.
 */
export const MAX_DRAWING_EXCLUSION_REFLOW_PASSES = 16;

/** Passages of a quarter inch or less beside a floating table hold no text. */
export const TABLE_WRAP_MIN_PASSAGE_PT = 18;
/**
 * The narrowest passage beside a drawing with square wrap (`wp:wrapSquare`, CT_WrapSquare,
 * ECMA-376 Part 1 §20.4.2.17) that holds text: a quarter inch. The standard gives no minimum.
 */
export const SQUARE_WRAP_MIN_PASSAGE_PT = 18;

/**
 * A layout refusal. A body wrap reflow that does not settle raises it only inside a
 * column-balance trial (the band does not fit) or before the hidden-furniture retry; otherwise
 * it publishes its last pass, as a header or footer reflow does
 * (`unsettled-exclusion-layout.ts`). Wrapping page furniture that leaves body text no room
 * raises it too; only the hidden-furniture retry handles that case.
 */
export class DrawingExclusionConvergenceError extends Error {
  readonly name = 'DrawingExclusionConvergenceError';
  constructor(message = 'drawing exclusion reflow did not converge') {
    super(message);
  }
}

export {
  MAX_TOP_AND_BOTTOM_CLEARANCE_ATTEMPTS,
  topAndBottomSkipBeforeLine,
  travellingTopAndBottomSkip,
} from './top-and-bottom-clearance.ts';

/** The header or footer object a furniture exclusion zone comes from. */
export interface FurnitureZoneSource {
  readonly partName: string;
  readonly kind: 'drawing' | 'table' | 'frame';
  readonly nodeId: string;
}

/**
 * One zone's identity across the zones of a page. A body zone is its drawing node; a furniture
 * zone joins its part, kind, and node with U+0000, which no XML id can hold.
 */
export function exclusionZoneIdentity(zone: ExclusionZone): string {
  const source = zone.furnitureSource;
  return source ? `${source.partName}\0${source.kind}\0${source.nodeId}` : zone.drawingNodeId;
}

export interface ExclusionZone {
  /** Objects outside body drawing flow publish their exclusion directly instead of synthesizing it. */
  readonly sourceKind?: 'table' | 'frame' | 'furniture';
  /** Minimum usable passage beside a text frame. Drop caps impose no minimum. */
  readonly minPassagePt?: number;
  /** Body table whose visible fragment cites a footnote on this page. */
  readonly footnoteTableId?: string;
  /** An earlier section on a shared sheet reaches every line and column here. */
  readonly earlierSection?: boolean;
  /**
   * The header or footer object a `furniture` zone comes from. Node ids are unique only within
   * one part, so a furniture zone is identified by its part, its kind, and its node together
   * (see {@link exclusionZoneIdentity}), never by a composed id string.
   */
  readonly furnitureSource?: FurnitureZoneSource;
  readonly drawingNodeId: string;
  readonly anchorParagraphId: string;
  /** UTF-16 model offset of the anchor atom — exclusions apply at/after this point in the paragraph. */
  readonly anchorModelStart: number;
  /**
   * The band's vertical position is resolved against the page or a margin, not against the
   * anchor's own flow position, so it cannot move when the text beside it reflows.
   *
   * Such a band excludes every line it crosses on its page, including lines that PRECEDE the
   * anchor — a picture pinned to the top of the margin wraps the paragraphs above its anchor
   * exactly as it wraps the ones below. Flow-relative bands (`paragraph`, `line`) stay
   * forward-only: reaching back would move the anchor that positions them.
   */
  readonly pageFramedBand?: boolean;
  /**
   * A text-anchored table whose band rises above its anchor and leaves no text passage. Like a
   * page-framed band it moves the earlier lines it covers on its page below it. Its own position
   * leaves out that move, so it does not chase its anchor.
   */
  readonly reachesEarlierLines?: boolean;
  /** The earlier lines this table's `w:topFromText` alone moves keep their space before below it. */
  readonly keepsSpaceBelow?: true;
  /**
   * A page-framed text frame's or floating table's anchor top on the zone's page, where the
   * text after the float resumes. `cycleZones` uses it to keep the anchor off a page that the
   * float leaves.
   */
  readonly frameAnchorTop?: number;
  /** Bottom of the anchor paragraph when it fits above its page-framed table. */
  readonly frameAnchorBottom?: number;
  /** A departing table moves its own anchor without displacing earlier paragraphs. */
  readonly anchorOnlyTail?: true;
  /**
   * A text-anchored table, beside which text passes, whose band rises above its anchor top: a
   * negative `w:tblpY`, or a `w:topFromText` larger than the offset. The earlier lines on its page
   * that the band crosses wrap beside it. Its own position leaves out the lines that wrap adds
   * (`tableWrapShares` in `paragraph-drawing-wrap.ts`), so it does not chase its anchor.
   */
  readonly wrapsEarlierLines?: boolean;
  /** A later part of a floating table that breaks across pages, not the part placed first. */
  readonly continuedTablePart?: boolean;
  readonly sourceOrder: number;
  readonly paintLayer: DrawingPaintLayer;
  readonly relativeHeight: number;
  readonly allowOverlap: boolean;
  /** Owning column index in a multi-column section — 0 for single-column and HF stories. */
  readonly columnIndex: number;
  /** Resolved top edge in page-content coordinates after overlap displacement. */
  readonly y: number;
  /** The paragraph top the picture follows one for one (`followsParagraphTop`), if any. */
  readonly paragraphTop?: number;
  readonly verticalBand: LayoutBox;
  readonly input: WrapExclusionInput;
  /** A header or footer paragraph's own object, carved where it is (`story-own-anchors.ts`). */
  readonly storyPlaced?: true;
  /** A square that the cell paragraph mark must clear when no space remains beside it. */
  readonly cellPlaced?: true;
  /** The table cell that lays the object out (`AnchoredDrawingRecord.cellSpan`). */
  readonly cellSpan?: { readonly left: number; readonly right: number };
}

export interface ExclusionColumnLayout {
  readonly columnCount: number;
  readonly columnGapPt: number;
  readonly contentWidth: number;
  readonly columnLefts?: readonly number[];
  readonly columnWidths?: readonly number[];
}

/** Column that owns an anchored drawing's horizontal center in a multi-column section. */
export function columnIndexForDrawing(
  drawing: Pick<AnchoredDrawingRecord, 'x' | 'width'>,
  layout: ExclusionColumnLayout
): number {
  const count = Math.max(1, layout.columnCount);
  if (count <= 1) return 0;
  const centerX = drawing.x + drawing.width / 2;
  if (layout.columnLefts && layout.columnWidths && layout.columnLefts.length === count) {
    for (let index = 0; index < count; index += 1) {
      const left = layout.columnLefts[index]!;
      const right = left + layout.columnWidths[index]!;
      if (centerX >= left - 0.001 && centerX < right + 0.001) return index;
    }
    return count - 1;
  }
  const gap = layout.columnGapPt;
  const columnWidth = (layout.contentWidth - gap * (count - 1)) / count;
  for (let index = 0; index < count; index += 1) {
    const left = index * (columnWidth + gap);
    const right = left + columnWidth;
    if (centerX >= left - 0.001 && centerX < right + 0.001) return index;
  }
  return count - 1;
}

export { verticalBandOfExclusion };

/** Vertical frames whose resolved origin does not depend on where the anchor flows. */
export function pageFramedVertically(frame: AnchoredDrawingRecord['verticalFrame']): boolean {
  return frame !== 'paragraph' && frame !== 'line';
}

export function exclusionZoneFromAnchoredDrawing(options: {
  readonly drawing: AnchoredDrawingRecord;
  readonly projection: DrawingProjection;
  readonly sourceOrder: number;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly columnIndex?: number;
  readonly yOverride?: number;
}): ExclusionZone | null {
  // `behindDoc` controls the paint layer. The wrap target controls text exclusion and
  // already maps `wrapNone` to `behind` or `inFront`.
  if (!wrapProducesExclusion(options.drawing.wrap)) return null;
  const y = options.yOverride ?? options.drawing.y;
  const input = wrapExclusionInputForProjection({
    projection: options.projection,
    geometry: options.drawing.geometry,
    contentLeft: options.contentLeft,
    contentRight: options.contentRight,
    anchorX: options.drawing.x,
    anchorY: y,
  });
  if (!input) return null;
  return Object.freeze({
    drawingNodeId: options.drawing.drawingNodeId,
    anchorParagraphId: options.drawing.anchorParagraphId,
    anchorModelStart: options.drawing.start,
    ...(pageFramedVertically(options.drawing.verticalFrame) ? { pageFramedBand: true } : {}),
    sourceOrder: options.sourceOrder,
    paintLayer: paintLayerOf(options.drawing),
    relativeHeight: options.drawing.relativeHeight,
    allowOverlap: options.drawing.allowOverlap,
    columnIndex: options.columnIndex ?? 0,
    y,
    ...(followsParagraphTop(options.drawing, options.projection)
      ? { paragraphTop: options.drawing.verticalFrameOrigin }
      : {}),
    verticalBand: verticalBandOfExclusion(input),
    input,
    ...(options.drawing.cellSpan ? { cellSpan: options.drawing.cellSpan } : {}),
  });
}

/**
 * How far, in points, a line may reach into a band's top or bottom edge and stay clear of it.
 * Edges that meet differ by float noise, so without a margin rounding chose the wrap.
 */
export const WRAP_EDGE_TOUCH_PT = 0.01;

export function mergeAvailableIntervalsAtY(
  y: number,
  zones: readonly ExclusionZone[],
  contentLeft: number,
  contentRight: number,
  lineHeight = 0,
  /** A blank line also fits a passage of exactly `TABLE_WRAP_MIN_PASSAGE_PT` beside a table. */
  acceptsTableMinimum = false
): readonly ScanlineInterval[] {
  let available: ScanlineInterval[] = [{ start: contentLeft, end: contentRight }];
  let wrapsTable = false;
  let minPassagePt = 0;
  for (const zone of zones) {
    const band = zone.verticalBand;
    // Square wrap excludes the glyph band; polygon wrap clears its contour across the band.
    const banded = zone.input.mode !== 'topAndBottom' && lineHeight > 0;
    if (
      y > band.y + band.height - WRAP_EDGE_TOUCH_PT ||
      (banded ? y + lineHeight <= band.y + WRAP_EDGE_TOUCH_PT : y < band.y)
    )
      continue;
    const probeY = banded ? Math.max(y, band.y) : y;
    const atY = paragraphTextIntervalsOverBand(
      probeY,
      banded ? y + lineHeight : y,
      zone.input,
      contentLeft,
      contentRight
    );
    // A floating table, or a drawing with square wrap (`wp:wrapSquare`, CT_WrapSquare,
    // §20.4.2.17), that narrows the line keeps it from narrow passages.
    const narrows = !atY.some(
      (interval) => interval.start <= contentLeft && interval.end >= contentRight
    );
    if (zone.sourceKind === 'table' && narrows) wrapsTable = true;
    if (narrows) {
      const minimum =
        zone.sourceKind === undefined && zone.input.mode === 'square'
          ? SQUARE_WRAP_MIN_PASSAGE_PT
          : zone.minPassagePt;
      if (minimum) minPassagePt = Math.max(minPassagePt, minimum);
    }
    const next: ScanlineInterval[] = [];
    for (const base of available) {
      for (const clip of atY) {
        const start = Math.max(base.start, clip.start);
        const end = Math.min(base.end, clip.end);
        if (end > start + 0.000_001) next.push(Object.freeze({ start, end }));
      }
    }
    available = next;
    if (available.length === 0) break;
  }
  // Check the final intersection. Two wide passages can leave a narrow gap.
  // Tables require more than a quarter inch. Drawings and frames accept equality.
  if (wrapsTable && minPassagePt <= TABLE_WRAP_MIN_PASSAGE_PT)
    available = available.filter(
      (interval) =>
        interval.end - interval.start >
        TABLE_WRAP_MIN_PASSAGE_PT + (acceptsTableMinimum ? -0.001 : 0.001)
    );
  else if (minPassagePt)
    available = available.filter(
      (interval) => interval.end - interval.start >= minPassagePt - 0.001
    );
  return Object.freeze(available);
}

export function remainingWidthAtX(x: number, intervals: readonly ScanlineInterval[]): number {
  for (const interval of intervals) {
    if (x >= interval.start - 0.000_001 && x < interval.end - 0.000_001) {
      return Math.max(0, interval.end - x);
    }
  }
  return 0;
}

/** The passage after the one that holds `x` on the same line, or null when none follows. */
export function nextPassageAfterX(
  x: number,
  intervals: readonly ScanlineInterval[]
): ScanlineInterval | null {
  let foundCurrent = false;
  for (const interval of intervals) {
    if (!foundCurrent) {
      foundCurrent = x >= interval.start - 0.000_001 && x < interval.end - 0.000_001;
      continue;
    }
    if (interval.end - interval.start > 0.001) return interval;
  }
  return null;
}

/** First text passage whose right edge is strictly past `x`. */
export function firstAvailableIntervalAtOrAfter(
  x: number,
  intervals: readonly ScanlineInterval[]
): ScanlineInterval | null {
  for (const interval of intervals) {
    if (interval.end > x + 0.000_001) return interval;
  }
  return null;
}

/** Snap `x` forward to the start of the first available passage at/after `x`. */
export function snapXToAvailableInterval(
  x: number,
  intervals: readonly ScanlineInterval[]
): { readonly x: number; readonly available: number } | null {
  const interval = firstAvailableIntervalAtOrAfter(x, intervals);
  if (!interval) return null;
  const snapped = Math.max(x, interval.start);
  const available = interval.end - snapped;
  if (available <= 0.001) return null;
  return Object.freeze({ x: snapped, available });
}

function shiftWrapInput(input: WrapExclusionInput, dx: number, dy: number): WrapExclusionInput {
  const bounds = input.contentBounds;
  return Object.freeze({
    ...input,
    contentBounds: Object.freeze({
      ...bounds,
      x: bounds.x + dx,
      y: bounds.y + dy,
    }),
    contentLeft: input.contentLeft + dx,
    contentRight: input.contentRight + dx,
    ...(input.contourFoot === undefined ? {} : { contourFoot: input.contourFoot + dy }),
    ...(input.polygon
      ? {
          polygon: input.polygon.map((point) =>
            Object.freeze({ x: point.x + dx, y: point.y + dy })
          ),
        }
      : {}),
    ...(input.clipPolygon
      ? {
          clipPolygon: input.clipPolygon.map((point) =>
            Object.freeze({ x: point.x + dx, y: point.y + dy })
          ),
        }
      : {}),
  });
}

export function withAnchoredDrawingLayoutFallback(
  drawing: AnchoredDrawingRecord,
  layoutFallback: AnchoredDrawingLayoutFallback
): AnchoredDrawingRecord {
  return Object.freeze({ ...drawing, layoutFallback });
}

/** Shift page-content exclusion zones into a cell-local coordinate space. */
export function localizeExclusionZones(
  zones: readonly ExclusionZone[],
  originX: number,
  originY: number,
  contentClip?: { readonly left: number; readonly right: number }
): readonly ExclusionZone[] {
  if (zones.length === 0) return zones;
  return Object.freeze(
    zones.map((zone) => {
      const band = zone.verticalBand;
      const input = zone.input;
      return Object.freeze({
        ...zone,
        y: zone.y - originY,
        ...(zone.paragraphTop !== undefined ? { paragraphTop: zone.paragraphTop - originY } : {}),
        verticalBand: Object.freeze({
          ...band,
          x: band.x - originX,
          y: band.y - originY,
        }),
        input: Object.freeze({
          ...shiftWrapInput(input, -originX, -originY),
          contentLeft: contentClip?.left ?? input.contentLeft - originX,
          contentRight: contentClip?.right ?? input.contentRight - originX,
        }),
      });
    })
  );
}

/** Keep earlier zones and the fixed squares of the paragraph’s own cell. */
export function filterExclusionZonesForParagraphOrder(
  zones: readonly ExclusionZone[],
  paragraphOrder: number,
  orderOfParagraph: (paragraphId: string) => number | undefined,
  fixedSquares?: ReadonlySet<ExclusionZone>
): readonly ExclusionZone[] {
  return Object.freeze(
    zones.filter((zone) => {
      if (zone.sourceKind === 'furniture' || zone.earlierSection || fixedSquares?.has(zone))
        return true;
      const anchorOrder = orderOfParagraph(zone.anchorParagraphId);
      if (anchorOrder === undefined) return zone.sourceOrder <= paragraphOrder;
      return anchorOrder <= paragraphOrder;
    })
  );
}

/** Paragraph-local square/tight/through zones synthesized during break. */
export function synthesizeParagraphWrapExclusionZones(options: {
  readonly frameBase?: BodyAnchorFrameBase;
  readonly paragraph: OoxmlNode;
  readonly paragraphId: string;
  readonly drawingLayout: InlineDrawingLayoutContext;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly paragraphStartY: number;
  readonly anchorLineTopByModelStart: ReadonlyMap<number, number>;
  readonly sourceOrderOf?: (drawingNodeId: string) => number | undefined;
  readonly anchorCellBox?: LayoutBox | null;
  /** With {@link anchorCellBox}: what decides the cell's anchors' `layoutInCell`. */
  readonly cellAnchorScope?: CellAnchorScope;
  /** Which revisions this pass resolves away — see {@link publishAnchoredDrawingsForParagraph}. */
  readonly displayMode?: RevisionDisplayMode;
  readonly revisionAuthorFilter?: RevisionAuthorFilter;
  /** Lays out a text box story, so an unwrapped box carves the width its text gives it. */
  readonly layoutTextboxStory?: TextboxStoryLayouter;
  /** A header or footer paragraph: its objects carve where they are (`story-own-anchors.ts`). */
  readonly storyOwn?: import('./story-own-anchors.ts').StoryOwnLineAnchor | undefined;
}): readonly ExclusionZone[] {
  const atoms = anchoredDrawingAtomsInParagraph(options.paragraph, options.drawingLayout);
  if (atoms.length === 0) return Object.freeze([]);
  const offsets = drawingModelOffsetsInParagraph(options.paragraph);
  const displayMode = options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const zones: ExclusionZone[] = [];
  // A drawing the display mode resolves away publishes no record, so it must carve no
  // hole either: the original view must not wrap text around an insertion it hides.
  const carving = atoms.filter(
    (atom) =>
      revisionsVisible(atom.revisions, displayMode, options.revisionAuthorFilter) &&
      !revisionMarkupHidesDrawing(atom.revisions, displayMode, options.revisionAuthorFilter) &&
      !anchoredOutOfCell(atom.projection, options) &&
      wrapProducesExclusion(atom.projection.wrap) &&
      atom.projection.wrap !== 'topAndBottom'
  );
  const placed = (atom: (typeof atoms)[number]) =>
    textSizedProjection(atom.projection, options.layoutTextboxStory);
  const storyOwn = storyOwnAnchorsCarved(carving.map(placed), options) && options.storyOwn;
  for (const atom of carving) {
    const modelStart = offsets.get(atom.atomId);
    if (modelStart === undefined) continue;
    const lineTop = options.anchorLineTopByModelStart.get(modelStart);
    if (lineTop === undefined) continue;
    const projection = placed(atom);
    // A header or footer object can be where the sheet puts it across the page.
    const sheet = storySheetFrame(projection, options.storyOwn, !!storyOwn);
    const frameBase = options.frameBase ?? sheet;
    const resolved = resolveParagraphAnchorPosition(projection, {
      ...(frameBase ? { frameBase } : {}),
      contentLeft: options.contentLeft,
      contentRight: options.contentRight,
      lineY: options.frameBase ? options.paragraphStartY + lineTop : lineTop,
      ownerPartName: options.drawingLayout.ownerPartName,
      ...(sheet ? {} : breakTimeCellPlacement(projection, options)),
    });
    const ownTop = storyOwn ? storyOwnAnchorTop(projection, options) : null;
    // ECMA-376 Part 1, w:tc (CT_Tc, §17.4.65), wp:anchor (CT_Anchor, §20.4.2.3),
    // wp:wrapSquare (CT_WrapSquare, §20.4.2.17). Measure wp:posOffset
    // (ST_PositionOffset, §20.4.2.12, §20.4.3.3) from the wp:positionV base
    // (CT_PosV, §20.4.2.11, ST_RelFromV, §20.4.3.5), even for a zero offset.
    // The margin starts at the cell content top. Neither base follows the anchor line.
    const vertical = projection.position?.vertical;
    const offset =
      options.cellAnchorScope?.inTableCell &&
      projection.wrap === 'square' &&
      !projection.anchor?.simplePos &&
      (vertical?.relativeFrom === 'paragraph' || vertical?.relativeFrom === 'margin') &&
      vertical.align == null &&
      vertical.offsetEmu != null &&
      vertical.offsetEmu >= 0
        ? emuToPointsSafe(vertical.offsetEmu)
        : null;
    const cellOffset =
      offset !== null && vertical?.relativeFrom === 'margin'
        ? offset - (options.cellAnchorScope?.contentAbove ?? 0)
        : offset;
    // In w:hdr and w:ftr (CT_HdrFtr, ECMA-376 Part 1, §§17.10.4 and 17.10.3),
    // a zero paragraph offset leaves the empty cell mark at the anchor. Text still wraps.
    const keepMark =
      options.cellAnchorScope?.headerFooterCell &&
      vertical?.relativeFrom === 'paragraph' &&
      offset === 0;
    // An aligned square starts at the top of its frame. It blocks only an empty mark.
    const aligned =
      options.cellAnchorScope?.inTableCell &&
      !options.cellAnchorScope.headerFooterCell &&
      isAlignedCellSquare(projection) &&
      holdsOnlyAnchors(options.paragraph, atoms.length);
    const alignedTop =
      aligned && vertical?.relativeFrom === 'margin'
        ? -(options.cellAnchorScope?.contentAbove ?? 0)
        : lineTop;
    const anchorY = options.frameBase
      ? resolved.y
      : (ownTop ?? options.paragraphStartY + (cellOffset ?? alignedTop));
    const measure = measureInlineDrawing(projection);
    const geometry = drawingGeometryFromProjection({
      projection,
      anchorX: resolved.x,
      anchorY,
      extentWidth: measure.width,
      extentHeight: measure.height,
    });
    const wrapped = wrapExclusionInputForProjection({
      projection,
      geometry,
      contentLeft: options.contentLeft,
      contentRight: options.contentRight,
      anchorX: resolved.x,
      anchorY,
    });
    if (!wrapped) continue;
    const input = aligned ? legacyCellMarkBand(options.paragraph, atom.atomId, wrapped) : wrapped;
    zones.push(
      Object.freeze({
        drawingNodeId: atom.atomId,
        anchorParagraphId: options.paragraphId,
        anchorModelStart: modelStart,
        sourceOrder:
          options.sourceOrderOf?.(atom.projection.drawingNodeId) ?? Number.MAX_SAFE_INTEGER,
        paintLayer: atom.projection.anchor?.behindDocument
          ? ('behind' as const)
          : ('inFront' as const),
        relativeHeight: atom.projection.anchor?.relativeHeight ?? 0,
        allowOverlap: atom.projection.anchor?.allowOverlap ?? true,
        columnIndex: 0,
        y: anchorY,
        ...(aligned || (cellOffset !== null && !keepMark) ? { cellPlaced: true as const } : {}),
        ...storyOwnBand(input, verticalBandOfExclusion(input), ownTop !== null && storyOwn),
      })
    );
  }
  zones.sort((left, right) => left.sourceOrder - right.sourceOrder);
  return Object.freeze(zones);
}

/** Paragraph-local topAndBottom zones synthesized during break (stable across reflow passes). */
export function synthesizeParagraphTopAndBottomZones(options: {
  readonly paragraph: OoxmlNode;
  readonly paragraphId: string;
  readonly drawingLayout: InlineDrawingLayoutContext;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly paragraphStartY: number;
  readonly anchorLineTopByModelStart: ReadonlyMap<number, number>;
  readonly sourceOrderOf?: (drawingNodeId: string) => number | undefined;
  readonly columnIndex?: number;
  /** Set inside a table cell; with the scope, drops the anchors laid out off the cell. */
  readonly anchorCellBox?: LayoutBox | null;
  readonly cellAnchorScope?: CellAnchorScope;
  /** Which revisions this pass resolves away — see {@link publishAnchoredDrawingsForParagraph}. */
  readonly displayMode?: RevisionDisplayMode;
  readonly revisionAuthorFilter?: RevisionAuthorFilter;
  /** The body page's frames, which place a page- or margin-framed band at its own position. */
  readonly frameBase?: BodyAnchorFrameBase;
  /** Lays out text box stories, so a box or group that fits its text bands at that size. */
  readonly layoutTextboxStory?: TextboxStoryLayouter;
}): readonly ExclusionZone[] {
  const atoms = anchoredDrawingAtomsInParagraph(options.paragraph, options.drawingLayout);
  if (atoms.length === 0) return Object.freeze([]);
  const offsets = drawingModelOffsetsInParagraph(options.paragraph);
  const displayMode = options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const zones: ExclusionZone[] = [];
  for (const atom of atoms) {
    // Same rule as the wrap zones above: no record, no hole.
    if (
      !revisionsVisible(atom.revisions, displayMode, options.revisionAuthorFilter) ||
      revisionMarkupHidesDrawing(atom.revisions, displayMode, options.revisionAuthorFilter)
    )
      continue;
    if (atom.projection.wrap !== 'topAndBottom') continue;
    // The table's rows move below this out-of-cell float instead of the cell text.
    if (
      options.cellAnchorScope?.rowsClearOutOfCellFloats &&
      anchoredOutOfCell(atom.projection, options)
    )
      continue;
    const modelStart = offsets.get(atom.atomId);
    if (modelStart === undefined) continue;
    const lineTop = options.anchorLineTopByModelStart.get(modelStart);
    if (lineTop === undefined) continue;
    // A box or group that fits its text bands at its fitted size, and aligns by it.
    const projection = textSizedProjection(atom.projection, options.layoutTextboxStory);
    const pageFramed = pageFramedBandY(projection, options);
    const paragraphY = options.paragraphStartY;
    const vertical = projection.position?.vertical ?? null;
    const authoredY = topAndBottomBandAnchorY(paragraphY + lineTop, vertical, paragraphY);
    const measure = measureInlineDrawing(projection);
    // An aligned band puts the box the float lays out by at the anchor line. For a turned float
    // that box is the turned box about the extent centre, so the extent starts above or below
    // it (`turned-float-layout.ts`). An unturned box is the extent, and nothing moves.
    const alignedShift =
      pageFramed === null && vertical?.align != null
        ? (measure.height - layoutBoxSize(projection, measure).height) / 2
        : 0;
    const anchorY = (pageFramed ?? paragraphBandTop(authoredY, projection, options)) - alignedShift;
    const geometry = drawingGeometryFromProjection({
      projection,
      anchorX: options.contentLeft,
      anchorY,
      extentWidth: measure.width,
      extentHeight: measure.height,
    });
    const input = wrapExclusionInputForProjection({
      projection,
      geometry,
      contentLeft: options.contentLeft,
      contentRight: options.contentRight,
      anchorX: options.contentLeft,
      anchorY,
    });
    if (!input) continue;
    zones.push(
      Object.freeze({
        drawingNodeId: atom.atomId,
        anchorParagraphId: options.paragraphId,
        anchorModelStart: modelStart,
        sourceOrder:
          options.sourceOrderOf?.(atom.projection.drawingNodeId) ?? Number.MAX_SAFE_INTEGER,
        paintLayer: atom.projection.anchor?.behindDocument
          ? ('behind' as const)
          : ('inFront' as const),
        relativeHeight: atom.projection.anchor?.relativeHeight ?? 0,
        allowOverlap: atom.projection.anchor?.allowOverlap ?? true,
        columnIndex: options.columnIndex ?? 0,
        ...(pageFramed !== null ? { pageFramedBand: true } : {}),
        y: anchorY,
        verticalBand: verticalBandOfExclusion(input),
        input,
      })
    );
  }
  zones.sort((left, right) => left.sourceOrder - right.sourceOrder);
  return Object.freeze(zones);
}

/**
 * Page-content y of a body band that the page or a margin positions: where the drawing is
 * placed on the page, whatever line holds its anchor. Null for a band that its anchor's flow
 * positions, and when the caller has no page frames.
 */
function pageFramedBandY(
  projection: DrawingProjection,
  options: {
    readonly frameBase?: BodyAnchorFrameBase;
    readonly contentLeft: number;
    readonly contentRight: number;
    readonly anchorCellBox?: LayoutBox | null;
    readonly cellAnchorScope?: CellAnchorScope;
  }
): number | null {
  const vertical = projection.position?.vertical;
  if (!options.frameBase || !vertical) return null;
  // Header paragraphs use cell flow, but their top-margin bands use the sheet origin.
  const headerParagraph =
    options.frameBase.storyKind === 'header' && options.cellAnchorScope?.inTableCell === false;
  const headerTopMargin = headerParagraph && vertical.relativeFrom === 'topMargin';
  // A `relativeFrom="page"` top-and-bottom band (§20.4.3.5 ST_RelFromV, §20.4.2.20
  // wrapTopAndBottom) of a header paragraph sits where the page places it, not at its anchor line. It resolves in page-content space, and the story
  // starts at the sheet top `topMarginFrameOrigin` below the page edge.
  const sheetTop = options.frameBase.topMarginFrameOrigin;
  const headerPage =
    headerParagraph &&
    projection.wrap === 'topAndBottom' &&
    vertical.relativeFrom === 'page' &&
    sheetTop !== undefined;
  if (options.anchorCellBox != null && !headerTopMargin && !headerPage) return null;
  if (!pageFramedVertically(vertical.relativeFrom) || projection.anchor?.simplePos) return null;
  const box = Object.freeze({
    x: options.contentLeft,
    y: 0,
    width: Math.max(1, options.contentRight - options.contentLeft),
    height: 0,
  });
  const resolved = resolveAnchoredDrawingPosition(projection, {
    ...options.frameBase,
    paragraphBox: box,
    anchorLineBox: box,
    anchorCharacterX: options.contentLeft,
    columnBox: box,
    cellBox: null,
    layoutInCell: false,
  });
  if (resolved.layoutFallback) return null;
  return headerPage ? resolved.y + options.frameBase.contentInsetTop + sheetTop : resolved.y;
}

function intervalToken(intervals: readonly ScanlineInterval[]): string {
  return intervals
    .map((interval) => `${interval.start.toFixed(3)}-${interval.end.toFixed(3)}`)
    .join(',');
}

function wrapInputToken(input: WrapExclusionInput): string {
  const bounds = input.contentBounds;
  const distances = input.wrapDistances;
  const effects = input.effectInsets;
  const polygon =
    input.polygon?.map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`).join(';') ?? '';
  const clip =
    input.clipPolygon?.map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`).join(';') ??
    '';
  return [
    input.mode,
    input.textSide,
    bounds.x.toFixed(3),
    bounds.y.toFixed(3),
    bounds.width.toFixed(3),
    bounds.height.toFixed(3),
    distances.top.toFixed(3),
    distances.right.toFixed(3),
    distances.bottom.toFixed(3),
    distances.left.toFixed(3),
    effects.top.toFixed(3),
    effects.right.toFixed(3),
    effects.bottom.toFixed(3),
    effects.left.toFixed(3),
    polygon,
    clip,
  ].join(':');
}

/** Side wraps whose origin follows the paragraph top (wp:positionV, CT_PosV, §20.4.2.11). */
export function paragraphSideWrap(zone: ExclusionZone): boolean {
  return (
    !zone.sourceKind &&
    zone.paragraphTop !== undefined &&
    zone.input.mode !== 'topAndBottom' &&
    !zone.cellPlaced &&
    !zone.cellSpan &&
    !zone.storyPlaced
  );
}

/**
 * Which lines a zone reaches. A page-framed band (`pageFramedBand`) and a table that
 * reaches earlier lines (`reachesEarlierLines`) also move the lines before their anchor.
 * A paragraph- or line-relative band moves only the lines after it. `wp:positionV/@relativeFrom`
 * (CT_PosV, ECMA-376 Part 1 §20.4.2.11; ST_RelFromV, §20.4.3.5) selects the frame, so an
 * edit that changes only that attribute can leave the band at the same place.
 */
function zoneReachToken(zone: ExclusionZone): string {
  const earlier = zone.reachesEarlierLines ? '+earlier-lines' : '';
  return (zone.pageFramedBand ? '+page' : '') + earlier + (zone.keepsSpaceBelow ? '+space' : '');
}

/**
 * A token for the zones a break sees. `regionBottomY`, when given, joins it: an opening line
 * that would clear its own float past the region bottom keeps to the passages beside it.
 *
 * It includes the reach of each zone (`zoneReachToken`). Two maps with the same bands but a
 * different reach wrap different lines. A seeded exclusion reflow that compared them as equal
 * kept the lines that an earlier page-framed band had moved.
 */
export function exclusionLayoutToken(
  zones: readonly ExclusionZone[],
  regionBottomY?: number
): string {
  if (zones.length === 0) return '';
  const token = zones
    .map((zone) => {
      const band = zone.verticalBand;
      const probeY = zone.y + zone.input.contentBounds.height / 2;
      const intervals = mergeAvailableIntervalsAtY(
        probeY,
        [zone],
        zone.input.contentLeft,
        zone.input.contentRight
      );
      return [
        exclusionZoneIdentity(zone),
        // The anchor decides which paragraphs a band reaches
        // (`filterExclusionZonesForParagraphOrder`). A w:p split (CT_P, ECMA-376
        // Part 1 §17.3.1.22) can move the w:drawing (CT_Drawing, §17.3.3.9) to a
        // new paragraph and keep the same band.
        zone.anchorParagraphId,
        // A paragraph-relative side wrap already reaches every line in its
        // paragraph. Only offset zero can also wrap the preceding paragraph.
        // Other frames can depend on the exact line that holds the drawing.
        paragraphSideWrap(zone) && zone.anchorModelStart > 0 ? 1 : zone.anchorModelStart,
        `${zone.sourceKind ?? ''}${zone.earlierSection ? '+earlier' : ''}${zone.footnoteTableId ? '+note' : ''}${zone.anchorOnlyTail ? '+anchor' : ''}${zoneReachToken(zone)}`,
        String(zone.sourceOrder),
        String(zone.columnIndex),
        zone.y.toFixed(3),
        band.x.toFixed(3),
        band.y.toFixed(3),
        band.width.toFixed(3),
        band.height.toFixed(3),
        zone.minPassagePt ?? '',
        wrapInputToken(zone.input),
        intervalToken(intervals),
      ].join('|');
    })
    .join('\n');
  return regionBottomY === undefined ? token : `${token}\nbottom:${regionBottomY.toFixed(3)}`;
}

export function paintLayerRecords(
  drawings: readonly AnchoredDrawingRecord[]
): readonly { readonly layer: DrawingPaintLayer; readonly drawing: AnchoredDrawingRecord }[] {
  return Object.freeze(
    sortDrawingsForPaint(drawings).map((drawing) =>
      Object.freeze({ layer: paintLayerOf(drawing), drawing })
    )
  );
}

export function collectExclusionZonesFromDrawings(
  drawings: readonly AnchoredDrawingRecord[],
  drawingLayout: import('./drawing-layout.ts').InlineDrawingLayoutContext,
  contentLeft: number,
  contentRight: number,
  sourceOrderOf?: (drawingNodeId: string) => number | undefined,
  columnLayout?: ExclusionColumnLayout
): readonly ExclusionZone[] {
  const zones: ExclusionZone[] = [];
  for (const drawing of drawings) {
    const projection = drawingLayout.projectionForAtom?.(drawing.drawingNodeId);
    if (!projection) continue;
    const sourceOrder =
      drawing.sourceOrder ?? sourceOrderOf?.(drawing.drawingNodeId) ?? Number.MAX_SAFE_INTEGER;
    const columnIndex =
      columnLayout !== undefined ? columnIndexForDrawing(drawing, columnLayout) : 0;
    const zone = exclusionZoneFromAnchoredDrawing({
      drawing,
      projection,
      sourceOrder,
      contentLeft,
      contentRight,
      columnIndex,
    });
    if (zone) zones.push(zone);
  }
  zones.sort((left, right) => left.sourceOrder - right.sourceOrder);
  return Object.freeze(zones);
}

export function collectExclusionZonesByPage(
  pages: readonly import('./semantic-records.ts').PageRecord[],
  drawingLayout: import('./drawing-layout.ts').InlineDrawingLayoutContext,
  contentWidth: number,
  sourceOrderOf?: (drawingNodeId: string) => number | undefined,
  columnLayout?: ExclusionColumnLayout
): ReadonlyMap<number, readonly ExclusionZone[]> {
  exclusionZoneCollectionObserver?.(drawingLayout);
  const layout: ExclusionColumnLayout =
    columnLayout ?? Object.freeze({ columnCount: 1, columnGapPt: 0, contentWidth });
  const out = new Map<number, readonly ExclusionZone[]>();
  for (const page of pages) {
    const drawings = page.anchoredDrawings ?? [];
    const zones = collectExclusionZonesFromDrawings(
      drawings,
      drawingLayout,
      0,
      contentWidth,
      sourceOrderOf,
      layout
    );
    if (zones.length > 0) out.set(page.index, zones);
  }
  return out;
}

type ExclusionZoneCollectionObserver = (
  drawingLayout: import('./drawing-layout.ts').InlineDrawingLayoutContext
) => void;

let exclusionZoneCollectionObserver: ExclusionZoneCollectionObserver | null = null;

/**
 * Install a scoped observer called once before each zone-map collection.
 * Test-only: inactive by default, and disposal restores the prior observer for safe nesting.
 * @internal
 */
export function observeExclusionZoneCollectionsForTest(
  observer: ExclusionZoneCollectionObserver
): () => void {
  const previous = exclusionZoneCollectionObserver;
  exclusionZoneCollectionObserver = observer;
  return () => {
    if (exclusionZoneCollectionObserver === observer) exclusionZoneCollectionObserver = previous;
  };
}

export function exclusionMapsEqual(
  left: ReadonlyMap<number, readonly ExclusionZone[]>,
  right: ReadonlyMap<number, readonly ExclusionZone[]>
): boolean {
  if (left.size !== right.size) return false;
  for (const [page, zones] of left) {
    const other = right.get(page);
    if (!other || exclusionLayoutToken(zones) !== exclusionLayoutToken(other)) return false;
  }
  return true;
}

/** Stable serialization of every page's exclusion zones — used for reflow cycle detection. */
export function exclusionMapsToken(
  zonesByPage: ReadonlyMap<number, readonly ExclusionZone[]>
): string {
  if (zonesByPage.size === 0) return '';
  return [...zonesByPage.entries()]
    .sort(([leftPage], [rightPage]) => leftPage - rightPage)
    .map(([page, zones]) => `${page}:${exclusionLayoutToken(zones)}`)
    .join('\n');
}
