import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { wrapsText } from './anchor-content-top.ts';
import {
  anchoredDrawingAtomsInParagraph,
  drawingModelOffsetsInParagraph,
} from './drawing-atom-walk.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import {
  pageFramedVertically,
  synthesizeParagraphTopAndBottomZones,
  WRAP_EDGE_TOUCH_PT,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import { drawingBandSkip } from './drawing-band-space-after.ts';
import { skipBelowOwnTable } from './own-table-space-before.ts';
import { heightForWrap, lineHoldsContent, type PendingLine } from './pending-line.ts';
import { lineBandSkip } from './table-band-space-after.ts';
import { holdsClearingBreak } from './text-wrapping-break-clear.ts';

// By context first, like `anyAnchorMemo`: whether an atom is anchored, and how it wraps, can
// depend on `projectionForAtom`.
const topAndBottomAnchorMemo = new WeakMap<
  InlineDrawingLayoutContext,
  WeakMap<OoxmlElement, boolean>
>();

/**
 * True when the paragraph anchors a `wrapTopAndBottom` drawing, or anchors a drawing and holds
 * a line break that clears floats. Its own band then depends on the paragraph's spacing before,
 * so the break cache must key that spacing.
 */
export function anchorsSpacingDependentBand(
  paragraph: OoxmlElement,
  context: InlineDrawingLayoutContext | undefined
): boolean {
  if (!context) return false;
  let byParagraph = topAndBottomAnchorMemo.get(context);
  if (!byParagraph) {
    byParagraph = new WeakMap();
    topAndBottomAnchorMemo.set(context, byParagraph);
  }
  let value = byParagraph.get(paragraph);
  if (value === undefined) {
    const atoms = anchoredDrawingAtomsInParagraph(paragraph, context);
    value =
      atoms.some((atom) => atom.projection.wrap === 'topAndBottom') ||
      (atoms.length > 0 && holdsClearingBreak(paragraph));
    byParagraph.set(paragraph, value);
  }
  return value;
}

/** What the break cache keys for a paragraph's own spacing-dependent band. */
export interface OwnBandKeyInputs {
  /** The paragraph synthesizes its own band during the break (see above). */
  readonly anchorsTopAndBottom: boolean;
  /**
   * The band sits at a fixed page position (a page- or margin-framed vertical frame), so the
   * lines around it depend on where the paragraph starts on the page.
   */
  readonly ownBandPageFramed: boolean;
  /**
   * The band sits at a fixed horizontal page position (a page- or margin-framed horizontal
   * frame, or `simplePos`), so its place in the content box moves with the page's margins,
   * which mirrored margins swap between odd and even pages.
   */
  readonly ownBandPageFramedHorizontally: boolean;
}

const NO_OWN_BAND: OwnBandKeyInputs = Object.freeze({
  anchorsTopAndBottom: false,
  ownBandPageFramed: false,
  ownBandPageFramedHorizontally: false,
});
/** Horizontal frames that move with the paragraph's column, not with the page. */
const COLUMN_FRAMES: ReadonlySet<string> = new Set(['column', 'character']);
// By context first, like `anyAnchorMemo`: whether an atom is anchored, and how it is framed,
// can depend on `projectionForAtom`.
const ownBandMemo = new WeakMap<
  InlineDrawingLayoutContext,
  WeakMap<OoxmlElement, OwnBandKeyInputs>
>();

/** The own-band inputs of a paragraph's break key; one frozen answer per paragraph node. */
export function ownBandKeyInputs(
  paragraph: OoxmlElement,
  context: InlineDrawingLayoutContext | undefined
): OwnBandKeyInputs {
  if (!context || !anchorsSpacingDependentBand(paragraph, context)) return NO_OWN_BAND;
  let byParagraph = ownBandMemo.get(context);
  if (!byParagraph) {
    byParagraph = new WeakMap();
    ownBandMemo.set(context, byParagraph);
  }
  let value = byParagraph.get(paragraph);
  if (value === undefined) {
    const atoms = anchoredDrawingAtomsInParagraph(paragraph, context);
    // `simplePos` places the drawing in page coordinates, so it is page-framed on both axes.
    const ownBandPageFramed = atoms.some((atom) => {
      if (atom.projection.anchor?.simplePos) return true;
      const vertical = atom.projection.position?.vertical;
      return !!vertical && pageFramedVertically(vertical.relativeFrom);
    });
    const ownBandPageFramedHorizontally = atoms.some((atom) => {
      if (atom.projection.anchor?.simplePos) return true;
      const horizontal = atom.projection.position?.horizontal;
      return !!horizontal && !COLUMN_FRAMES.has(horizontal.relativeFrom);
    });
    value = Object.freeze({
      anchorsTopAndBottom: true,
      ownBandPageFramed,
      ownBandPageFramedHorizontally,
    });
    byParagraph.set(paragraph, value);
  }
  return value;
}

// By context first: whether an atom is anchored can depend on `projectionForAtom`.
const anyAnchorMemo = new WeakMap<InlineDrawingLayoutContext, WeakMap<OoxmlElement, boolean>>();

/** True when the paragraph anchors any drawing, whose own band then moves with the paragraph. */
export function anchorsAnyDrawing(
  paragraph: OoxmlElement,
  context: InlineDrawingLayoutContext | undefined
): boolean {
  if (!context) return false;
  let byParagraph = anyAnchorMemo.get(context);
  if (!byParagraph) {
    byParagraph = new WeakMap();
    anyAnchorMemo.set(context, byParagraph);
  }
  let value = byParagraph.get(paragraph);
  if (value === undefined) {
    value = anchoredDrawingAtomsInParagraph(paragraph, context).length > 0;
    byParagraph.set(paragraph, value);
  }
  return value;
}

/**
 * Placeholder lines preceding a floating atom do not inherit its placement skip. A line with
 * text keeps the clearance of earlier objects ({@link textSkipBelowEarlierObjects}).
 */
function anchorLineSkipsExclusion(
  paragraph: OoxmlElement,
  context: InlineDrawingLayoutContext | undefined,
  line: PendingLine
): boolean {
  // A break's clearance belongs to the break, a band that reaches back past its anchor line
  // clears the line it crosses, and an anchor-only paragraph's mark keeps the clearance its
  // break gave it below the rectangles that leave it no passage.
  if (
    !context ||
    line.breakClearance ||
    line.ownBandClearance ||
    line.anchorClearanceBefore !== undefined
  )
    return false;
  const offsets = drawingModelOffsetsInParagraph(paragraph);
  const atoms = anchoredDrawingAtomsInParagraph(paragraph, context);
  const starts = atoms
    .map((atom) => offsets.get(atom.atomId))
    .filter((offset): offset is number => offset !== undefined);
  if (starts.length === 0) return false;
  const first = starts.reduce((minimum, start) => Math.min(minimum, start), Infinity);
  if (line.end <= first) return true;
  return (
    starts.some((start) => start >= line.start && start < line.end) &&
    line.end <= first + 1 &&
    !atoms.some((atom) => {
      const start = offsets.get(atom.atomId);
      return (
        atom.projection.wrap === 'topAndBottom' &&
        start !== undefined &&
        start >= line.start &&
        start < line.end
      );
    })
  );
}

/**
 * The skip that the line breaker gave an anchor-only line (`w:p`, CT_P, ECMA-376 Part 1
 * §17.3.1.22) below the objects of earlier paragraphs. A `wp:wrapSquare` drawing
 * (CT_WrapSquare, §20.4.2.17), a `wp:wrapTopAndBottom` drawing (CT_WrapTopBottom, §20.4.2.20)
 * or a `w:tblpPr` table (CT_TblPPr, §17.4.57) can leave the paragraph mark no passage. The
 * paragraph's own `wp:wrapNone` drawing (CT_WrapNone, §20.4.2.15) does not wrap text, so it
 * cannot cause the skip and keeps its place. The skip already holds the clearance: do not add
 * it to another one. The line stays where it was when any other object crosses the way down,
 * such as a frame, a header or footer object, or the paragraph's own wrapping drawing.
 */
function skipBelowEarlierObjects(
  line: PendingLine,
  top: number,
  spaceBefore: number,
  zones: readonly ExclusionZone[],
  isEarlier: (paragraphId: string) => boolean
): number {
  const skip = line.exclusionSkipBefore ?? 0;
  if (!(skip > 0.001)) return 0;
  const bottom = top + skip + spaceBefore + heightForWrap(line);
  const crossed = zones.filter(
    ({ verticalBand: band }) =>
      band.y < bottom - WRAP_EDGE_TOUCH_PT && band.y + band.height > top + WRAP_EDGE_TOUCH_PT
  );
  const earlier = (zone: ExclusionZone): boolean =>
    (zone.sourceKind === undefined || zone.sourceKind === 'table') &&
    (zone.earlierSection === true || isEarlier(zone.anchorParagraphId));
  return crossed.length > 0 && crossed.every(earlier) ? skip : 0;
}

/**
 * The skip that the line breaker gave a line with text, a `w:tab` (CT_Empty, ECMA-376 Part 1
 * §17.3.3.32) or an inline picture before the paragraph's first `wp:anchor` (CT_Anchor,
 * §20.4.2.3). The line wraps an earlier paragraph's `wp:wrapSquare` drawing (CT_WrapSquare,
 * §20.4.2.17) as it does without that anchor, so it keeps the skip, which already holds the
 * paragraph's `w:spacing` (CT_Spacing, §17.3.1.33) once. An earlier object has to cross the line
 * where it stands without the skip. The paragraph's own drawing can cross the way down, but a
 * skip that only clears that drawing is not kept.
 */
function textSkipBelowEarlierObjects(
  line: PendingLine,
  top: number,
  spaceBefore: number,
  zones: readonly ExclusionZone[],
  paragraphId: string,
  isEarlier: (paragraphId: string) => boolean
): number {
  const skip = line.exclusionSkipBefore ?? 0;
  if (!(skip > 0.001)) return 0;
  const extent = spaceBefore + heightForWrap(line);
  let blocked = false;
  for (const zone of zones) {
    const bandTop = zone.verticalBand.y;
    const bandBottom = bandTop + zone.verticalBand.height;
    if (
      bandTop >= top + skip + extent - WRAP_EDGE_TOUCH_PT ||
      bandBottom <= top + WRAP_EDGE_TOUCH_PT
    )
      continue;
    const crossesStart = bandTop < top + extent - WRAP_EDGE_TOUCH_PT;
    if (zone.sourceKind === undefined && zone.anchorParagraphId === paragraphId) {
      if (crossesStart && Math.abs(bandBottom - top - skip) <= WRAP_EDGE_TOUCH_PT) return 0;
      continue;
    }
    if (zone.sourceKind !== undefined && zone.sourceKind !== 'table') return 0;
    if (zone.earlierSection !== true && !isEarlier(zone.anchorParagraphId)) return 0;
    blocked ||= crossesStart;
  }
  return blocked ? skip : 0;
}

/** Combine page exclusions with anchors encountered earlier in this paragraph fragment. */
export function drawingZonesAtLinePlacement(
  options: Omit<
    Parameters<typeof synthesizeParagraphTopAndBottomZones>[0],
    'anchorLineTopByModelStart'
  > & {
    readonly pageZones: readonly ExclusionZone[];
    readonly brokenLines: readonly PendingLine[];
    readonly lineIndex: number;
    readonly fragmentFirstLine: number;
    readonly appliedSkipByLineIndex: ReadonlyMap<number, number>;
  }
): readonly ExclusionZone[] {
  const { pageZones, brokenLines, lineIndex, fragmentFirstLine, appliedSkipByLineIndex } = options;
  if (lineIndex <= fragmentFirstLine) return pageZones;
  const offsets = drawingModelOffsetsInParagraph(options.paragraph);
  if (offsets.size === 0) return pageZones;
  const anchorLineTopByModelStart = new Map<number, number>();
  let extent = 0;
  for (let index = fragmentFirstLine; index < lineIndex; index++) {
    const line = brokenLines[index]!;
    for (const modelStart of offsets.values()) {
      if (modelStart >= line.start && modelStart < line.end)
        anchorLineTopByModelStart.set(modelStart, extent);
    }
    extent += (appliedSkipByLineIndex.get(index) ?? line.exclusionSkipBefore ?? 0) + line.height;
  }
  if (anchorLineTopByModelStart.size === 0) return pageZones;
  return Object.freeze([
    ...pageZones,
    ...synthesizeParagraphTopAndBottomZones({ ...options, anchorLineTopByModelStart }),
  ]);
}

type PlacementOptions = Parameters<typeof drawingZonesAtLinePlacement>[0];

/** Whether the paragraph anchors a drawing that wraps text, whose band moves with it. */
function anchorsWrappingDrawing(
  paragraph: OoxmlElement,
  context: InlineDrawingLayoutContext | undefined
): boolean {
  return (
    context !== undefined &&
    anchoredDrawingAtomsInParagraph(paragraph, context).some((atom) =>
      wrapsText(atom.projection.wrap)
    )
  );
}

/** A paragraph entry as line placement reads it. */
interface PlacedParagraphEntry {
  readonly paragraph: OoxmlElement;
  readonly indent: { readonly left: number; readonly right: number };
  readonly available: number;
}

/**
 * {@link drawingZonesAtLinePlacement} bound to a body story: its page zones, the band its
 * anchors resolve across, the paragraph top after earlier bands displaced it, and the frame of
 * the sheet being filled, all read when a line is placed.
 */
export function createLinePlacement<Entry extends PlacedParagraphEntry>(story: {
  readonly cursorY: () => number;
  readonly paragraphOrder: Pick<ReadonlyMap<string, number>, 'get'>;
  readonly drawingLayout: InlineDrawingLayoutContext | undefined;
  readonly compatibilityMode: number | undefined;
  readonly displayMode: PlacementOptions['displayMode'];
  readonly revisionAuthorFilter?: PlacementOptions['revisionAuthorFilter'];
  readonly pageZones: (entry: Entry, entryIndex: number) => readonly ExclusionZone[];
  readonly band: (entry: Entry) => { readonly left: number; readonly right: number };
  readonly paragraphTop: (paragraphId: string, startY: number) => number;
  readonly columnIndex: () => number;
  readonly frameBase: () => NonNullable<PlacementOptions['frameBase']>;
  readonly layoutTextboxStory?: PlacementOptions['layoutTextboxStory'];
}) {
  const placementZonesForLine = (
    entry: Entry,
    entryIndex: number,
    brokenLines: readonly PendingLine[],
    lineIndex: number,
    fragmentFirstLine: number,
    fragmentParagraphStartY: number,
    appliedSkipByLineIndex: ReadonlyMap<number, number>
  ): readonly ExclusionZone[] => {
    const pageZones = story.pageZones(entry, entryIndex);
    if (!story.drawingLayout || lineIndex <= fragmentFirstLine) return pageZones;
    if (drawingModelOffsetsInParagraph(entry.paragraph).size === 0) return pageZones;
    const band = story.band(entry);
    return drawingZonesAtLinePlacement({
      paragraph: entry.paragraph,
      paragraphId: entry.paragraph.id,
      drawingLayout: story.drawingLayout,
      contentLeft: band.left,
      contentRight: band.right,
      paragraphStartY: story.paragraphTop(entry.paragraph.id, fragmentParagraphStartY),
      columnIndex: story.columnIndex(),
      displayMode: story.displayMode,
      ...(story.revisionAuthorFilter ? { revisionAuthorFilter: story.revisionAuthorFilter } : {}),
      frameBase: story.frameBase(),
      ...(story.layoutTextboxStory ? { layoutTextboxStory: story.layoutTextboxStory } : {}),
      pageZones,
      brokenLines,
      lineIndex,
      fragmentFirstLine,
      appliedSkipByLineIndex,
    });
  };

  const isEarlierThan =
    (entry: Entry) =>
    (id: string): boolean =>
      (story.paragraphOrder.get(id) ?? Infinity) <
      (story.paragraphOrder.get(entry.paragraph.id) ?? -1);

  /** `skip`, or the skip that also takes the line's space after below an earlier drawing. */
  const skipWithSpaceAfter = (
    entry: Entry,
    line: PendingLine,
    zones: readonly ExclusionZone[],
    skip: number,
    above: number,
    after: number
  ): number => {
    // A clearing break (`w:br`, CT_Br, §17.3.3.1) places its line itself.
    if (after <= 0 || zones.length === 0 || line.breakClearance) return skip;
    const band = story.band(entry);
    const left = band.left + entry.indent.left + (line.firstLineOffset ?? 0);
    const right = band.right - entry.indent.right;
    const placed = { top: story.cursorY(), skip, height: heightForWrap(line), after, above };
    return drawingBandSkip({ ...placed, left, right }, zones, isEarlierThan(entry));
  };

  /** `skip`, or the skip that also restores the space before below the paragraph's own table. */
  const skipWithDroppedSpace = (
    entry: Entry,
    lines: readonly PendingLine[],
    zones: readonly ExclusionZone[],
    skip: number,
    above: number,
    ownBefore: number
  ): number => {
    const line = lines[0]!;
    if (!(ownBefore > above + 0.001 && skip > 0.001) || line.breakClearance) return skip;
    const band = story.band(entry);
    return skipBelowOwnTable(
      {
        paragraphId: entry.paragraph.id,
        top: story.cursorY(),
        skip,
        above,
        spaceBefore: ownBefore,
        left: band.left + entry.indent.left + Math.min(0, line.firstLineOffset ?? 0),
        right: band.right - entry.indent.right,
        lines,
        regionBottom: () => story.frameBase().contentHeight,
      },
      zones,
      story.compatibilityMode
    );
  };

  const placementSkipBefore = (
    entry: Entry,
    entryIndex: number,
    brokenLines: readonly PendingLine[],
    lineIndex: number,
    fragmentFirstLine: number,
    fragmentParagraphStartY: number,
    pendingLine: PendingLine,
    appliedSkipByLineIndex: ReadonlyMap<number, number>,
    spaceBefore: number,
    bandAfter: number,
    ownBefore: number
  ): number => {
    if (anchorLineSkipsExclusion(entry.paragraph, story.drawingLayout, pendingLine)) {
      const isEarlier = isEarlierThan(entry);
      if (lineHoldsContent(pendingLine, true)) {
        if (!((pendingLine.exclusionSkipBefore ?? 0) > 0.001)) return 0;
        const space = lineIndex === fragmentFirstLine ? spaceBefore : 0;
        return textSkipBelowEarlierObjects(
          pendingLine,
          story.cursorY() - space,
          space,
          story.pageZones(entry, entryIndex),
          entry.paragraph.id,
          isEarlier
        );
      }
      if (brokenLines.length !== 1 || lineHoldsContent(pendingLine, false)) return 0;
      // ECMA-376 Part 1, wp:wrapNone (CT_WrapNone, §20.4.2.15) leaves the picture
      // at its anchor. A w:tblpPr table (CT_TblPPr, §17.4.57, ST_VAnchor,
      // §17.18.100) can share that anchor or cover it from a later paragraph
      // when fixed to the page or margin.
      // Move the mark with its w:spacing (CT_Spacing, §17.3.1.33) once.
      const order = story.paragraphOrder.get(entry.paragraph.id);
      if (order === undefined) return 0;
      const pageZones = story.pageZones(entry, entryIndex);
      const tables = pageZones.filter(
        (zone) =>
          zone.sourceKind === 'table' &&
          (zone.pageFramedBand
            ? zone.input.mode === 'topAndBottom' &&
              (story.paragraphOrder.get(zone.anchorParagraphId) ?? -1) > order
            : zone.anchorParagraphId === entry.paragraph.id && !zone.continuedTablePart)
      );
      // The line breaker also checks narrow passages beside a square table.
      const square = tables.some((zone) => zone.input.mode === 'square');
      const skip = Math.max(
        square ? (pendingLine.exclusionSkipBefore ?? 0) : 0,
        skipBelowEarlierObjects(
          pendingLine,
          story.cursorY() - spaceBefore,
          spaceBefore,
          pageZones,
          isEarlier
        ),
        lineBandSkip(
          story.cursorY() - spaceBefore,
          heightForWrap(pendingLine) + spaceBefore,
          tables,
          0,
          bandAfter
        )
      );
      // Only pictures that do not wrap text are known to stay when the mark moves.
      return bandAfter > 0 && !anchorsWrappingDrawing(entry.paragraph, story.drawingLayout)
        ? skipWithSpaceAfter(entry, pendingLine, pageZones, skip, spaceBefore, bandAfter)
        : skip;
    }
    // Own bands frame from above the spacing before, as `paragraph-flow` synthesizes them.
    const zones = placementZonesForLine(
      entry,
      entryIndex,
      brokenLines,
      lineIndex,
      fragmentFirstLine,
      fragmentParagraphStartY - spaceBefore,
      appliedSkipByLineIndex
    );
    const above = lineIndex === fragmentFirstLine ? spaceBefore : 0;
    const live =
      zones.length > 0
        ? lineBandSkip(story.cursorY(), heightForWrap(pendingLine), zones, above, bandAfter, {
            id: entry.paragraph.id,
            spaceAbove: lineIndex === fragmentFirstLine ? ownBefore : 0,
          })
        : 0;
    const breakSkip = pendingLine.exclusionSkipBefore ?? 0;
    const cleared = Math.max(live, breakSkip);
    const skip =
      lineIndex === 0 && fragmentFirstLine === 0
        ? skipWithDroppedSpace(entry, brokenLines, zones, cleared, above, ownBefore)
        : cleared;
    return bandAfter > 0 && !anchorsAnyDrawing(entry.paragraph, story.drawingLayout)
      ? skipWithSpaceAfter(entry, pendingLine, zones, skip, above, bandAfter)
      : skip;
  };

  return { placementZonesForLine, placementSkipBefore };
}
