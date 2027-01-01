import {
  firstAvailableIntervalAtOrAfter,
  mergeAvailableIntervalsAtY,
  nextPassageAfterX,
  SQUARE_WRAP_MIN_PASSAGE_PT,
  TABLE_WRAP_MIN_PASSAGE_PT,
  topAndBottomSkipBeforeLine,
  WRAP_EDGE_TOUCH_PT,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import { shiftInlineDrawingRecord } from './drawing-layout.ts';
import type { ScanlineInterval } from './drawing-wrap.ts';
import type { PassageAtPen } from './paragraph-tab-flow.ts';
import {
  narrowRectangularWrapSkip,
  skipToPassages,
  type LinePassage,
} from './narrow-wrap-clearance.ts';
import { coversLine } from './leading-tab-word.ts';
import { breakClearanceSkip } from './text-wrapping-break-clear.ts';
import { heightForWrap, type PendingLine } from './pending-line.ts';
import { applyLineSpacing, type ParagraphLineSpacing } from './paragraph-style.ts';
import { displayText, type ResolvedRunStyle } from './run-style.ts';
import type { TextMeasurer } from './semantic-records.ts';

/**
 * The narrowest passage beside a header or footer paragraph's own floating object that holds
 * a line (text, the paragraph mark, or a tab that opens the line): a quarter inch, between the
 * edges of the passage. A narrower passage holds nothing, so the line moves below the object. The line
 * also keeps its first-line indent from the left edge of its passage, so a passage that ends
 * before the indent holds nothing either. ECMA-376 Part 1 §20.4.2.17 wrapSquare gives no
 * minimum; this engine uses a quarter inch, for each font size and on both sides.
 */
export const STORY_OBJECT_MIN_PASSAGE_PT = 18;

/**
 * An inherited wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) applies to every
 * line. Callers retain that list for the paragraph when it has no anchors of its own.
 * Otherwise omit zones the paragraph synthesizes during line breaking.
 */
export function inheritedPageZones(
  zones: readonly ExclusionZone[] | undefined,
  paragraphId: string,
  line: Pick<PendingLine, 'start' | 'end'>,
  starts: ReadonlyMap<number, number>,
  inCell: boolean
): readonly ExclusionZone[] {
  return (
    zones?.filter((zone) => {
      if (zone.anchorParagraphId !== paragraphId) return true;
      if (inCell || (!zone.sourceKind && zone.input.mode === 'topAndBottom')) return false;
      return exclusionZoneAppliesToLine(zone, paragraphId, line, starts);
    }) ?? []
  );
}

/**
 * Where the wrapping objects of a paragraph start in its text, and whether its lines can still
 * compress punctuation to fit (`w:characterSpacingControl`, CT_CharacterSpacing, ECMA-376
 * Part 1 §17.15.1.18). A floating table (`w:tblpPr`, CT_TblPPr, §17.4.57) is placed from the
 * paragraph that follows it, not from a line, so each line tests its own clearance. Any other
 * object of the paragraph turns the fit off. So does a table in a cell, because the lines of a
 * cell do not see it ({@link inheritedPageZones}).
 */
export function ownWrapAnchors(
  pageZones: readonly ExclusionZone[] | undefined,
  paragraphId: string,
  drawings: { readonly topAndBottom: ReadonlySet<number>; readonly wrap: ReadonlySet<number> },
  inCell: boolean
): { readonly starts: readonly number[]; readonly fitsPunctuation: boolean } {
  const starts: number[] = [];
  let tablesOnly = true;
  for (const zone of pageZones ?? []) {
    if (zone.anchorParagraphId !== paragraphId) continue;
    starts.push(zone.anchorModelStart);
    tablesOnly &&= zone.sourceKind === 'table' && !inCell;
  }
  tablesOnly &&= drawings.topAndBottom.size === 0 && drawings.wrap.size === 0;
  starts.push(...drawings.topAndBottom, ...drawings.wrap);
  return { starts, fitsPunctuation: tablesOnly };
}

/** Whether an exclusion band has reached this line's logical text range. */
export function exclusionZoneAppliesToLine(
  zone: ExclusionZone,
  paragraphId: string,
  line: Pick<PendingLine, 'start' | 'end'>,
  anchorLineStarts: ReadonlyMap<number, number>
): boolean {
  if (zone.anchorParagraphId !== paragraphId) return true;
  // Page- and margin-positioned bands also wrap lines before their anchor character. So does a
  // side-wrapping band at its offset below the paragraph top (`positionV relativeFrom=
  // "paragraph"`, §20.4.2.11, ST_RelFromV §20.4.3.5): the earlier lines do not move that top.
  if (zone.pageFramedBand) return true;
  if (zone.paragraphTop !== undefined && zone.input.mode !== 'topAndBottom') return true;
  const anchorLineStart = anchorLineStarts.get(zone.anchorModelStart);
  if (anchorLineStart !== undefined && line.start >= anchorLineStart) return true;
  return line.end >= zone.anchorModelStart;
}

/**
 * Whether a band of the line's own paragraph opens the passages beside it to a line that ends
 * at `lineEnd`: from the anchor on, or on every line for a band at its offset below the
 * paragraph top, which the earlier lines do not move (see {@link exclusionZoneAppliesToLine}).
 */
export function zoneOpensBefore(zone: ExclusionZone, lineEnd: number): boolean {
  return zone.paragraphTop !== undefined || lineEnd > zone.anchorModelStart;
}

/** A taller run must not pull already placed text into a newly intersected rectangle. */
export function relocateLineForExclusionGrowth(
  line: PendingLine,
  y: number,
  height: number,
  zones: readonly ExclusionZone[],
  left: number,
  right: number,
  spacing: ParagraphLineSpacing,
  candidateWidth: number
): number | null {
  const oldHeight = applyLineSpacing(spacing, line.height, line.baseline).height;
  if (height <= oldHeight + 0.001 || (line.spans.length === 0 && line.drawings.length === 0))
    return 0;
  const before = mergeAvailableIntervalsAtY(y, zones, left, right, oldHeight);
  const after = mergeAvailableIntervalsAtY(y, zones, left, right, height);
  const fits = (box: { x: number; width: number }, intervals: typeof before) =>
    intervals.some(
      (interval) => box.x >= interval.start - 0.001 && box.x + box.width <= interval.end + 0.001
    );
  const blocksText = line.spans.some(
    (span) => span.text.trim() && fits(span.box, before) && !fits(span.box, after)
  );
  const blocksDrawing = line.drawings.some(
    (drawing) => fits(drawing, before) && !fits(drawing, after)
  );
  if (!blocksText && !blocksDrawing) return 0;
  // Tabs own absolute stops and cannot be translated with ordinary text.
  if (line.spans.some((span) => span.text.includes('\t'))) return null;
  let first = Infinity,
    last = -Infinity;
  for (const span of line.spans) {
    first = Math.min(first, span.box.x);
    last = Math.max(last, span.box.x + span.box.width);
  }
  for (const drawing of line.drawings) {
    first = Math.min(first, drawing.x);
    last = Math.max(last, drawing.x + drawing.width);
  }
  const passage = after.find(
    (interval) =>
      Math.max(first, interval.start) + last - first + candidateWidth <= interval.end + 0.001
  );
  if (!passage) return null;
  const shift = Math.max(0, passage.start - first);
  for (let index = 0; index < line.spans.length; index++) {
    const span = line.spans[index]!;
    line.spans[index] = { ...span, box: { ...span.box, x: span.box.x + shift } };
  }
  for (let index = 0; index < line.drawings.length; index++)
    line.drawings[index] = shiftInlineDrawingRecord(line.drawings[index]!, shift, 0);
  line.width += shift;
  return shift;
}

/** How many times the space before may move a paragraph mark into another band. */
const MAX_SPACED_CLEARANCE_STEPS = 32;

/** A drawing on the page whose wrap band is a rectangle, not a table, frame or header object. */
function isRectangularDrawing(zone: ExclusionZone): boolean {
  return (
    !zone.sourceKind &&
    !zone.earlierSection &&
    (zone.input.mode === 'square' || zone.input.mode === 'topAndBottom')
  );
}

/**
 * The final clearance of a paragraph mark: the bottom of the last band that blocks it, plus
 * `spaceAbove` (`w:spacing`, CT_Spacing, ECMA-376 Part 1, §17.3.1.33). `bottom` is the bottom of
 * the bands that block the mark without its space. When the space moves the mark into another
 * band, the mark clears that band and takes the space below it instead. `clear` returns how far
 * a mark at the given clearance must still move.
 */
function clearanceWithSpace(
  bottom: number,
  spaceAbove: number,
  clear: (clearance: number) => number
): number {
  let spaced = bottom + spaceAbove;
  if (!(spaceAbove > 0.001)) return spaced;
  for (let step = 0; step < MAX_SPACED_CLEARANCE_STEPS; step += 1) {
    const further = clear(spaced);
    if (!(further > 0.001)) return spaced;
    // `further` ends at a band's bottom, so the space above it is not added twice.
    spaced += further + spaceAbove;
  }
  return spaced + clear(spaced);
}

/** Keep clearance on the pending line so placement and pagination consume it once. */
export function createLineExclusionClearance(context: {
  line: () => PendingLine;
  top: () => number;
  /** Paragraph spacing above the line; see {@link topAndBottomSkipBeforeLine}. */
  spaceAbove?: () => number;
  zones: () => readonly ExclusionZone[];
  left: () => number;
  right: number;
  /**
   * Intrinsically sized cell stories reserve their own floating content separately. A header or
   * footer paragraph still moves below its own object that is carved where it is (`storyPlaced`).
   */
  clearOwnEmptyAnchor?: boolean;
  /** The first-line indent of the line being built, which `left` includes when it is positive. */
  lead?: () => number;
  emptyStyle: ResolvedRunStyle;
  measurer: TextMeasurer;
  lineSpacing: ParagraphLineSpacing;
  /** Whether the line holds content; see {@link lineHoldsContent}. */
  holdsContent: () => boolean;
  /** The paragraph is a list item (`w:numPr`), so its first line holds a marker. */
  listItem?: boolean;
  /** The paragraph being broken, whose own floats move with it to a later region. */
  paragraphId?: string;
  /** Page-content Y of the flow region's bottom, when the caller paginates. */
  regionBottom?: number;
}) {
  /**
   * The width that the line holds in the passage where its pen stands. A pen that moved past a
   * float to the passage beside it does not count that move: the passage only has to hold the
   * text placed in it and the next object (§20.4.2.17 wrapSquare, CT_WrapSquare).
   */
  const passageUsedWidth = (
    line: PendingLine,
    top: number,
    height: number,
    zones: readonly ExclusionZone[]
  ): number => {
    const pen = context.left() + line.width;
    const passage = mergeAvailableIntervalsAtY(
      top,
      zones,
      context.left(),
      context.right,
      height
    ).find((interval) => pen >= interval.start - 0.001 && pen <= interval.end + 0.001);
    return passage ? Math.max(0, pen - passage.start) : line.width;
  };
  /**
   * The height a wrap band tests a line at. A modern mode tests the line's content only, not the
   * extra that an `auto` multiple adds (`wrapsContentOnly`, §17.3.1.33 spacing, CT_Spacing).
   */
  const wrapTestHeight = (spaced: number, content: number): number =>
    context.lineSpacing.wrapsContentOnly && context.lineSpacing.gridPitch === undefined
      ? Math.min(spaced, content)
      : spaced;
  let appliedLine: PendingLine | undefined;
  /** The line whose only skip is the estimate taken before it had content. */
  let estimatedLine: PendingLine | undefined;
  /**
   * Move the line below the top-and-bottom bands it crosses. Normally only an empty line moves;
   * `withContent` also moves one that holds content, for a band its own anchor just raised.
   */
  const applyTopAndBottomSkipIfNeeded = (withContent = false): void => {
    const line = context.line();
    if (!withContent && (appliedLine === line || context.holdsContent())) return;
    const zones = context.zones();
    if (zones.length === 0) return;
    const metrics = context.measurer.lineMetrics(context.emptyStyle);
    const skip = topAndBottomSkipBeforeLine(
      context.top(),
      line.height > 0 ? line.height : metrics.height,
      zones,
      context.spaceAbove?.() ?? 0,
      undefined,
      context.paragraphId
    );
    if (skip > (withContent ? (line.exclusionSkipBefore ?? 0) : 0) + 0.001) {
      appliedLine = line;
      estimatedLine = line;
      line.exclusionSkipBefore = skip;
    }
  };
  /**
   * Push a text line below the floats that block it. The paragraph's first line takes its
   * spacing above again below the float, once, as it does below a full-width band.
   */
  const pushTextLineDown = (line: PendingLine, skip: number): void => {
    const prior = line.exclusionSkipBefore ?? 0;
    const spaceAbove = prior > 0.001 ? 0 : Math.max(0, context.spaceAbove?.() ?? 0);
    line.exclusionSkipBefore = prior + skip + spaceAbove;
    line.width = 0;
    appliedLine = line;
    estimatedLine = undefined;
  };
  /**
   * The passage test beside a header or footer paragraph's own object that is carved where it
   * is (`storyPlaced`, see `STORY_OBJECT_MIN_PASSAGE_PT`). Undefined without such an object.
   * The test then applies to every passage beside the line, also one beside another object.
   */
  const storyPassage = (zones: readonly ExclusionZone[]): LinePassage | undefined =>
    zones.some((zone) => zone.storyPlaced)
      ? { minWidth: STORY_OBJECT_MIN_PASSAGE_PT, lead: Math.max(0, context.lead?.() ?? 0) }
      : undefined;
  const applyNarrowWrapSkipIfNeeded = (text: string, style: ResolvedRunStyle): void => {
    const line = context.line();
    if (context.holdsContent()) return;
    applyTopAndBottomSkipIfNeeded();
    const zones = context.zones();
    if (zones.length === 0) return;
    const metrics = context.measurer.lineMetrics(style);
    const firstCodePoint = text.codePointAt(0);
    const glyph = firstCodePoint === undefined ? '' : String.fromCodePoint(firstCodePoint);
    const story = storyPassage(zones);
    const skip = narrowRectangularWrapSkip(
      context.top() + (line.exclusionSkipBefore ?? 0),
      wrapTestHeight(
        Math.max(
          metrics.height,
          applyLineSpacing(context.lineSpacing, metrics.height, metrics.baseline).height
        ),
        metrics.height
      ),
      zones,
      context.left() - (story?.lead ?? 0),
      context.right,
      context.measurer.measure(displayText(glyph, style), style),
      story
    );
    if (skip > 0.001) pushTextLineDown(line, skip);
  };
  const applyInlineObjectSkipIfNeeded = (width: number, height: number): void => {
    const line = context.line();
    const hasContent = context.holdsContent();
    applyTopAndBottomSkipIfNeeded();
    const zones = context.zones();
    if (zones.length === 0) return;
    const top = context.top() + (line.exclusionSkipBefore ?? 0);
    const extent = Math.max(line.height, height + Math.max(0, line.height - line.baseline));
    const skip = narrowRectangularWrapSkip(
      top,
      extent,
      zones,
      context.left(),
      context.right,
      // An oversized inline object still has to clear a blocked column. This
      // clips only its clearance footprint, never its authored paint geometry.
      Math.min(
        passageUsedWidth(line, top, extent, zones) + width,
        Math.max(0, context.right - context.left())
      )
    );
    if (skip > 0.001) {
      line.exclusionSkipBefore = (line.exclusionSkipBefore ?? 0) + skip;
      if (!hasContent) line.width = 0;
      appliedLine = line;
      estimatedLine = undefined;
    }
  };
  /**
   * Whether a skip would take a line below the region while it clears a float of its own
   * paragraph. Below the region that float moves on with the paragraph, and blocks the line again
   * there. The line then stays beside the float instead of overlapping it.
   */
  const leavesRegionWithOwnFloat = (
    line: PendingLine,
    skip: number,
    height: number,
    zones: readonly ExclusionZone[]
  ): boolean =>
    context.regionBottom !== undefined &&
    context.top() + (line.exclusionSkipBefore ?? 0) + skip + height >
      context.regionBottom + 0.001 &&
    zones.some(
      (zone) => zone.anchorParagraphId === context.paragraphId && zone.input.mode !== 'topAndBottom'
    );
  /**
   * Whether the paragraph takes the passage rules measured beside body tables: a body paragraph,
   * which states its region bottom, outside a table cell and without a list marker.
   */
  const besideBodyTables =
    context.regionBottom !== undefined &&
    context.clearOwnEmptyAnchor !== false &&
    !context.listItem;
  /**
   * Move an empty line that opens with a tab (`w:tab`, CT_Empty, ECMA-376 Part 1, 17.3.3.32)
   * below the floats that keep the word after the tab out of the line, so the two stay together.
   * A line that no float narrows keeps its place. `holds` accepts the passages of a narrowed
   * line, and `height` is the band of the tab and the word. `tablesOnly` tests only the body's
   * floating tables, for a tab without a word. `earlierDrawings` adds the drawings of other
   * paragraphs to them. Returns whether the line moved.
   */
  const applyTabWordSkipIfNeeded = (
    height: number,
    holds: (passages: readonly ScanlineInterval[]) => boolean,
    tablesOnly = false,
    earlierDrawings = false
  ): boolean => {
    const line = context.line();
    if (context.holdsContent() || (tablesOnly && !besideBodyTables)) return false;
    applyTopAndBottomSkipIfNeeded();
    const zones = tablesOnly
      ? context
          .zones()
          .filter(
            (zone) =>
              !zone.furnitureSource &&
              (zone.sourceKind === 'table' ||
                (earlierDrawings &&
                  zone.sourceKind === undefined &&
                  zone.anchorParagraphId !== context.paragraphId))
          )
      : context.zones();
    const left = context.left();
    let moved = false;
    // The first move also adds the spacing above the paragraph, so check the line once more there.
    for (let pass = 0; pass < 2 && zones.length > 0; pass += 1) {
      const skip = skipToPassages(
        context.top() + (line.exclusionSkipBefore ?? 0),
        height,
        zones,
        left,
        context.right,
        (passages) => coversLine(passages, left, context.right) || holds(passages)
      );
      if (!(skip > 0.001) || leavesRegionWithOwnFloat(line, skip, height, zones)) break;
      pushTextLineDown(line, skip);
      moved = true;
    }
    return moved;
  };
  /**
   * Move an empty line down when no passage beside the floats holds its opening segment.
   *
   * The segment is the line's first unbreakable piece: a word, an inline object, or the
   * first piece of a word too long for the column. It needs a passage at least as wide as
   * itself, capped at the column, so only a segment wider than the whole column is broken
   * by character, and only where the full column is clear. Returns whether the line moved.
   */
  const applyOpeningSegmentSkipIfNeeded = (width: number, height: number): boolean => {
    const line = context.line();
    if (context.holdsContent()) return false;
    const zones = context.zones();
    if (zones.length === 0) return false;
    const story = storyPassage(zones);
    const left = context.left() - (story?.lead ?? 0);
    const skip = narrowRectangularWrapSkip(
      context.top() + (line.exclusionSkipBefore ?? 0),
      height,
      zones,
      left,
      context.right,
      Math.min(width, Math.max(0, context.right - context.left())),
      story
    );
    if (!(skip > 0.001) || leavesRegionWithOwnFloat(line, skip, height, zones)) return false;
    pushTextLineDown(line, skip);
    return true;
  };
  /**
   * An automatic multiple can cross the band where it adds blank space.
   * A lowered w:lvlText (CT_LevelText, ECMA-376 Part 1 §17.9.11) uses
   * that space up to the full line height. It cannot extend the pitch.
   */
  const finalizeTopAndBottomClearance = (contentHeight: number): void => {
    const line = context.line();
    // ECMA-376 Part 1 §17.3.1.33 w:spacing (CT_Spacing), §17.18.48 ST_LineSpacingRule.
    // A multiple advances the next line by the full pitch. A floating table (§17.4.57
    // w:tblpPr, CT_TblPPr) can occupy the extra space below this line. Save the tested
    // height even without a band here because placement can move the line to another page.
    const height = wrapTestHeight(line.height, contentHeight);
    if (height < line.height) line.wrapHeight = height;
    const zones = context.zones();
    if (zones.length === 0) return;
    const final = topAndBottomSkipBeforeLine(
      context.top(),
      height,
      zones,
      context.spaceAbove?.() ?? 0,
      undefined,
      context.paragraphId
    );
    // The early skip measured the paragraph mark, not the placed runs. When only full-width
    // bands are in play, the final height decides, so a line that ends up clear stays put.
    const estimateOnly =
      estimatedLine === line && zones.every((zone) => zone.input.mode === 'topAndBottom');
    const skip = estimateOnly ? final : Math.max(final, line.exclusionSkipBefore ?? 0);
    if (skip > 0.001) line.exclusionSkipBefore = skip;
    else delete (line as { exclusionSkipBefore?: number }).exclusionSkipBefore;
  };
  /** The line after a clearing break, and the zones the break clears from those it sees. */
  let breakClear:
    | {
        readonly line: PendingLine;
        readonly select: (zones: readonly ExclusionZone[]) => readonly ExclusionZone[];
      }
    | undefined;
  const clearBreakZones = (line: PendingLine, height: number): void => {
    const zones = breakClear!.select(context.zones());
    const prior = line.exclusionSkipBefore ?? 0;
    const skip = breakClearanceSkip(
      context.top() + prior,
      height,
      zones,
      context.left(),
      context.right
    );
    if (!(skip > 0.001)) return;
    line.exclusionSkipBefore = prior + skip;
    appliedLine = line;
    estimatedLine = undefined;
  };
  /**
   * Open the line after a text wrapping break below the floats it clears (`w:br w:clear`),
   * measured at the paragraph mark's height. {@link commitBreakClearance} checks the band of
   * the height the line takes.
   */
  const applyBreakClearance = (
    select: (zones: readonly ExclusionZone[]) => readonly ExclusionZone[]
  ): void => {
    const line = context.line();
    line.breakClearance = true;
    applyTopAndBottomSkipIfNeeded();
    breakClear = { line, select };
    const metrics = context.measurer.lineMetrics(context.emptyStyle);
    clearBreakZones(
      line,
      applyLineSpacing(context.lineSpacing, metrics.height, metrics.baseline).height
    );
  };
  const commitBreakClearance = (): void => {
    const line = context.line();
    if (breakClear?.line !== line) return;
    clearBreakZones(line, line.height);
    breakClear = undefined;
  };
  /**
   * Open a line with a tab below the own objects of a header or footer paragraph, when they
   * leave the line no passage. The tab then measures from the place where the line is.
   */
  const applyLeadingTabSkipIfNeeded = (style: ResolvedRunStyle): void => {
    const line = context.line();
    if (context.holdsContent()) return;
    const zones = context.zones();
    const story = storyPassage(zones);
    if (!story) return;
    const metrics = context.measurer.lineMetrics(style);
    const skip = narrowRectangularWrapSkip(
      context.top() + (line.exclusionSkipBefore ?? 0),
      Math.max(
        metrics.height,
        applyLineSpacing(context.lineSpacing, metrics.height, metrics.baseline).height
      ),
      zones,
      context.left() - story.lead,
      context.right,
      0,
      story
    );
    if (skip > 0.001) pushTextLineDown(line, skip);
  };
  /**
   * `ownFromParagraphTop` states that every wrapping drawing of the paragraph is a rectangle
   * placed from the paragraph's top, which the clearance of its mark does not move.
   */
  const clearEmptyParagraph = (paragraphId: string, ownFromParagraphTop = false): void => {
    // An anchor-only paragraph needs a passage for its floating objects' attachment.
    // Its own rectangles clear the mark too, but only inherited clearance moves their origin.
    const line = context.line();
    if (context.holdsContent()) return;
    const zones = context.zones();
    const own = zones.filter((zone) => zone.anchorParagraphId === paragraphId);
    const others = zones.filter((zone) => zone.anchorParagraphId !== paragraphId);
    const prior = line.exclusionSkipBefore ?? 0;
    const top = context.top() + prior;
    const width = context.measurer.measure('¶', context.emptyStyle);
    const height = heightForWrap(line);
    let inherited = narrowRectangularWrapSkip(
      top,
      height,
      others,
      context.left(),
      context.right,
      width
    );
    // Beside a header or footer object carved where it is, the mark needs a usable passage.
    const story = storyPassage(zones);
    const left = context.left() - (story?.lead ?? 0);
    // A wp:wrapSquare (CT_WrapSquare, ECMA-376 Part 1, §20.4.2.17) placed from the
    // paragraph in a w:tc (CT_Tc, §17.4.65) also displaces an empty paragraph mark.
    // Keep the object at its own origin when the mark moves below it.
    const blocking =
      context.clearOwnEmptyAnchor === false
        ? zones.filter(
            (zone) => zone.anchorParagraphId !== paragraphId || zone.storyPlaced || zone.cellPlaced
          )
        : zones;
    const clear = (from: number): number =>
      narrowRectangularWrapSkip(top + from, height, blocking, left, context.right, width, story);
    let skip = clear(0);
    const spaceAbove = Math.max(0, context.spaceAbove?.() ?? 0);
    // Only the body flow states a region bottom. Cells, headers and footers keep their own rules.
    const inBody =
      context.regionBottom !== undefined && context.clearOwnEmptyAnchor !== false && !story;
    // `prior` holds the space below a wp:wrapTopAndBottom band (CT_WrapTopBottom, §20.4.2.20).
    // Measure from that band's bottom, so that the space counts from the last band only.
    const start = prior > 0.001 ? -spaceAbove : 0;
    const bottom = start + clear(start);
    const spaced =
      inBody && prior + bottom > 0.001 ? clearanceWithSpace(bottom, spaceAbove, clear) : skip;
    // The bands of other paragraphs between the paragraph's top and the final place of the mark.
    const crossed = others.filter(
      ({ verticalBand: band }) =>
        band.y < top + spaced + height - WRAP_EDGE_TOUCH_PT &&
        band.y + band.height > context.top() - spaceAbove + WRAP_EDGE_TOUCH_PT
    );
    const crossesDrawingsOnly = inBody && crossed.every(isRectangularDrawing);
    // A drawing of an earlier paragraph can cross a paragraph that holds only its own wp:anchor
    // drawings (CT_Anchor, ECMA-376 Part 1, §20.4.2.3). The drawings keep the place that their
    // wp:positionV gives them from the paragraph's top (CT_PosV, §20.4.2.11), and only the mark
    // moves. A mark that would pass the region's bottom takes its drawings to the next region.
    if (
      ownFromParagraphTop &&
      crossed.length > 0 &&
      crossesDrawingsOnly &&
      prior + spaced > 0.001 &&
      top + spaced + height <= context.regionBottom! + 0.001
    ) {
      line.exclusionSkipBefore = prior + spaced;
      line.anchorClearanceBefore = 0;
      return;
    }
    if (skip > 0.001) {
      const ownEnd =
        top +
        inherited +
        narrowRectangularWrapSkip(top + inherited, height, own, left, context.right, width, story);
      // Clearing an own band cannot jump through an earlier paragraph's blocking band.
      if (
        narrowRectangularWrapSkip(ownEnd, height, others, context.left(), context.right, width) >
        0.001
      )
        inherited = skip;
      // The mark keeps the paragraph's space before (w:spacing, CT_Spacing, ECMA-376 Part 1,
      // §17.3.1.33) below its own wp:wrapSquare drawing, applied once, as a text line does. The
      // drawing keeps its wp:positionV origin (CT_PosV, §20.4.2.11), so `inherited` stays as is.
      const keepsSpace =
        prior <= 0.001 &&
        inherited <= 0.001 &&
        own.every(
          (zone) =>
            !zone.sourceKind && (zone.input.mode === 'square' || zone.input.mode === 'topAndBottom')
        );
      if (keepsSpace && spaceAbove > 0.001) {
        // Below a table, a frame or a contour wrap the mark clears the band without the space.
        skip = crossesDrawingsOnly ? spaced : skip + spaceAbove + clear(skip + spaceAbove);
      }
      line.exclusionSkipBefore = prior + skip;
      line.anchorClearanceBefore = inherited;
    }
  };
  /**
   * Move an empty paragraph's line below the floats when none leaves a passage beside it for
   * the paragraph mark. A passage keeps the line in place beside the floats.
   */
  const clearBlockedEmptyLine = (): void => {
    const line = context.line();
    // A leading w:br (CT_Br, ECMA-376 Part 1, §17.3.3.1) of type textWrapping
    // (ST_BrType, §17.18.4) needs a line of its own. Its zero-width span keeps
    // the caret offset. Only the next line uses w:clear (ST_BrClear, §17.18.3).
    const breakOnly =
      line.manualBreakAfter &&
      line.spans.length === 1 &&
      line.drawings.length === 0 &&
      !line.penMoved;
    if (context.holdsContent() && !breakOnly) return;
    // Floating drawings, from the body or from a header or footer, and body floating tables
    // (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57). A table leaves the mark a passage
    // only when it is wider than `TABLE_WRAP_MIN_PASSAGE_PT`, as for text. Empty paragraphs
    // beside a header or footer table keep their place.
    //
    // A blank body line on the right of a table takes its first-line indent (`w:ind`, CT_Ind,
    // 17.3.1.12) again from the edge of the passage. The passage holds the line when it is at
    // least as wide as that indent and as `TABLE_WRAP_MIN_PASSAGE_PT`, and the mark takes no
    // width. The standard gives no minimum: mode-15 controls with marks of 8 to 16pt and
    // indents of 0 to 36pt measure it.
    const zones = context.zones().filter((zone) => zone.furnitureSource?.kind !== 'table');
    if (zones.length === 0) return;
    const top = context.top() + (line.exclusionSkipBefore ?? 0);
    const width = context.measurer.measure('¶', context.emptyStyle);
    const left = context.left();
    const blank = besideBodyTables && !line.manualBreakAfter && line.spans.length === 0;
    const skip = narrowRectangularWrapSkip(
      top,
      heightForWrap(line),
      zones,
      left,
      context.right,
      width,
      undefined,
      blank ? Math.max(TABLE_WRAP_MIN_PASSAGE_PT, context.lead?.() ?? 0) : undefined
    );
    // Like a text line, it keeps its space before below the floats, applied once.
    if (skip > 0.001) pushTextLineDown(line, skip);
  };
  return {
    applyBreakClearance,
    commitBreakClearance,
    clearEmptyParagraph,
    clearBlockedEmptyLine,
    applyLeadingTabSkipIfNeeded,
    applyTabWordSkipIfNeeded,
    applyTopAndBottomSkipIfNeeded,
    applyNarrowWrapSkipIfNeeded,
    applyInlineObjectSkipIfNeeded,
    applyOpeningSegmentSkipIfNeeded,
    finalizeTopAndBottomClearance,
  };
}

type LineBox = Pick<ReturnType<TextMeasurer['lineMetrics']>, 'height' | 'baseline'>;

/** Whether no float narrows the line being built, with `box` (the candidate's by default) on it. */
export type LineUnwrapped = (box?: LineBox) => boolean;

/** Whether a passage beside a contour is as wide as one that holds text beside a square object. */
const holdsTabText = (passage: ScanlineInterval): boolean =>
  passage.end - passage.start >= SQUARE_WRAP_MIN_PASSAGE_PT - 0.001;

/**
 * The passages of a line whose text at a right `w:ptab` (CT_PTab, ECMA-376 Part 1 §17.3.3.23)
 * ends at `tabEnd`. The text after the tab passes over a sliver between two contours
 * (wp:wrapTight, CT_WrapTight, §20.4.2.19; wp:wrapThrough, CT_WrapThrough, §20.4.2.18) to reach
 * a later passage that holds text. A sliver with no such passage after it stays.
 */
function passagesAfterTab(
  passages: readonly ScanlineInterval[],
  tabEnd: number
): readonly ScanlineInterval[] {
  const last = passages.reduce((at, passage, index) => (holdsTabText(passage) ? index : at), -1);
  return passages.filter(
    (passage, index) => passage.start < tabEnd || index > last || holdsTabText(passage)
  );
}

/** Whether two zone lists hold the same zones in the same order. */
function sameZones(left: readonly ExclusionZone[], right: readonly ExclusionZone[]): boolean {
  return (
    left === right ||
    (left.length === right.length && left.every((zone, index) => zone === right[index]))
  );
}

/** {@link mergeAvailableIntervalsAtY} from `left`, with its last two answers kept. */
function createLinePassages(left: number) {
  type Asked = {
    readonly y: number;
    readonly zones: readonly ExclusionZone[];
    readonly right: number;
    readonly height: number;
    readonly found: readonly ScanlineInterval[];
  };
  let last: Asked | undefined;
  let earlier: Asked | undefined;
  const answers = (
    asked: Asked | undefined,
    y: number,
    zones: readonly ExclusionZone[],
    right: number,
    height: number
  ): asked is Asked =>
    asked !== undefined &&
    asked.y === y &&
    asked.right === right &&
    asked.height === height &&
    sameZones(asked.zones, zones);
  return (
    y: number,
    zones: readonly ExclusionZone[],
    right: number,
    height: number
  ): readonly ScanlineInterval[] => {
    if (answers(last, y, zones, right, height)) return last.found;
    const known = earlier;
    earlier = last;
    last = answers(known, y, zones, right, height)
      ? known
      : {
          y,
          zones,
          right,
          height,
          found: mergeAvailableIntervalsAtY(y, zones, left, right, height),
        };
    return last.found;
  };
}

/** Keep prospective metrics separate from the line until the candidate is actually placed. */
export function createLineExclusionProbe(context: {
  line: () => PendingLine;
  top: () => number;
  left: number;
  right: number;
  /** The margin, where a tab can place text past the right indent. Defaults to `right`. */
  marginRight?: number;
  lineSpacing: ParagraphLineSpacing;
  initialMetrics: ReturnType<TextMeasurer['lineMetrics']>;
  /** The least box for wrap, by line start (`ParagraphFlowOptions.wrapHeightFloors`). */
  heightFloors?: ReadonlyMap<number, LineBox> | undefined;
}) {
  const reach = Math.max(context.right, context.marginRight ?? context.right);
  // The end of the text at a right `w:ptab` on one line. A later line has its own passages.
  let tabText: { readonly line: PendingLine; readonly end: number } | undefined;
  const tabTextEnd = () => (tabText?.line === context.line() ? tabText.end : -Infinity);
  let candidate = context.initialMetrics;
  let candidateWidth = Infinity;
  let candidatePicture = false;
  const y = () => context.top() + (context.line().exclusionSkipBefore ?? 0) + 0.001;
  const height = (box: LineBox = candidate) => {
    const line = context.line();
    const floor = context.heightFloors?.get(line.start) ?? box;
    const baseline = Math.max(line.baseline, box.baseline, floor.baseline);
    const extent =
      baseline +
      Math.max(
        line.height - line.baseline,
        box.height - box.baseline,
        floor.height - floor.baseline
      );
    const spacing = context.lineSpacing;
    // Modern modes test a band against the line's content only, not a multiple's extra below.
    if (spacing.wrapsContentOnly && spacing.gridPitch === undefined) return extent;
    // An auto multiple above single spacing scales the text band of a picture line, not the
    // picture: the line keeps the picture's box plus the multiple's extra text band.
    if (
      spacing.rule === 'auto' &&
      spacing.value > 240 &&
      spacing.gridPitch === undefined &&
      (candidatePicture || line.drawings.length > 0)
    ) {
      const band = context.initialMetrics.height;
      return Math.max(
        applyLineSpacing(spacing, band, context.initialMetrics.baseline).height,
        extent + band * (spacing.value / 240 - 1)
      );
    }
    return applyLineSpacing(spacing, extent, baseline).height;
  };
  // Each word of a line asks for the same passages several times, by up to two right edges.
  const passages = createLinePassages(context.left);
  const narrows = (zones: readonly ExclusionZone[], box?: LineBox): boolean => {
    if (!zones.length) return false;
    const intervals = passages(y(), zones, reach, height(box));
    return (
      intervals.length !== 1 || intervals[0]!.start > context.left || intervals[0]!.end < reach
    );
  };
  return {
    setMetrics: (
      metrics: ReturnType<TextMeasurer['lineMetrics']>,
      width = Infinity,
      picture = false
    ) => {
      candidate = metrics;
      candidateWidth = width;
      candidatePicture = picture;
    },
    setWidth: (width: number) => {
      candidateWidth = width;
    },
    /** The spaced height the line would take with the candidate placed on it. */
    height,
    /**
     * A floating wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) can share
     * the page without touching this line. Probe the full reach of the tab,
     * including the space between the right indent and the margin. Use the
     * same band as the text for wp:wrapSquare (CT_WrapSquare, §20.4.2.17)
     * and the other wrapping modes.
     */
    narrows: (zones: readonly ExclusionZone[]) => narrows(zones),
    /**
     * The test for a line that no float of a page narrows, or undefined on a page without
     * floats. A floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1 §17.4.57) above or below
     * a line leaves it one full passage, so its punctuation still compresses
     * (`w:characterSpacingControl`, CT_CharacterSpacing, §17.15.1.18).
     */
    unwrapped: (
      pageZones: readonly ExclusionZone[] | undefined,
      active: () => readonly ExclusionZone[]
    ): LineUnwrapped | undefined =>
      pageZones?.length ? (box) => !narrows(active(), box) : undefined,
    /**
     * The end of the passage at the pen, up to the margin: the edge of the object less its
     * wrap distance (`distL` of wp:wrapSquare, CT_WrapSquare, ECMA-376 Part 1 §20.4.2.17), or
     * its contour (wp:wrapThrough, CT_WrapThrough, §20.4.2.18). Undefined past the last passage.
     *
     * `continues` tells whether the pen is in that passage and a later passage of the same line
     * holds text, up to the edge that the text after a right `w:ptab` can use (`extendTo`). A
     * sliver beside a contour holds none, as beside a square object, and does not hide a wider
     * passage after it (`passagesAfterTab`). It is read on demand.
     *
     * `later` lists the passages after it that hold text, up to a position that the text after
     * the tab can reach. A pen that is not in the passage has none.
     */
    passageEnd: (zones: readonly ExclusionZone[], penX: number): PassageAtPen | undefined => {
      const passagesUpTo = (right: number) => passages(y(), zones, right, height());
      const passage = firstAvailableIntervalAtOrAfter(penX, passagesUpTo(reach));
      if (!passage) return undefined;
      return {
        end: passage.end,
        room: passage.end - penX,
        later: (right) =>
          penX < passage.start - 0.000_001
            ? []
            : passagesUpTo(Math.min(right, reach)).filter(
                (next) => next.start >= passage.end && holdsTabText(next)
              ),
        continues: () => {
          const right = Math.max(context.right, tabTextEnd(), passage.end);
          const next = nextPassageAfterX(penX, passagesAfterTab(passagesUpTo(right), passage.end));
          return next !== null && holdsTabText(next);
        },
      };
    },
    /** Let the text after a right `w:ptab` run to `end` on this line, past the right indent. */
    extendTo: (end: number | undefined) => {
      if (end !== undefined) tabText = { line: context.line(), end: Math.max(tabTextEnd(), end) };
    },
    /** How far `extendTo` lets this line run; no reach without one. */
    tabTextEnd,
    /** Whether the floating objects leave the line its whole measure from `left`. */
    leavesLineWhole: (zones: readonly ExclusionZone[], left: number) =>
      !zones.length ||
      coversLine(passages(y(), zones, context.right, height()), left, context.right),
    /** The passages that hold the line's text. After a right `w:ptab`, see `passagesAfterTab`. */
    intervals: (zones: readonly ExclusionZone[]): readonly ScanlineInterval[] => {
      const tabEnd = tabTextEnd();
      const right = Math.max(context.right, tabEnd);
      const found = passages(y(), zones, right, height());
      return tabEnd === -Infinity ? found : passagesAfterTab(found, tabEnd);
    },
    relocate: (zones: readonly ExclusionZone[]) =>
      relocateLineForExclusionGrowth(
        context.line(),
        y(),
        height(),
        zones,
        context.left,
        context.right,
        context.lineSpacing,
        candidateWidth
      ),
  };
}
