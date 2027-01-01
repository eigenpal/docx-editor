import {
  growPendingLineForDrawing,
  positionedDrawingExtent,
  syncPendingDrawingBaselines,
} from './pending-line-drawings.ts';
import { drawingLineSettler } from './drawing-only-line.ts';
import { numericWidthTrace } from './numeric-width-proof.ts';
import { storePendingLines } from './paragraph-break-cache-store.ts';
import {
  paragraphFinalAt,
  rememberLineEndHang,
  spaceShrinkMarkAdvance,
} from './paragraph-hanging-punctuation.ts';
import {
  appendBreakSpan,
  appendInlineGroup,
  appendUnsupportedContent,
  componentRows,
} from './unsupported-content-flow.ts';
import { besideFloatWidth } from './legacy-inline-beside-float.ts';
import { continuationPiecesWithRules } from './paragraph-continuation-pieces.ts';
import { createParagraphOwnZones } from './paragraph-own-zones.ts';
import { paragraphOwnAnchorStarts } from './paragraph-own-anchors.ts';
import {
  cellTabReplayScope,
  tabAllowsWordChop,
  tabCarriesItsWord,
  tabContextFor,
  tabBehindPen,
  tabLineClose,
  tabOpensLineEdge,
  tabPairsOf,
  tabPlacement,
  tabWordBreaksFor,
} from './paragraph-tab-flow.ts';
import { publishSymbolFaceBaselines } from './symbol-face-baseline.ts';
import { publishLineEndBlank } from './line-end-blank.ts';
import { dropTerminalBlankBorder, runBorderAdvance } from './run-border-advance.ts';
import { hintedBulletReserve } from './hinted-bullet-reserve.ts';
import { spacePendingLine } from './pending-line-spacing.ts';
import { continuesShrinkWord, spaceShrinkWordTail } from './space-shrink-word-tail.ts';
import { graphemeContinuationWidth } from './grapheme-continuation-width.ts';
import {
  clearLineForTabWord,
  openingPenX,
  tabBeforeWideWord,
  tabStopPastLastPassage,
  wordFollowsOnlyTabs,
} from './leading-tab-word.ts';
import {
  breakLineBox,
  growScriptLineMetrics,
  isolatedBreakStyle,
  spaceOnlyLineBox,
  textEffectRoom,
} from './paragraph-mark-metrics.ts';
import { raiseLineToMarker } from './positioned-run-spacing.ts';
import { centerLineRuns, fitLineToCenteredPicture, raiseRuns } from './run-vertical-alignment.ts';
import { lineBoxMetrics } from './run-text-effect-extent.ts';
import { firstLineMarkStyles } from './first-line-mark-styles.ts';
import { splitAtSpacedSoundMarks } from './sound-mark-pieces.ts';
import { returnUncoveredHintedText } from './east-asia-hint-coverage.ts';
import { markSyntheticBoldSpans, paragraphSpanMetadata } from './paragraph-span-metadata.ts';
import {
  spaceShrinkFit,
  createShrinkProbe,
  wordEndsAt,
  lineEndAt,
  compressLineSpaces,
  inlineObjectStarts,
} from './paragraph-space-shrink.ts';
import { piecesOfParagraphForDisplay } from './field-projection-walk.ts';
import { bidiSourceBoundaries } from './bidi-piece-coalescing.ts';
export {
  paragraphAlignment,
  alignSpans,
  lineAlignmentMeasure,
  type Alignment,
} from './paragraph-alignment.ts';
import { bidiPieces, paragraphIsRtl } from './rtl-paragraph.ts';
import { sizeScriptRuns } from './script-sizing.ts';
import { recordLineWrapPassages } from './line-wrap-passages.ts';
import { wrapBreakSpace } from './wrap-break-space.ts';
import { PAGE_BREAK_CHAR, type OoxmlNode, type OoxmlProperty } from '@docx-editor.dev/core/store';
import {
  propertiesOfRunContainer as propertiesOf,
  type FieldPageContext,
  type RunPropertyCascader,
} from './field-projection.ts';
import { DEFAULT_REVISION_DISPLAY_MODE, revisionsVisible } from './revision-projection.ts';
import type { ParagraphLayoutCache } from './layout-cache.ts';
import { characterCutAllowedAt, cjkChopCutAllowedAt, wordBoundaries } from './cjk-line-break.ts';
import {
  cjkParagraphBreaks,
  protectedSeamAfter,
  protectsSeam,
  spacesJoinProtectedGroup,
} from './cjk-paragraph-breaks.ts';
import { createParagraphCjkOpticalFitter, appendOpticalCjkCandidate } from './cjk-optical-fit.ts';
import {
  compressCjkPieces,
  canHangCjkPunctuation,
  lineLocalBearingRetry,
  cjkSeamNaturalWidths,
  type LineLocalAdvances,
} from './cjk-spacing.ts';
import { breaksAtCharacters, lineEndMarksMayHang, resolveCjkTypography } from './cjk-typography.ts';
import {
  automaticTextSpan,
  candidateAutomaticGap,
  justifiedGroupGapSlack,
  piecesMayTakeAutomaticSpacing,
  splitAtAutomaticSpacing,
} from './cjk-automatic-spacing.ts';
import { EMPTY_TAB_STOPS, tabStopSpanFields, type ResolvedTabStops } from './paragraph-tabs.ts';
import { SINGLE_LINE_SPACING } from './paragraph-style.ts';
import { displayText, type ResolvedRunStyle } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import {
  createLineExclusionClearance,
  createLineExclusionProbe,
  inheritedPageZones,
  ownWrapAnchors,
  exclusionZoneAppliesToLine,
  zoneOpensBefore,
} from './line-exclusion-clearance.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import { legacyCheckboxAdvancePt, rangesWithin, type MutableChangeSite } from './field-pieces.ts';
import {
  buildInlineDrawingRecord,
  inlineDrawingVerticalLayout,
  measureInlineDrawing,
} from './drawing-layout.ts';
import { nextPassageAfterX, remainingWidthAtX, type ExclusionZone } from './drawing-exclusion.ts';
import type { ScanlineInterval } from './drawing-wrap.ts';
import { layoutRuby } from './ruby-layout.ts';
import { createEquationLayouter } from './equation-layout.ts';
import { anchorLineStartsByModelOffset } from './anchor-line-probe.ts';
import * as lineEndSpaces from './line-end-whitespace.ts';
import * as advanceFlow from './advance-field-flow.ts';
import { chopOversizedWord } from './oversized-word-break.ts';
import { closingMarkSpaces } from './spaces-before-closing-mark.ts';
import {
  breakClearSelector,
  ownParagraphFramedClearZones,
  withOwnClearZones,
  type TextWrappingBreakClear,
} from './text-wrapping-break-clear.ts';
import { canChopPiece, isLayoutOwnedPiece } from './layout-owned-piece.ts';
import { fitTextGroups, fittedLineOpenDecision, keepsLineEndSpaces } from './fit-text-groups.ts';
import {
  hangsWhole,
  isolateFixedWidthSpaces,
  placeholderMeasureText,
  whiteSpaceTextOf,
} from './fixed-width-spaces.ts';
import { wordStartOf, type WordCarryContext, type WordStart } from './word-carry.ts';
import { carryWordAtOptionalHyphens } from './optional-hyphen-break.ts';
import { lineEndHyphenator } from './hyphenation/automatic-hyphen-break.ts';
import { measuredWidth, styleCutAtHyphen } from './optional-hyphen-joining.ts';
import { collectLineChangeSites } from './paragraph-change-sites.ts';
import { rebreakForOwnWraps } from './own-wrap-rebreak.ts';
// Ignore subpixel rounding: a tab that ends exactly at the margin must not wrap.
const OVERFLOW_TOLERANCE_PT = 0.001;
import type { TocParagraphFlowOptions } from './paragraph-flow-options.ts';
export type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
export { propertiesOf };
import {
  measureWordAfterTab,
  placeableContentSuffixes,
  type Piece,
} from './paragraph-piece-metrics.ts';

// The pending-line record and its budget/freeze helpers live in pending-line.ts;
// re-exported so every existing import through this module stays stable.
import {
  emptyPendingLine,
  coalesceIdeographicSpans,
  growLineMetrics,
  growLineMetricsForText,
  runLineBox,
  holdsOnlyPageBreak,
  lineBandText,
  isHeightlessSpan,
  onlyLeadingBreaksBefore,
  onlyPageBreaksBefore,
  growPendingLineDrawingExtent,
  lineHoldsContent,
  markPendingLineWrapAdvances,
  placeLeadingIgnoredBreaks,
  admittedToNarrowPassage,
  type PendingLine,
} from './pending-line.ts';
export { coalesceIdeographicSpans, frozenLine, type PendingLine } from './pending-line.ts';
export { pendingLineFlowExtent, pendingLineFlowExtentAtPlacement } from './pending-line.ts';

export { indentTwips, MAX_PARAGRAPH_INDENT_TWIPS, paragraphIndent } from './paragraph-indent.ts';

const emptyExclusionZones: readonly ExclusionZone[] = Object.freeze([]);

/**
 * Measure and break one paragraph into pending lines at `available` width.
 * Cache hits skip measurement. Span x offsets are paragraph-relative, never page-relative.
 */
export function breakParagraph(
  paragraph: OoxmlNode,
  paragraphId: string,
  indentLeft: number,
  available: number,
  measurer: TextMeasurer,
  cache: ParagraphLayoutCache<readonly PendingLine[]> | undefined,
  cacheKey: string | null,
  inheritedRunProperties: readonly OoxmlProperty[] = [],
  tabStops: ResolvedTabStops = EMPTY_TAB_STOPS,
  pageContext: FieldPageContext | undefined,
  cascadeRuns: RunPropertyCascader | undefined,
  flow: TocParagraphFlowOptions,
  advances: LineLocalAdvances = { preserveColonAdvances: false }
): readonly PendingLine[] {
  const cached = cacheKey !== null && cache ? cache.get(cacheKey) : undefined;
  if (cached) return cached;

  const lineSpacing = flow?.lineSpacing ?? SINGLE_LINE_SPACING;
  // A manual page break in a table cell or a text frame keeps its offset but has no geometry.
  const pageBreaksIgnored =
    flow?.cellAnchorScope?.inTableCell === true || flow?.pageBreaksIgnored === true;

  // Collect deleted ranges during projection: removed content has no visible span.
  const deletedRanges: { start: number; end: number }[] = [];
  // Content a resolved view removed leaves no piece either; its site is collected the same
  // way, for the Simple Markup change bar. Kept content carries its sites on the piece.
  const changeSites: MutableChangeSite[] = [];
  const displayPieces = piecesOfParagraphForDisplay({
    paragraph,
    inheritedRunProperties,
    pageContext,
    cascadeRuns,
    projectLink: flow?.projectLink,
    noteMarks: flow?.noteMarks,
    displayMode: flow?.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
    deletedRanges,
    inlineDrawingLayout: flow?.inlineDrawingLayout,
    themeFonts: flow?.themeFonts,
    projectFieldLink: flow?.projectFieldLink,
    documentProperties: flow?.documentProperties,
    bodyPageFields: flow?.bodyPageFields ?? false,
    refFields: flow?.refFields,
    authorFilter: flow?.revisionAuthorFilter,
    showFieldCodes: flow?.showFieldCodes,
    fieldCodeRanges: flow?.fieldCodeRanges,
    tocLinkStyleRanges: flow?.tocLinkStyleRanges,
    changeSites,
  });
  const rawPieces = advanceFlow.paragraphPieces(displayPieces, flow);
  const paragraphProperties = () =>
    propertiesOf(
      'children' in paragraph
        ? paragraph.children.find((child) => child.kind === 'paragraphProperties')
        : undefined
    );
  const paragraphRtl = flow?.paragraphRtl ?? paragraphIsRtl(paragraphProperties());
  const bounds = bidiSourceBoundaries(paragraph);
  const runs = bidiPieces(rawPieces, paragraphRtl, bounds, pageBreaksIgnored, flow?.hyphenation);
  const allPieces = fitTextGroups(
    isolateFixedWidthSpaces(sizeScriptRuns(dropTerminalBlankBorder(runs, paragraphRtl), measurer)),
    measurer
  );
  const settleDrawingLine = drawingLineSettler(allPieces, flow, measurer);
  const startOffset = Math.max(0, flow?.startOffset ?? 0);
  const carriesSlot = flow?.firstLineAfterLeadingBreaks === true;
  const slotOpen =
    startOffset === 0 || (carriesSlot && onlyPageBreaksBefore(allPieces, startOffset));
  // The first line starts `firstLineOffset` from the paragraph's left indent — right for
  // `w:firstLine`, left (negative) for `w:hanging`. Every later line starts at the indent. A
  // continuation from `startOffset` is no first line, unless only leading breaks precede it.
  // Text after page or column breaks that open the paragraph keeps the first-line indent.
  const indentOpen = slotOpen || onlyLeadingBreaksBefore(allPieces, startOffset);
  const firstLineOffset = indentOpen ? (flow?.firstLineOffset ?? 0) : 0;
  const markerAscent = slotOpen ? Math.max(0, flow?.firstLineMarkerAscent ?? 0) : 0;
  const typography =
    flow?.typography ??
    resolveCjkTypography(paragraphProperties(), undefined, flow?.markRunProperties);
  const visiblePieces = splitAtSpacedSoundMarks(
    splitAtAutomaticSpacing(
      returnUncoveredHintedText(
        continuationPiecesWithRules(allPieces, startOffset, flow, available),
        measurer
      ),
      typography,
      measurer
    ),
    measurer
  );
  const { preserveColonAdvances } = advances;
  const pieces = compressCjkPieces(visiblePieces, typography, measurer, advances);
  const automaticSpacing = piecesMayTakeAutomaticSpacing(pieces, typography);
  const seamNaturalWidths = cjkSeamNaturalWidths(pieces, visiblePieces, measurer);
  const contentFollows = placeableContentSuffixes(pieces, pageBreaksIgnored);
  const tabPairAt = tabPairsOf(pieces, allPieces, flow);
  const replayScope = cellTabReplayScope(flow?.cellAnchorScope, rawPieces);
  const endsParagraph = lineEndAt(pieces, flow?.spaceShrink);
  const paragraphFinal = paragraphFinalAt(pieces);
  const endRoomAt = lineEndSpaces.paragraphEndSpacesOf(pieces, paragraphRtl, measurer, typography);
  const lineEnd = lineEndSpaces.lineEndCrossing(pieces, flow, () => lineWhole());
  const cjkBreaks = cjkParagraphBreaks(pieces, typography);
  const tabWordBreaks = tabWordBreaksFor(cjkBreaks);
  const clusterTail = graphemeContinuationWidth(pieces, measurer, typography);
  const { opticalParagraph, opticalCompression, fitCjkOptically } = createParagraphCjkOpticalFitter(
    allPieces,
    pieces,
    cjkBreaks,
    measurer,
    typography,
    !!typography.kanaLineFit && !!flow?.pageExclusionZones?.length,
    preserveColonAdvances,
    flow?.cjkPunctuationFit === true
  );
  const layoutEquation = createEquationLayouter(measurer, flow?.equationCacheToken);
  const equationLayoutOf = (piece: Piece) =>
    piece.equation ? layoutEquation(piece.equation, piece.style, piece.equationLayout) : null;
  if (pieces.length === 0 && flow?.suppressEmptyPlaceholderLine) return [];
  const {
    empty: emptyStyle,
    cascade: cascadeStyle,
    lineStart: lineStartStyle,
    baselineFloor: markerBaselineFloor,
  } = firstLineMarkStyles(flow, inheritedRunProperties, measurer, lineSpacing, {
    slotOpen,
    hasContent: pieces.length > 0,
    untouched: rawPieces.length + deletedRanges.length + changeSites.length === 0,
  });
  const rightEdge = indentLeft + available;
  const contentLeft = flow?.contentLeft ?? indentLeft;
  const contentRight = flow?.contentRight ?? rightEdge;
  const contentOriginX = flow?.contentOriginX ?? 0;
  // The right-to-left line's leading (right) indent, from the paragraph's full measure.
  const rtlLeadingIndent = Math.max(0, (flow?.marginExtent?.right ?? rightEdge) - rightEdge);
  const wrapRight = Math.min(contentRight, contentOriginX + rightEdge);
  // A right-to-left line fills a float's passages from the right; see `wrap-break-space.ts`.
  const breakSpace = wrapBreakSpace(paragraphRtl, contentOriginX + indentLeft, available, {
    firstLineOffset,
    contentLeft,
    wrapRight,
    largestTieLeft: flow?.largestWrapTieLeft === true,
  });
  const lines: PendingLine[] = [];
  const words = lineEndHyphenator(flow ?? {}, lines, pieces, paragraphId, bounds, cjkBreaks);
  let previousLineCut = false; // The last line closed inside a word the oversized cut split.
  // How far the text after the line's tabs may run (`TabFlowPolicy.segmentRight`); 0 without one.
  let segmentRight = 0;
  // Lines break at characters: spaces are content, and a field result divides at the margin.
  const charactersBreak = breaksAtCharacters(typography);
  let line = emptyPendingLine(startOffset, typography, flow?.spaceShrink);
  const markSpaces = closingMarkSpaces<PendingLine>(cjkBreaks);

  // The break-time wrap synthesis follows the published records (`paragraph-own-anchors.ts`).
  const anchorDisplayMode = flow?.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const ownAnchors = paragraphOwnAnchorStarts({
    paragraph,
    drawingLayout: flow?.inlineDrawingLayout,
    startOffset,
    displayMode: anchorDisplayMode,
    revisionAuthorFilter: flow?.revisionAuthorFilter,
  });
  const topAndBottomAnchorStarts = ownAnchors.topAndBottom;
  const wrapAnchorStarts = ownAnchors.wrap;

  const { starts: sameParagraphAnchorStarts, fitsPunctuation } = ownWrapAnchors(
    flow?.pageExclusionZones,
    paragraphId,
    ownAnchors,
    flow?.anchorCellBox != null
  );

  const numericTrace =
    rawPieces.length === 1 &&
    allPieces.length === 1 &&
    startOffset === 0 &&
    sameParagraphAnchorStarts.length === 0 &&
    deletedRanges.length === 0 &&
    changeSites.length === 0 &&
    !preserveColonAdvances
      ? numericWidthTrace(
          pieces,
          available,
          indentLeft,
          firstLineOffset,
          paragraphRtl,
          flow,
          OVERFLOW_TOLERANCE_PT
        )
      : undefined;

  const anchorLineStartByOffset = anchorLineStartsByModelOffset({
    seamNaturalWidths,
    typography,
    cjkBreaks,
    pieces,
    measurer,
    available,
    firstLineOffset,
    anchorStarts: sameParagraphAnchorStarts,
    equationLayoutOf,
    pageBreaksIgnored,
  });

  const ownZones =
    flow?.inlineDrawingLayout && (topAndBottomAnchorStarts.size || wrapAnchorStarts.size)
      ? createParagraphOwnZones({
          paragraph,
          paragraphId,
          flow,
          drawingLayout: flow.inlineDrawingLayout,
          contentLeft,
          contentRight,
          anchorLineStartByOffset,
          wrapAnchorStarts,
          topAndBottomAnchorStarts,
        })
      : undefined;
  const inheritedZones = !sameParagraphAnchorStarts.length
    ? breakSpace.zones(flow?.pageExclusionZones ?? emptyExclusionZones)
    : undefined;
  const activeExclusionZones = (): readonly ExclusionZone[] => {
    if (inheritedZones) return inheritedZones;
    const pageZones = inheritedPageZones(
      flow?.pageExclusionZones,
      paragraphId,
      line,
      anchorLineStartByOffset,
      flow?.anchorCellBox != null
    );
    const own = ownZones?.forLine(!lines.length);
    if (!own?.length) return breakSpace.zones(pageZones);
    return breakSpace.zones(pageZones.length ? Object.freeze([...pageZones, ...own]) : own);
  };

  // Whether the line being built takes the first-line slot: the first line, or the first
  // after page breaks that open the paragraph when the slot carries past them. Kept as state,
  // so a run of leading breaks costs one check per break line.
  let firstLineOpen = true;
  const opensFirstLine = (): boolean => firstLineOpen;
  const holdsContent = (): boolean => lineHoldsContent(line, pageBreaksIgnored);
  // Where the line being built starts, and how much room it has. Only the first differs.
  const lineOffset = (): number => (opensFirstLine() ? firstLineOffset : 0);
  const lineOrigin = (): number => contentOriginX + indentLeft + lineOffset();
  const borders = runBorderAdvance(pieces, paragraphId, () => line, measurer);
  const baseLineAvailable = (): number => Math.max(1, available - lineOffset() - borders.trailing);

  // Closed line heights stay fixed. Accumulate in the same order as a full reduction,
  // without rescanning every previous line for each float or drawing placement.
  let closedLineExtent = 0;

  const currentLineTopY = (): number => (flow?.paragraphStartY ?? 0) + closedLineExtent;

  const recordTopAndBottomAnchorLineTop = (modelStart: number): void =>
    ownZones?.record(modelStart, closedLineExtent);
  const recordTopAndBottomAnchorsOnOpeningLine = (): void =>
    ownZones?.openLine(line.start, closedLineExtent);

  const {
    applyTopAndBottomSkipIfNeeded,
    applyNarrowWrapSkipIfNeeded,
    applyInlineObjectSkipIfNeeded,
    applyOpeningSegmentSkipIfNeeded,
    finalizeTopAndBottomClearance,
    clearEmptyParagraph,
    clearBlockedEmptyLine,
    applyLeadingTabSkipIfNeeded,
    applyTabWordSkipIfNeeded,
    applyBreakClearance,
    commitBreakClearance,
  } = createLineExclusionClearance({
    line: () => line,
    top: currentLineTopY,
    spaceAbove: () => (lines.length === 0 ? (flow?.paragraphSpaceBefore ?? 0) : 0),
    zones: activeExclusionZones,
    left: () => Math.max(breakSpace.left, lineOrigin()),
    right: breakSpace.right,
    clearOwnEmptyAnchor: flow?.anchorCellBox == null,
    lead: () => (paragraphRtl ? 0 : lineOffset()),
    emptyStyle: lineStartStyle,
    measurer,
    lineSpacing,
    holdsContent,
    listItem: carriesSlot,
    paragraphId,
    ...(flow?.regionBottomY !== undefined ? { regionBottom: flow.regionBottomY } : {}),
  });

  // Own floats placed from the paragraph top, which a clearing break finds wherever the paragraph
  // lands, even before a pass has published them on this page.
  let ownClear: readonly ExclusionZone[] | undefined;
  const ownClearZones = (): readonly ExclusionZone[] =>
    (ownClear ??=
      startOffset > 0 || !flow?.inlineDrawingLayout
        ? []
        : ownParagraphFramedClearZones({
            ...(flow.anchorFrameBase ? { frameBase: flow.anchorFrameBase } : {}),
            paragraph,
            paragraphId,
            drawingLayout: flow.inlineDrawingLayout,
            contentLeft,
            contentRight,
            paragraphTop:
              (flow.anchorParagraphStartY ?? flow.paragraphStartY ?? 0) -
              (flow.paragraphSpaceBefore ?? 0),
            displayMode: anchorDisplayMode,
            ...(flow.revisionAuthorFilter
              ? { revisionAuthorFilter: flow.revisionAuthorFilter }
              : {}),
            ...(flow.layoutTextboxStory ? { layoutTextboxStory: flow.layoutTextboxStory } : {}),
            anchorCellBox: flow.anchorCellBox,
            ...(flow.cellAnchorScope ? { cellAnchorScope: flow.cellAnchorScope } : {}),
            storyOwn: flow.storyOwnAnchor,
          })).filter((zone) =>
      exclusionZoneAppliesToLine(zone, paragraphId, line, anchorLineStartByOffset)
    );
  /** The floats a `w:br w:clear` on the line being built clears, chosen where the pen stands. */
  const breakClearOnLine = (clear: TextWrappingBreakClear) =>
    clear === 'all'
      ? (zones: readonly ExclusionZone[]) =>
          withOwnClearZones(zones, breakSpace.zones(ownClearZones()))
      : breakClearSelector(breakSpace.clearSide(clear), activeExclusionZones(), {
          y: currentLineTopY() + (line.exclusionSkipBefore ?? 0),
          height: line.height,
          left: Math.max(breakSpace.left, lineOrigin()),
          right: breakSpace.right,
          penX: lineOrigin() + line.width,
        });

  // Where the line will actually sit. A band that pushed this line down has already been
  // recorded on it, so probing must ask about the shifted position — probing the unshifted
  // top reports the line as still inside the band it just cleared, which leaves it with no
  // room and strands its first character on a line of its own.
  const exclusionProbe = createLineExclusionProbe({
    line: () => line,
    top: currentLineTopY,
    left: breakSpace.left,
    right: breakSpace.right,
    marginRight: flow?.marginExtent?.right,
    lineSpacing,
    initialMetrics: measurer.lineMetrics(lineStartStyle),
    heightFloors: flow?.wrapHeightFloors,
  });
  const availableIntervals = exclusionProbe.intervals;
  const tabLineNarrowed = exclusionProbe.narrows;
  const unwrapped = exclusionProbe.unwrapped(flow?.pageExclusionZones, activeExclusionZones);
  /** Whether no float narrows the line being built, so a word may be cut at its end. */
  const lineWhole = (): boolean =>
    exclusionProbe.leavesLineWhole(activeExclusionZones(), Math.max(breakSpace.left, lineOrigin()));
  const probeX = createShrinkProbe(activeExclusionZones, availableIntervals, paragraphRtl);

  /** First usable x at or after the pen, with the first-line indent preserved. */
  const penTargetAfterExclusion = (
    currentX: number,
    intervals: readonly ScanlineInterval[]
  ): number | null => openingPenX(currentX, line.width > 0.001 ? 0 : lineOffset(), intervals);

  const snapLineToAvailableInterval = (): boolean => {
    const zones = activeExclusionZones();
    if (zones.length === 0) return true;
    applyTopAndBottomSkipIfNeeded();
    const shift = exclusionProbe.relocate(zones);
    if (shift === null) return false;
    wordStartWidth += shift;
    const intervals = availableIntervals(zones);
    const currentX = words.passageX(line, lineOrigin() + line.width, intervals);
    const target = penTargetAfterExclusion(currentX, intervals);
    if (target === null) return false;
    if (target > currentX + 0.001) line.width = target - lineOrigin();
    return true;
  };

  const advance = advanceFlow.createAdvancePlacement(measurer, () => line, paragraphRtl, flow);
  const hintedBullets = hintedBulletReserve(pieces, () => line, measurer, lineOrigin, probeX);
  /**
   * How far the pen may travel from `lineOrigin()`, in `line.width` units. It MUST stay a
   * capacity: the room ahead of the pen would halve every line beside an exclusion zone.
   */
  const lineAvailable = (): number => hintedBullets?.fit(lineCapacity()) ?? lineCapacity();
  const lineCapacity = (): number => {
    const base = Math.max(baseLineAvailable(), exclusionProbe.tabTextEnd() - lineOrigin());
    const zones = activeExclusionZones();
    if (zones.length === 0 || (segmentRight > rightEdge && !tabLineNarrowed(zones)))
      return Math.max(base, segmentRight - lineOrigin());
    applyTopAndBottomSkipIfNeeded();
    // Spaces that shrink let a justified line run past the end of its last passage, which
    // still bounds it, as the text edge does on a line beside no float.
    const last = availableIntervals(zones).at(-1);
    if (last && lineOrigin() >= last.start - 0.001 && lineOrigin() + line.width >= last.end)
      return Math.min(base, last.end - lineOrigin() - borders.trailing);
    if (!snapLineToAvailableInterval()) return 0;
    const intervals = availableIntervals(zones);
    const penX = lineOrigin() + line.width;
    const fromX = words.passageX(line, penX, intervals);
    const remaining = remainingWidthAtX(fromX, intervals);
    if (remaining <= 0.001) return 0;
    return Math.min(base, line.width + (fromX - penX) + remaining - borders.trailing);
  };

  /** Room left ahead of the pen on the current line. */
  const remainingLineWidth = (): number => Math.max(0, lineAvailable() - line.width);

  /** Record the float passages this line aligns inside; see {@link recordLineWrapPassages}. */
  const recordWrapSegment = (): void => {
    const zones = activeExclusionZones();
    if (zones.length > 0)
      recordLineWrapPassages(line, availableIntervals(zones), lineOrigin(), breakSpace);
  };

  const tryAdvanceToNextPassage = (fits?: number): boolean => {
    const zones = activeExclusionZones();
    if (zones.length === 0) return false;
    // `fits` only asks whether the next passage holds that width. A float anchored in an EARLIER
    // paragraph has no offset in this one to be "past": its zone applies to every line here, so
    // those lines resume in the column beside it, not at the picture's near edge.
    const zoneIsOpen = zones.some(
      (zone) => zone.anchorParagraphId !== paragraphId || zoneOpensBefore(zone, line.end)
    );
    if (!zoneIsOpen) return false;
    const intervals = availableIntervals(zones);
    const penX = words.passageX(line, lineOrigin() + line.width, intervals);
    const next = nextPassageAfterX(penX, intervals);
    if (!next) return false;
    if (fits !== undefined) return next.end - next.start + 0.001 >= fits;
    line.width = next.start - lineOrigin();
    return true;
  };

  const advancePastAnchorExclusionForPlacement = (modelStart: number): void => {
    if (!sameParagraphAnchorStarts.length || modelStart < Math.min(...sameParagraphAnchorStarts))
      return;
    const zones = activeExclusionZones().filter(
      (zone) => zone.anchorParagraphId === paragraphId && modelStart >= zone.anchorModelStart
    );
    if (zones.length === 0) return;
    applyTopAndBottomSkipIfNeeded();
    const intervals = availableIntervals(zones);
    const currentX = words.passageX(line, lineOrigin() + line.width, intervals);
    // Only move a pen standing INSIDE the picture. Skipping to the next passage whenever one
    // existed emptied the near column of a centred float: every word after the anchor hopped
    // the picture, so the space beside it took one word per line and the rest piled up on the
    // far side. The expected behavior fills the near passage first, then advances on overflow.
    if (remainingWidthAtX(currentX, intervals) > 0.001) return;
    const target = penTargetAfterExclusion(currentX, intervals);
    if (target !== null && target > currentX + 0.001) {
      line.width = target - lineOrigin();
    }
  };

  // A top-and-bottom anchor does not end its line: the text before and after it shares one
  // line, which moves below the band as a whole when the band crosses it.
  const clearTopAndBottomAfterAnchor = (modelStart: number): void => {
    const zones = activeExclusionZones().filter(
      (zone) =>
        zone.input.mode === 'topAndBottom' &&
        zone.anchorParagraphId === paragraphId &&
        modelStart >= zone.anchorModelStart
    );
    if (zones.length > 0) applyTopAndBottomSkipIfNeeded(holdsContent());
  };

  // A line admitted to its passage breaks an oversized segment there instead of moving it.
  const movesOpeningSegment = (width: number): boolean =>
    !admittedToNarrowPassage(pieces, line.start, previousLineCut) &&
    applyOpeningSegmentSkipIfNeeded(width + (hintedBullets?.pending ?? 0), exclusionProbe.height());

  const ensurePlacementWidth = (width: number, depth = 0): boolean => {
    if (depth > 64) return remainingLineWidth() >= width;
    applyTopAndBottomSkipIfNeeded();
    if (!snapLineToAvailableInterval()) {
      if (holdsContent()) {
        closeLine();
        return ensurePlacementWidth(width, depth + 1);
      }
      if (movesOpeningSegment(width)) return ensurePlacementWidth(width, depth + 1);
      return true;
    }
    if (width <= remainingLineWidth() + 0.001) return true;
    if (holdsContent()) {
      if (tryAdvanceToNextPassage() && width <= remainingLineWidth() + 0.001) return true;
      closeLine();
      return ensurePlacementWidth(width, depth + 1);
    }
    // An EMPTY line that cannot hold the word may still have room beside the float. A picture
    // offset a few points from the margin leaves a sliver of a passage in front of it; without
    // this the word was chopped at the character to fill that sliver, one letter per line,
    // while the usable column to its right stayed empty.
    if (tryAdvanceToNextPassage()) return ensurePlacementWidth(width, depth + 1);
    // No passage at this height holds the segment: the line moves down to the first height
    // where one does. Each move clears at least one band, so the recursion makes progress.
    if (movesOpeningSegment(width)) return ensurePlacementWidth(width, depth + 1);
    // Only a segment wider than the clear column remains; it overflows and is broken here.
    return true;
  };

  const { changeSitesOn, claimTrailingChangeSites } = collectLineChangeSites(changeSites);

  /**
   * Where the word being placed started on this line; `-1` when the line has no partial word.
   *
   * A word can span RUNS (`<w:del>which</w:del><w:ins>that</w:ins>`, or a bold prefix), and a
   * run boundary is not a break opportunity: breaking there split a word across two lines.
   */
  let wordStartSpan = -1;
  let wordStartWidth = 0;
  let wordStartEnd = 0;
  /** The word was cut after the tabs that open its line, so its rest clears floats whole. */
  let wordCutAfterTabs = false;
  /** Line metrics before the word, restored when the word moves. */
  let wordStartMetrics = { height: 0, baseline: 0 };
  const openedWord = (): WordStart => {
    return { span: wordStartSpan, width: wordStartWidth, end: wordStartEnd, ...wordStartMetrics };
  };
  const openWordAt = ({ span, width, end, height, baseline }: WordStart): void => {
    [wordStartSpan, wordStartWidth, wordStartEnd] = [span, width, end];
    wordStartMetrics = { height, baseline };
  };
  /** The last character emitted, which decides whether the NEXT span may open a line. */
  let lastEmitted = '';

  /**
   * Band of the runs that hold this line's placed inline pictures. Under `auto` spacing it is
   * the text band of a line without text: never the paragraph's run cascade or its mark.
   */
  let pictureRunBand: { height: number; baseline: number } | undefined;
  /** The largest run descent of this line's underlined inline objects (`w:u`, 17.3.2.40). */
  let underlinedObjectDescent = 0;
  /** The tallest run font of this line's lowered inline pictures: the line's least height. */
  let loweredRunHeight = 0;
  const growLineMetricsForDrawing = (
    style: ResolvedRunStyle,
    measure: ReturnType<typeof measureInlineDrawing>,
    runPositionPt: number
  ): { extentTopY: number } => {
    const textMetrics = measurer.lineMetrics(style);
    if (runPositionPt < 0) loweredRunHeight = Math.max(loweredRunHeight, textMetrics.height);
    pictureRunBand ??= { height: 0, baseline: 0 };
    growLineMetrics(pictureRunBand, textMetrics);
    const layout = inlineDrawingVerticalLayout(
      textMetrics.baseline,
      runPositionPt ? textMetrics.height : line.height || textMetrics.height,
      measure,
      runPositionPt
    );
    if (style.underline)
      underlinedObjectDescent = Math.max(
        underlinedObjectDescent,
        textMetrics.height - textMetrics.baseline
      );
    growPendingLineForDrawing(line, layout, runPositionPt !== 0, underlinedObjectDescent);
    return { extentTopY: layout.extentTopY };
  };

  const closeLine = (endsParagraph = false): void => {
    advance.closeLine(lineWhole); // Fields that open this line, or ended the last, size it.
    previousLineCut = false; // Only the oversized-word cut sets it again.
    placeLeadingIgnoredBreaks(line, pageBreaksIgnored);
    const empty = line.drawings.length === 0 && line.spans.every(isHeightlessSpan);
    const spaced = empty && !endsParagraph ? spaceOnlyLineBox(line.spans, measurer) : undefined;
    const metrics =
      spaced ?? (empty ? lineBoxMetrics(measurer, emptyStyle) : measurer.lineMetrics(cascadeStyle));
    const mark = empty && !spaced && line.height === 0 ? emptyStyle : undefined;
    if (line.height === 0) {
      line.height = metrics.height;
      line.baseline = metrics.baseline;
    } else {
      growScriptLineMetrics(line, measurer);
    }
    const band = settleDrawingLine(line, loweredRunHeight, endsParagraph, lineWhole);
    if (band !== undefined) pictureRunBand = { height: band, baseline: 0 };
    const firstLine = opensFirstLine(); // Only the paragraph's first line carries a marker.
    if (firstLine && firstLineOffset !== 0) line.firstLineOffset = firstLineOffset;
    const lineMarker = centerLineRuns(line, measurer, flow, firstLine ? markerAscent : 0);
    const markerRise = raiseLineToMarker(line, lineMarker);
    const plain = !(firstLine && markerAscent + markerBaselineFloor) && !underlinedObjectDescent;
    const rises = plain && fitLineToCenteredPicture(line, measurer, flow, pictureRunBand);
    // Baseline of the visible glyph band before spacing: the line's baseline, less the room of
    // text effects above the glyphs. Paint's padding-top is `spaced.baseline - glyphBaseline`.
    const marker = firstLine ? { ascent: lineMarker, room: flow?.firstLineMarkerEffectRoom } : {};
    const glyphBaseline = line.baseline - textEffectRoom(line, measurer, mark, lineSpacing, marker);
    borders.closeLine(line);
    publishSymbolFaceBaselines(line, measurer);
    publishLineEndBlank(line, measurer);
    markSyntheticBoldSpans(line, measurer);
    syncPendingDrawingBaselines(line, pageBreaksIgnored);
    growPendingLineDrawingExtent(line);
    const contentHeight = spacePendingLine(line, lineSpacing, measurer, {
      fallbackBand: pictureRunBand?.height ?? metrics.height,
      pageBreaksIgnored,
      empty,
      markerRise,
      markerFloor: firstLine && lineSpacing.rule !== 'exact' ? markerBaselineFloor : 0,
      glyphBaseline,
    });
    raiseRuns(line, rises, measurer, flow);
    // A large w:lvlText (CT_LevelText, ECMA-376 Part 1 §17.9.11) can extend
    // below the paragraph font. Clear its descent without changing w:spacing
    // (CT_Spacing, §17.3.1.33) or moving the next line.
    // w:textAlignment (CT_TextAlignment, §17.3.1.39) can lower the marker further.
    const markerDepth = firstLine
      ? (flow?.firstLineMarkerDescent ?? 0) + (line.markerDrop ?? 0)
      : 0;
    finalizeTopAndBottomClearance(
      markerDepth > 0 ? Math.max(contentHeight, line.baseline + markerDepth) : contentHeight
    );
    commitBreakClearance();
    if (empty && (wrapAnchorStarts.size > 0 || topAndBottomAnchorStarts.size > 0))
      clearEmptyParagraph(
        paragraphId,
        flow?.anchorOnlyParagraphWrapExclusion === true && ownAnchors.allFromParagraphTop
      );
    else if (firstLine && (empty || line.manualBreakAfter)) clearBlockedEmptyLine();
    // Mark wrap advances after merging, using the shape paint receives.
    coalesceIdeographicSpans(line);
    markPendingLineWrapAdvances(line);
    if (deletedRanges.length > 0) {
      const deleted = rangesWithin(deletedRanges, line.start, line.end);
      if (deleted.length > 0) line.deletedRanges = deleted;
    }
    const sites = changeSitesOn(line, line.spans, line.changeSites);
    if (sites.length > 0) line.changeSites = sites;
    recordWrapSegment();
    lines.push(line);
    closedLineExtent = closedLineExtent + line.height + (line.exclusionSkipBefore ?? 0);
    firstLineOpen = false;
    wordStartSpan = -1;
    wordStartWidth = 0;
    segmentRight = 0;
    pictureRunBand = undefined;
    underlinedObjectDescent = 0;
    loweredRunHeight = 0;
    line = emptyPendingLine(line.end, typography, flow?.spaceShrink);
    recordTopAndBottomAnchorsOnOpeningLine();
    applyTopAndBottomSkipIfNeeded();
  };

  /** Whether the last thing placed was a line break, so the paragraph ends on a fresh line. */
  let trailingLineBreak = false;
  /** Whether nothing but ignored page breaks precedes the word being placed on its line. */
  const wordOpensLine = (): boolean => {
    for (let index = 0; index < wordStartSpan; index += 1) {
      if (!pageBreaksIgnored || line.spans[index]!.text !== PAGE_BREAK_CHAR) return false;
    }
    return wordStartSpan >= 0;
  };
  /** Whether the pen snapped past a float after the word's last span, which splits the word. */
  const penLeftWord = (): boolean => {
    if (wordStartSpan < 0 || line.spans.length <= wordStartSpan) return false;
    lineAvailable();
    const last = line.spans[line.spans.length - 1]!;
    return lineOrigin() + line.width > last.box.x + last.box.width + 0.001;
  };
  const wordCarry: WordCarryContext = {
    line: () => line,
    measurer,
    pageBreaksIgnored,
    holdsContent,
    closeLine: () => closeLine(),
    ensurePlacementWidth: (width) => ensurePlacementWidth(width),
    tryAdvanceToNextPassage,
    lineAvailable,
    lineOrigin,
    applyNarrowWrapSkipIfNeeded,
    setProbeWidth: (width) => exclusionProbe.setWidth(width),
    besideFloat: () => activeExclusionZones().length > 0,
  };

  // A remainder re-broken after a clearing break (on a later page, say) opens clear as well.
  recordTopAndBottomAnchorsOnOpeningLine();
  const restartClear =
    startOffset > 0
      ? allPieces.find((p) => p.end === startOffset && p.breakClear)?.breakClear
      : undefined;
  if (restartClear) {
    // A remainder clears only floats its region's page publishes, and floats of other
    // paragraphs. A zone of its own rebuilt from the remainder's top (in a table cell) is not
    // where a float anchored earlier is; one anchored on this line moves with it, so clearing
    // it again on every region would leave the line no region to fit.
    const select = breakClearOnLine(restartClear);
    const placed = new Set(breakSpace.zones(flow?.pageExclusionZones ?? []));
    applyBreakClearance((zones) =>
      select(zones).filter((zone) => zone.anchorParagraphId !== paragraphId || placed.has(zone))
    );
  }
  const shrinkTail = spaceShrinkWordTail(pieces, measurer);
  for (let pieceIndex = 0; pieceIndex < pieces.length; pieceIndex += 1) {
    const piece = pieces[pieceIndex]!;
    if (piece.breakKind === 'column') {
      const opensParagraph: boolean = firstLineOpen && !line.spans.length && !line.drawings.length;
      const metrics = breakLineBox(line, measurer, piece.style, true);
      appendBreakSpan(line, piece, paragraphId, lineOrigin() + line.width, metrics.height);
      growLineMetrics(line, metrics);
      closeLine();
      lines[lines.length - 1]!.columnBreakAfter = true;
      firstLineOpen = opensParagraph;
      // Like a trailing hard break: the paragraph mark after it takes a line in the next column.
      trailingLineBreak = true;
      continue;
    }
    if (piece.unsupported || piece.equation || piece.ruby || piece.inlineDrawing)
      borders.beforeObject();
    if (piece.unsupported) {
      for (const row of componentRows(piece, measurer, lineAvailable())) {
        const unsupported = row.unsupported;
        const atomWidth = Math.min(unsupported.width, lineAvailable());
        if (unsupported.display === 'block' && holdsContent()) closeLine();
        if (holdsContent() && line.width + atomWidth > lineAvailable()) closeLine();
        exclusionProbe.setMetrics(
          { height: unsupported.height, baseline: row.baseline ?? unsupported.height },
          atomWidth
        );
        applyInlineObjectSkipIfNeeded(atomWidth, unsupported.height);
        if (!ensurePlacementWidth(atomWidth)) continue;
        appendUnsupportedContent(line, row, paragraphId, lineOrigin() + line.width, atomWidth);
        wordStartSpan = -1;
        lastEmitted = '';
        if (unsupported.display === 'block') closeLine();
      }
      continue;
    }
    if (piece.equation || piece.ruby) {
      const group = piece.ruby ? layoutRuby(piece.ruby, measurer) : equationLayoutOf(piece)!;
      const { box, baseline } = group.geometry;
      if (holdsContent() && line.width + box.width > lineAvailable()) closeLine();
      exclusionProbe.setMetrics({ height: box.height, baseline }, box.width);
      applyInlineObjectSkipIfNeeded(box.width, box.height);
      if (!ensurePlacementWidth(box.width)) continue;
      appendInlineGroup(line, piece, group, paragraphId, lineOrigin() + line.width);
      wordStartSpan = -1;
      lastEmitted = '';
      continue;
    }
    if (
      piece.projected &&
      !piece.inlineDrawing &&
      !piece.noteSeparator &&
      piece.text === '\uFFFC'
    ) {
      recordTopAndBottomAnchorLineTop(piece.start);
      // A pen move ends the word, as an inline object does: the gap is no part of either side.
      if (advance.place(piece, indentLeft + lineOffset(), lineAvailable))
        [wordStartSpan, lastEmitted] = [-1, ''];
      // A tracked anchored drawing leaves no span on its anchor line, so the line records the
      // attribution for the margin change bar. A drawing the display mode hides cues no bar.
      if (
        piece.anchoredAtom &&
        piece.revisions !== undefined &&
        revisionsVisible(piece.revisions, anchorDisplayMode, flow?.revisionAuthorFilter)
      ) {
        line.anchorRevisions = [...(line.anchorRevisions ?? []), ...piece.revisions];
      }
      // A resolved view keeps the picture as plain furniture; the line still records the site.
      if (piece.anchoredAtom && piece.changeSites) {
        line.changeSites = [...(line.changeSites ?? []), ...piece.changeSites];
      }
      line.end = piece.end;
      continue;
    }
    if (piece.inlineDrawing) {
      recordTopAndBottomAnchorLineTop(piece.start);
      const measure = measureInlineDrawing(piece.inlineDrawing.projection);
      const atomWidth = measure.totalWidth;
      // A picture that does not fit before a float resumes past it (probed at the line's own
      // metrics: the picture's would move its text), and the text before it stays put.
      let jumps = false;
      if (holdsContent() && line.width + atomWidth > lineAvailable()) {
        const settledWidth = line.width;
        jumps = tryAdvanceToNextPassage() && line.width + atomWidth <= lineAvailable() + 0.001;
        line.width = settledWidth;
        if (!jumps) closeLine();
      }
      // A horizontal rule spans the line wherever it sits, so floats beside it do not move it.
      const rule = !!piece.inlineDrawing.projection.horizontalRule;
      const runPositionPt = rule ? 0 : piece.style.baselineShiftPt;
      // Floats clear the picture at its run's `w:position` offset, not at its unmoved place.
      const extent = positionedDrawingExtent(measure.lineContribution, runPositionPt);
      exclusionProbe.setMetrics(extent, atomWidth, true);
      const jumpedLine = line;
      const placeWidth = besideFloatWidth(atomWidth, flow, holdsContent(), activeExclusionZones);
      if (!jumps && !rule) applyInlineObjectSkipIfNeeded(placeWidth, extent.height);
      if (!rule && !ensurePlacementWidth(placeWidth)) continue;
      if (jumps && line !== jumpedLine) {
        // Placement refused the jump at the picture's own height and closed the line.
        applyInlineObjectSkipIfNeeded(atomWidth, extent.height);
        if (!ensurePlacementWidth(atomWidth)) continue;
      }
      const { extentTopY } = growLineMetricsForDrawing(piece.style, measure, runPositionPt);
      const slotX = lineOrigin() + line.width;
      line.drawings.push(
        buildInlineDrawingRecord({
          input: piece.inlineDrawing,
          paragraphId,
          start: piece.start,
          slotX,
          y: extentTopY,
          baseline: line.baseline,
          runPositionPt,
          contentLeft: contentOriginX,
          contentRight: contentOriginX + rightEdge,
          ...(flow?.deferInlineDrawingHorizontalClip ? { deferHorizontalClip: true } : {}),
          ...(piece.revisions ? { revisions: piece.revisions } : {}),
          ...(piece.style.shaping ? { bidiShaping: piece.style.shaping } : {}),
          layoutTextboxStory: flow?.layoutTextboxStory,
          measurer,
        })
      );
      // A picture a resolved view kept has no span to carry its site; the line takes it.
      if (piece.changeSites) {
        line.changeSites = [...(line.changeSites ?? []), ...piece.changeSites];
      }
      line.width += atomWidth;
      line.end = piece.end;
      wordStartSpan = -1;
      lastEmitted = '';
      continue;
    }
    if (piece.text === PAGE_BREAK_CHAR) {
      // An isolated page break (w:br, CT_Br, §17.3.3.1) takes the paragraph mark's size
      // (CT_ParaRPr, §17.3.1.29), not the size of its own run (w:sz, §17.3.2.38).
      const isolated =
        allPieces.length === 1 && !pageBreaksIgnored && !flow?.pageBreakMarkOnNextPage;
      const breakStyle = isolated
        ? isolatedBreakStyle(paragraph, piece.style, emptyStyle)
        : piece.style;
      const breakMetrics = breakLineBox(line, measurer, breakStyle, true);
      appendBreakSpan(line, piece, paragraphId, lineOrigin() + line.width, breakMetrics.height);
      if (pageBreaksIgnored || pieces[pieceIndex + 1]?.breakKind === 'line') continue;
      growLineMetrics(line, breakMetrics);
      const slotLine: boolean = firstLineOpen;
      closeLine();
      const closed = lines[lines.length - 1]!;
      closed.pageBreakAfter = true;
      firstLineOpen = slotLine && holdsOnlyPageBreak(closed);
      // NOT `trailingLineBreak`: an empty remainder publishes no line on the page the break
      // opened, so the following block sits at its top (`paragraph-spacing-borders` and
      // `section-aware-pagination` pin it). A click beside the mark resolves BEFORE it.
      trailingLineBreak = flow?.pageBreakMarkOnNextPage === true;
      continue;
    }
    if (piece.text === '\n') {
      if (piece.breakKind === 'line') line.manualBreakAfter = true;
      // A hard break ends the line without ending the paragraph — and it OCCUPIES a model
      // offset. Emitting no span for it meant the text reconstructed from the records was
      // shorter than the model: Select All stopped short and left residue, a copied break
      // came back as a space, and Delete before a trailing break merged the next paragraph
      // instead of removing the break. A zero-width span keeps the two in step.
      // `w:br` (CT_Br, 17.3.3.1) adds no box after text or a picture (`breakLineBox`).
      growLineMetrics(line, breakLineBox(line, measurer, piece.style));
      const spanH = Math.min(measurer.lineMetrics(piece.style).height, line.height || Infinity);
      appendBreakSpan(line, piece, paragraphId, lineOrigin() + line.width, spanH);
      advance.growLineEnd(piece.style); // A field before the break moves it, as the mark.
      const cleared = piece.breakClear ? breakClearOnLine(piece.breakClear) : undefined;
      closeLine();
      if (cleared) applyBreakClearance(cleared);
      trailingLineBreak = true;
      continue;
    }
    trailingLineBreak = false;
    clearTopAndBottomAfterAnchor(piece.start);
    advancePastAnchorExclusionForPlacement(piece.start);
    // The face this piece MEASURES in. Spans keep `piece.style` — the run's real
    // resolution — plus the slot, and re-resolve through the same helper.
    const faceStyle = styleForFontSlot(piece.style, piece.fontSlot);
    // Layout-owned pieces get no ideographic boundaries: every span publishes the whole
    // piece range, so a per-ideograph split painted dozens of spans claiming one range. An
    // oversized result is cut once per line instead, and checks kinsoku by its own text,
    // because the paragraph table holds a field as one unit.
    const layoutOwned = isLayoutOwnedPiece(piece);
    const canChopWord = canChopPiece(piece) && !hangsWhole(piece); // Such a run hangs.
    const textBreaks = layoutOwned ? null : cjkBreaks;
    const textMetrics = (text: string) =>
      measurer.lineMetrics(faceStyle, lineBandText(piece, displayText(text, faceStyle)));
    let consumed = 0;
    const boundaries = cjkBreaks?.boundaries(piece) ?? wordBoundaries(piece.text, !layoutOwned);
    for (let boundaryIndex = 0; boundaryIndex < boundaries.length; boundaryIndex += 1) {
      const boundary = boundaries[boundaryIndex]!;
      const candidate = piece.text.slice(consumed, boundary);
      if (candidate.length === 0) continue;
      const metrics = textMetrics(candidate);
      const candidateMetrics = metrics;
      exclusionProbe.setMetrics(runLineBox(metrics, faceStyle));
      const spanRange = layoutOwned
        ? { paragraphId, start: piece.start, end: piece.end }
        : { paragraphId, start: piece.start + consumed, end: piece.start + boundary };
      hintedBullets?.hold(piece, candidate, faceStyle);
      if (candidate === '\t') {
        applyLeadingTabSkipIfNeeded(faceStyle);
        const plainTab =
          !paragraphRtl &&
          !piece.positionalTab &&
          (activeExclusionZones().length === 0 ||
            lineOrigin() + lineAvailable() >= contentOriginX + rightEdge - 0.5);
        const penBefore = lineOrigin() + line.width;
        const fresh = { x: contentOriginX + indentLeft, room: available - borders.trailing };
        // Read before `closeLine` resets the line (`TabContext.reopenedPastIndent`).
        const close = tabLineClose(tabStops, penBefore, rightEdge, {
          scope: replayScope,
          edgeStopKeepsTabs:
            flow?.edgeStopKeepsTrailingTabs === true &&
            flow?.cellAnchorScope?.inTableCell !== true &&
            line.drawings.at(-1)?.start !== spanRange.start - 1,
          plain: plainTab,
          lineFull: line.width >= lineAvailable(),
          contentFollows: contentFollows(pieceIndex, boundary),
          pair: tabPairAt(pieceIndex, boundary, fresh.x),
          behindPen: tabBehindPen(piece, penBefore, indentLeft, rightEdge, flow, paragraphRtl),
          unbounded: segmentRight === Number.POSITIVE_INFINITY,
          opensPast: tabOpensLineEdge(flow, rightEdge, tabLineNarrowed(activeExclusionZones())),
          originX: contentOriginX,
          segmentRight,
        });
        const reopens = holdsContent() && close.reopens;
        if (reopens) closeLine();
        // RTL stops use leading-edge coordinates before bidi placement and alignment.
        const leading = paragraphRtl ? rtlLeadingIndent : 0;
        const stopRight = paragraphRtl ? leading + available : rightEdge;
        const penX = () => lineOrigin() + line.width;
        const contextOnLine = () =>
          tabContextFor({
            pieces,
            pieceIndex,
            boundary,
            measurer,
            breaks: tabWordBreaks,
            flow,
            pageBreaksIgnored,
            positionalTab: piece.positionalTab,
            tabs: tabStops,
            indentLeft,
            rightEdge,
            stopRight,
            zonesActive: tabLineNarrowed(activeExclusionZones()),
            passageEnd: () => exclusionProbe.passageEnd(activeExclusionZones(), penX()),
            rtl: paragraphRtl,
            equationLayoutOf,
            reopenedPastIndent: reopens && close.pastIndent,
          });
        let tabContext = contextOnLine();
        const ordinaryTab = !paragraphRtl && !piece.positionalTab;
        let word: ReturnType<typeof tabContext.wordAfter> | undefined;
        const wordAfter = () => (word ??= tabContext.wordAfter());
        // A tab that opens a line beside a float stays with its word (`tabWordFitsBeside`).
        const clearTabWord = () => {
          if (!ordinaryTab || holdsContent() || !activeExclusionZones().length) return;
          const at = { origin: lineOrigin(), lead: lineOffset(), room: baseLineAvailable() };
          const moved = clearLineForTabWord(tabContext, wordAfter(), at, tabAllowsWordChop(piece), {
            pieces: opensFirstLine() ? pieces : null,
            tabBox: runLineBox(metrics, faceStyle),
            measurer,
            probe: exclusionProbe,
            skip: applyTabWordSkipIfNeeded,
          });
          if (moved) tabContext = contextOnLine();
        };
        const stopXAtPen = () => (paragraphRtl ? leading + lineOffset() + line.width : penX());
        const placeTab = () => tabPlacement(tabContext, penX(), stopXAtPen(), segmentRight);
        const placeOnNextLine = () => {
          closeLine();
          tabContext = contextOnLine();
          clearTabWord();
          return placeTab();
        };
        clearTabWord();
        let placed = placeTab();
        const pen = { x: penX(), stopX: stopXAtPen(), room: lineAvailable() - line.width };
        // Where a float takes the line end, only a word wider than a whole line moves its tab.
        if (
          ordinaryTab &&
          holdsContent() &&
          (plainTab || wordAfter().width > fresh.room) &&
          tabCarriesItsWord(tabContext, wordAfter(), placed, pen, {
            ...fresh,
            chopsWord: tabAllowsWordChop(piece),
          })
        )
          placed = placeOnNextLine();
        const zones = activeExclusionZones();
        if (
          holdsContent() &&
          placed.destination.alignment === 'left' &&
          tabLineNarrowed(zones) &&
          tabStopPastLastPassage(
            placed.width,
            penX(),
            zones,
            availableIntervals(zones),
            () => lineAvailable() - line.width
          )
        )
          placed = placeOnNextLine();
        const currentX = penX();
        if (
          ordinaryTab &&
          placed.destination.alignment !== 'left' &&
          !holdsContent() &&
          tabAllowsWordChop(piece) &&
          lineWhole()
        )
          placed = tabBeforeWideWord(placed, wordAfter, currentX, remainingLineWidth());
        const { destination, width } = placed;
        segmentRight = destination.segmentRight;
        exclusionProbe.extendTo(tabContext.passageStop);
        line.spans.push({
          range: spanRange,
          text: '\t',
          props: piece.props,
          style: piece.style,
          box: { x: currentX, y: 0, width, height: metrics.height },
          // The leader and alignment belong to the stop that was REACHED, so they are resolved
          // here with the destination rather than re-derived from the paragraph at paint
          // time — and the leader glyph is MEASURED here too, in this run's own face, because
          // paint has no measurer and a guessed advance cannot space the dots as typing would.
          ...tabStopSpanFields(destination, (glyph) => measurer.measure(glyph, piece.style)),
          ...(piece.link ? { link: piece.link } : {}),
          ...(layoutOwned && !piece.positionalTab ? { projected: true as const } : {}),
          ...(piece.noteNav ? { noteNav: piece.noteNav } : {}),
          ...paragraphSpanMetadata(piece),
        });
        line.width += width;
        growLineMetricsForText(line, metrics, '\t', faceStyle);
        line.end = layoutOwned ? piece.end : piece.start + boundary;
        // A tab lets the next word open a line. Clear the previous word so overflow
        // cannot carry it with the tab and replay the old advance from a new origin.
        lastEmitted = '\t';
        consumed = boundary;
        continue;
      }
      // Measured as DRAWN: `w:caps` changes the glyphs, so measuring the source text
      // would size the line for characters the reader never sees. Note marks may reserve
      // a wider measureText (eachPage) while painting the real digits.
      const cjkGap = candidateAutomaticGap(
        automaticSpacing && { line: () => line, lineOrigin, paragraphId, typography, measurer },
        piece,
        faceStyle,
        candidate,
        spanRange.start
      );
      const automaticGap = borders.gapBefore(cjkGap, piece.style, candidate, spanRange.start);
      const measureSource = piece.measureText ?? placeholderMeasureText(piece, candidate);
      let width = piece.noteSeparator
        ? Math.min(piece.noteSeparator === 'separator' ? 144 : lineAvailable(), lineAvailable())
        : piece.fieldAtom?.formControl?.kind === 'checkbox'
          ? legacyCheckboxAdvancePt(measurer, piece.style)
          : (piece.noteAdvancePt ??
            measurer.measure(displayText(measureSource, faceStyle), faceStyle));
      exclusionProbe.setWidth(width);
      // The anchor probe and placement use the same paragraph-wide break decision.
      const openDecision =
        piece.noteSeparator || line.spans.at(-1)?.noteSeparator
          ? 'opens'
          : fittedLineOpenDecision(piece, consumed, lastEmitted, candidate, cjkBreaks);
      const opensWord = openDecision === 'opens';
      if (opensWord) {
        wordStartSpan = line.spans.length;
        wordStartWidth = line.width;
        wordStartEnd = line.end;
        wordStartMetrics = { height: line.height, baseline: line.baseline };
        wordCutAfterTabs = false;
      }
      advancePastAnchorExclusionForPlacement(piece.start + consumed);
      applyNarrowWrapSkipIfNeeded(candidate, faceStyle);
      // A space belongs to a following protected group even across a source-run seam.
      const groupContinues = () =>
        protectedSeamAfter(cjkBreaks, pieces, pieceIndex, boundary, candidate);
      const protectedEnd =
        opticalParagraph && fitsPunctuation && groupContinues() && unwrapped?.() !== false;
      const endSpaces = endRoomAt(pieceIndex, boundary, candidate, lineAvailable());
      // A joined space (`joinedAt`) keeps its advance; in a group that opens its line it hangs.
      const joinedEnd = cjkBreaks?.joinedAt(piece, boundary) === true && !wordOpensLine();
      const heldEnd = markSpaces.held(piece, boundary) && !wordOpensLine(); // As a joined space.
      // Paragraph-end spaces that take room hang where a fresh line cannot hold them either.
      // Under character breaks every space is text (`breaksAtCharacters`).
      const keepsEnd =
        protectedEnd ||
        joinedEnd ||
        heldEnd ||
        keepsLineEndSpaces(piece) ||
        charactersBreak ||
        (endSpaces.takesRoom && line.width + width <= lineAvailable() + 0.001);
      const clipsWordEnd = !layoutOwned && piece.measureText === undefined && !keepsEnd;
      const naturalWidth = width;
      const ends = paragraphFinal(pieceIndex, boundary);
      const measureFace = (text: string) =>
        measurer.measure(displayText(text, faceStyle), faceStyle);
      // Against the line the word lands on: it may move before it is placed.
      const clipWordEndAtPen = () =>
        clipsWordEnd
          ? lineEndSpaces.clipWordEnd(
              candidate,
              naturalWidth,
              lineAvailable() - line.width - automaticGap(),
              measureFace,
              ends ? faceStyle.characterSpacingPt : 0
            )
          : undefined;
      let clippedWordEnd = clipWordEndAtPen();
      width = clippedWordEnd?.width ?? width;
      const hangsAtLineEnd = (text = candidate, textWidth = width) =>
        !markSpaces.clippedOn(line) &&
        lineEndMarksMayHang(typography, line.spans, measurer) &&
        canHangCjkPunctuation(text, piece, lineAvailable() - line.width, textWidth, measurer, {
          paragraphFinal: ends,
          policy: typography,
        });
      let hangs = hangsAtLineEnd();
      const applyOpticalFit =
        opticalCompression && fitsPunctuation
          ? () => {
              const fit = fitCjkOptically(
                line,
                pieceIndex,
                candidate,
                spanRange,
                width,
                lineOrigin() + line.width,
                // Reserve the source-owned advance before any optical line mutation.
                lineAvailable() - automaticGap(),
                // Spaces fit only inside a protected group; before a word that wraps they trail.
                !lineEndSpaces.isCollapsibleLineEndWhitespace(candidate) ||
                  (opensWord &&
                    contentFollows(pieceIndex, boundary) &&
                    spacesJoinProtectedGroup(cjkBreaks, pieces, pieceIndex, boundary)),
                unwrapped
              );
              if (fit) {
                width = fit.width;
                if (wordStartSpan >= 0 && fit.spanStarts) {
                  wordStartSpan = fit.spanStarts[wordStartSpan]!;
                  wordStartWidth =
                    wordStartSpan < line.spans.length
                      ? line.spans[wordStartSpan]!.box.x - lineOrigin()
                      : line.width;
                }
              }
              return fit;
            }
          : undefined;
      const opticalSourceLine = line;
      let opticalFit = applyOpticalFit?.();
      // A fit may compress the line so that its final mark hangs past the margin.
      if (opticalFit?.hangs) hangs = true;
      // Hang overflowing space runs on this line, preserving text/ranges and authored leading spaces.
      const lineEndWhitespace =
        !keepsEnd &&
        lineEndSpaces.isCollapsibleLineEndWhitespace(candidate) &&
        ((!contentFollows(pieceIndex, boundary) &&
          !(
            pageBreaksIgnored &&
            consumed === 0 &&
            lineEndSpaces.endsWordAcrossIgnoredBreaks(pieces, pieceIndex, candidate, lastEmitted)
          )) ||
          (!layoutOwned &&
            (holdsContent() || hangsWhole(piece)) &&
            line.width + width > lineAvailable() + OVERFLOW_TOLERANCE_PT));
      if (lineEndWhitespace && !lineEnd.wrapsSpace(pieceIndex, line, lineAvailable())) {
        width = Math.min(width, Math.max(0, lineAvailable() - line.width));
      }
      // A bearing shared across a line break is lost, so fit at the natural advance.
      const baseFitWidth = opticalFit ? width : (seamNaturalWidths.get(piece) ?? width);
      // An optical fit already holds the rest of its group, a cluster tail in the next run too.
      const followingCluster = opticalFit ? 0 : (clusterTail?.(pieceIndex, boundary) ?? 0);
      const fitWidth =
        baseFitWidth + followingCluster + automaticGap() + (lineEndWhitespace ? 0 : endSpaces.room);
      const room = lineAvailable();
      const pastMargin = lineEnd.crosses(pieceIndex, lineEndWhitespace, line, fitWidth, room);
      // A justified line shrinks its spaces for a word past the margin before its mark hangs.
      const shrinkMark =
        flow?.spaceShrink && !opticalFit && pastMargin
          ? spaceShrinkMarkAdvance(candidate, piece, measurer, typography, ends)
          : 0;
      let overflows =
        (!hangs || shrinkMark > 0) &&
        // A space after a word that borrowed inter-word space hangs on its line.
        !(lineEndWhitespace && flow?.spaceShrink) &&
        pastMargin;
      const followingWidth =
        overflows && flow?.spaceShrink ? shrinkTail(pieceIndex, boundary) : undefined;
      const shrinkFit =
        overflows &&
        flow?.spaceShrink !== undefined &&
        // A word split across runs still borrows from the span where the word began.
        (opensWord ||
          (wordStartSpan > 0 && continuesShrinkWord(openDecision, lastEmitted, candidate))) &&
        // Text after a right, center or decimal tab is placed against its stop, not justified.
        segmentRight === 0 &&
        // Rules with a floor keep natural spaces on a line with an inline object.
        (line.drawings.length === 0 || flow.spaceShrink.floor === undefined) &&
        !heldEnd &&
        !(flow.spaceShrink.everyAlignment && (line.compressesSpaces || joinedEnd)) &&
        (contentFollows(pieceIndex, boundary) || endsParagraph(pieceIndex, boundary)) &&
        spaceShrinkFit(
          line.spans,
          measurer,
          {
            // A form field placeholder is a word of zeros: it takes room and lends no space.
            text: placeholderMeasureText(piece, candidate),
            style: faceStyle,
            lineWidth: line.width + automaticGap(),
            available: lineAvailable(),
            wordStart: opensWord ? line.spans.length : wordStartSpan,
            wordStartWidth: opensWord ? line.width : wordStartWidth,
            wordEnds:
              followingWidth !== undefined ||
              endsParagraph(pieceIndex, boundary) ||
              wordEndsAt(pieces, pieceIndex, boundary, candidate, layoutOwned),
            followingWidth: followingWidth ?? 0,
            passageStart: probeX(lineOrigin() + line.width),
            hangingMarkAdvance: shrinkMark,
            objects: inlineObjectStarts(line.drawings),
          },
          flow.spaceShrink
        );
      // The spaces make room for the mark, or it hangs beside spaces at their floor.
      if (shrinkMark > 0 && overflows)
        if (shrinkFit) hangs = shrinkFit === 'hangs';
        else if (hangs) overflows = false;
      const borrowsSpace = shrinkFit !== false;
      // Leading tabs define the opening word's remaining measure. Chop the word
      // there instead of closing a line that contains only those tabs. A field result, which
      // keeps its words in one piece, divides at the margin when lines break at characters.
      const chopsAfterTabs =
        overflows &&
        canChopWord &&
        !paragraphRtl &&
        segmentRight === 0 &&
        wordFollowsOnlyTabs(line, wordStartSpan) &&
        lineWhole();
      if (chopsAfterTabs) wordCutAfterTabs = true;
      const chopsInPlace =
        chopsAfterTabs || (overflows && canChopWord && charactersBreak && layoutOwned);
      // An overflowing word hyphenates here, or on the next line before a cut at a character. Its
      // first part keeps the gap of a `w:bdr` (§17.3.2.4, `CT_Border`) or of automatic spacing.
      const hyphenates = (): boolean => {
        if (!flow?.hyphenation || layoutOwned) return false;
        const gap = automaticGap();
        const ink =
          clipsWordEnd && !opticalFit && lineEndSpaces.wordInkWidth(candidate, measureFace);
        const opened = opensWord || wordStartSpan < 0 ? undefined : openedWord();
        const width = (ink || baseFitWidth) + gap + borders.trailing;
        const at = { pieceIndex, consumed, boundary, opened, gap, width };
        const broken = words.hyphenate(wordCarry, at);
        if (broken === 'fits') overflows = false; // The word breaks in a later run.
        if (!broken || broken === 'fits') return false;
        openWordAt(broken.start);
        if (broken.placed > 0) lastEmitted = candidate.slice(0, broken.placed);
        consumed += broken.placed;
        if (consumed < boundary) boundaryIndex -= 1; // The rest is placed at the same boundary.
        return true;
      };
      const asks = overflows && !borrowsSpace && !segmentRight && (opensWord || !penLeftWord());
      if (asks && hyphenates()) continue;
      if (
        (!opensWord && penLeftWord()) ||
        (overflows && !borrowsSpace && holdsContent() && !chopsInPlace)
      ) {
        // Trailing spaces hang at a line end, so only the word's ink needs room where it goes.
        const inkWidth =
          clipsWordEnd && !opticalFit
            ? lineEndSpaces.wordInkWidth(candidate, measureFace)
            : undefined;
        const ink = inkWidth ?? baseFitWidth;
        const at = { pieceIndex, consumed, boundary, ink, natural: baseFitWidth };
        const placeWidth = () => words.movedWidth(wordCarry, at, wordOpensLine()) + automaticGap();
        if (protectsSeam(openDecision) && (wordStartSpan < 0 || wordOpensLine())) {
          // The group opens this line, so it is wider than the line: the chop below cuts it at
          // its last fitting character, a kinsoku seam too. A `forbidden` seam stays here.
        } else if (opensWord || wordStartSpan < 0) {
          if (tryAdvanceToNextPassage() && line.width + placeWidth() <= lineAvailable() + 0.001) {
            // carry on in the next horizontal passage on this line
          } else {
            closeLine();
            if (!ensurePlacementWidth(placeWidth())) continue;
            if (opensWord && hyphenates()) continue;
            openWordAt(wordStartOf(line));
          }
        } else {
          // Mid-word overflow: a run boundary is not a break opportunity, so the whole word
          // moves to where the same text in one run would go, unless an optional hyphen fits.
          openWordAt(
            carryWordAtOptionalHyphens(
              wordCarry,
              openedWord(),
              placeWidth(),
              overflows,
              OVERFLOW_TOLERANCE_PT
            )
          );
          if (overflows && hyphenates()) continue;
        }
        if (inkWidth !== undefined) {
          clippedWordEnd = clipWordEndAtPen();
          width = clippedWordEnd?.width ?? naturalWidth;
        }
      } else if (!holdsContent() && fitWidth > remainingLineWidth() + 0.001) {
        // The pen of an empty line may already stand in a later passage: the test above is
        // the room ahead of it, not the line's capacity from its origin.
        if (!ensurePlacementWidth(fitWidth)) continue;
      } else if (borrowsSpace) {
        line.borrowedSpace = true;
        if (flow?.spaceShrink) {
          const start = opensWord ? line.spans.length : wordStartSpan;
          const gained = compressLineSpaces(line, start, measurer, flow.spaceShrink);
          if (!opensWord) wordStartWidth += gained;
        }
        // Only this admission may compress the paragraph's last line when it is aligned.
        if (endsParagraph(pieceIndex, boundary)) line.spaceShrink = true;
      }
      // Overflow can close the previous line after the clearance check above.
      // Recheck the newly opened line before placing this candidate, including
      // floats that intersect its lower glyph band but not its top scanline.
      applyNarrowWrapSkipIfNeeded(candidate, faceStyle);
      // A protected group that moves must also fit against its destination line.
      if (!opticalFit && line !== opticalSourceLine) opticalFit = applyOpticalFit?.();
      if (opticalFit?.hangs || (line !== opticalSourceLine && hangsAtLineEnd())) hangs = true;
      // A word opening the line after a break at an optional hyphen no longer joins back
      // across it, so it is placed, and may be cut, at its unjoined width.
      const lineStartStyle =
        consumed === 0 && line.spans.length === 0 && !clippedWordEnd
          ? styleCutAtHyphen(piece.style, 'before')
          : null;
      if (lineStartStyle)
        width = measuredWidth(candidate, lineStartStyle, piece.fontSlot, measurer);
      let remaining = candidate;
      let remainingStart = piece.start + consumed;
      let remainingWidth = width;
      let remainingStyle = lineStartStyle ?? piece.style;
      if (
        canChopWord &&
        !hangs &&
        (!holdsContent() || (!opensWord && wordOpensLine()) || chopsInPlace) &&
        width + followingCluster + automaticGap() >
          remainingLineWidth() +
            OVERFLOW_TOLERANCE_PT +
            // The whole group is on the line once its last candidate arrives.
            (openDecision === 'kinsoku' && flow?.cjkPunctuationFit && !groupContinues()
              ? justifiedGroupGapSlack(line.spans, automaticGap())
              : 0)
      ) {
        // Only the cut word's first piece opens the line after a hyphen break.
        let opening = lineStartStyle;
        let cutAt = 0;
        const restOfWord = (from: number) =>
          measureWordAfterTab(pieces, pieceIndex, from, measurer, tabWordBreaks, pageBreaksIgnored);
        const prefixFace = () => (opening ? styleForFontSlot(opening, piece.fontSlot) : faceStyle);
        const chopped = chopOversizedWord(candidate, remainingStart, width, {
          // The automatic gap before the first fragment takes room on its line too.
          remainingLineWidth: () => remainingLineWidth() - automaticGap(),
          lineHasText: holdsContent,
          measureText: (text) => measurer.measure(displayText(text, prefixFace()), prefixFace()),
          appendPrefix: (prefix) => {
            const gap = automaticGap(prefix.text, prefix.modelStart);
            line.width += gap;
            const metrics = measurer.lineMetrics(faceStyle, displayText(prefix.text, faceStyle));
            line.spans.push(
              automaticTextSpan(
                piece,
                layoutOwned
                  ? spanRange
                  : {
                      paragraphId,
                      start: prefix.modelStart,
                      end: prefix.modelStart + prefix.text.length,
                    },
                prefix.text,
                opening ?? piece.style,
                lineOrigin() + line.width,
                prefix.width,
                metrics.height,
                gap,
                layoutOwned
              )
            );
            line.width += prefix.width;
            growLineMetricsForText(line, metrics, whiteSpaceTextOf(piece, prefix.text), faceStyle);
            line.end = layoutOwned ? piece.end : prefix.modelStart + prefix.text.length;
            cutAt = prefix.modelStart + prefix.text.length - piece.start;
            opening = null;
          },
          closeLine,
          // A line the cut closes ends inside the word, so the next line continues it.
          closeCutLine: () => {
            closeLine();
            // After leading tabs, the rest of the word takes a passage that holds it, or clears.
            if (wordCutAfterTabs && !lineWhole()) ensurePlacementWidth(restOfWord(cutAt).width);
            previousLineCut = true;
          },
          overflowTolerancePt: OVERFLOW_TOLERANCE_PT,
          onWidthComparison: numericTrace?.observe,
          followingWidth: followingCluster,
          reservedWidth: hintedBullets?.cut(piece, faceStyle),
          keepWithPrevious: openDecision === 'forbidden',
          // Kinsoku vetoes measured cuts: 天。地。人。 must not chop onto a leading 。.
          cutAllowedAt: textBreaks
            ? (_text, index) => textBreaks.cutAllowed(piece, consumed, index)
            : charactersBreak && layoutOwned
              ? characterCutAllowedAt(typography.kinsoku)
              : cjkChopCutAllowedAt,
          finalMarkHangs: hangsAtLineEnd,
          characterBreaks: charactersBreak && layoutOwned,
        });
        if (chopped.finalMarkHangs) hangs = true;
        remaining = chopped.text;
        remainingStart = chopped.modelStart;
        remainingWidth = chopped.width;
        remainingStyle = opening ?? piece.style;
        if (chopped.brokeLine) openWordAt(wordStartOf(line));
      }
      // The chop leaves its final protected group pending, including oversized groups
      // whose next run may start with another closing character or combining mark.
      if (remaining.length > 0) {
        const respaced = hintedBullets?.paint() && !opticalFit && remaining === candidate;
        if (respaced && clipsWordEnd && !lineStartStyle) {
          clippedWordEnd = clipWordEndAtPen();
          remainingWidth = clippedWordEnd?.width ?? naturalWidth;
        }
        // An uncut candidate asks the measurer the question it answered above.
        const metrics = remaining === candidate ? candidateMetrics : textMetrics(remaining);
        if (line.spans.length && line.end === remainingStart) {
          const prior = consumed ? lastEmitted : line.spans.at(-1)!;
          line.width += lineEndSpaces.pairKern(prior, remaining, faceStyle, measureFace, piece);
        }
        const gap = automaticGap(remaining, remainingStart);
        line.width += gap;
        const span: StyleSpanRecord = automaticTextSpan(
          piece,
          layoutOwned
            ? spanRange
            : { paragraphId, start: remainingStart, end: piece.start + boundary },
          remaining,
          remainingStyle,
          lineOrigin() + line.width,
          remainingWidth,
          metrics.height,
          gap,
          layoutOwned && !piece.positionalTab,
          lineEndWhitespace
        );
        rememberLineEndHang(line, span, piece, measurer, hangs, lineAvailable(), flow, typography);
        if (opticalFit) appendOpticalCjkCandidate(line.spans, span, opticalFit);
        else lineEndSpaces.appendWordEnd(line.spans, span, clippedWordEnd);
        line.width += remainingWidth;
        growLineMetricsForText(line, metrics, whiteSpaceTextOf(piece, remaining), faceStyle);
        line.end = layoutOwned ? piece.end : piece.start + boundary;
      }
      hintedBullets?.placed();
      const placedWidth = opticalFit ? Infinity : remainingWidth;
      markSpaces.placed(line, piece, boundary, remaining, placedWidth, measureFace);
      lastEmitted = candidate;
      consumed = boundary;
    }
  }
  // Retain the final line for the caret and paragraph mark; wraps do not inherit mark metrics.
  advance.growLineEnd(emptyStyle);
  if (line.spans.length > 0 || line.drawings.length > 0 || lines.length === 0 || trailingLineBreak)
    closeLine(true);
  // A shared punctuation bearing holds only on one line: retry with natural advances.
  const retry = lineLocalBearingRetry(lines, advances);
  const shifted = advanceFlow.advanceRebreakFlow(flow, lines, rawPieces);
  const breakAgain = (nextFlow: typeof flow, nextAdvances: LineLocalAdvances, cached: boolean) =>
    breakParagraph(
      paragraph,
      paragraphId,
      indentLeft,
      available,
      measurer,
      cached ? cache : undefined,
      cached ? cacheKey : null,
      inheritedRunProperties,
      tabStops,
      pageContext,
      cascadeRuns,
      nextFlow,
      nextAdvances
    );
  if (retry || shifted) return breakAgain(shifted ?? flow, retry ?? advances, true);
  const settled = ownZones
    ? rebreakForOwnWraps({
        lines,
        flow,
        anchors: ownAnchors,
        ownZones,
        zones: activeExclusionZones,
        column: breakSpace,
        lineSpacing,
        measurer,
        rebreak: (next) => breakAgain(advanceFlow.withFreshAdvancePasses(next), advances, false),
      })
    : null;
  if (!settled) claimTrailingChangeSites(lines);
  const result = settled ?? lines;
  if (!settled) numericTrace?.finish(result);
  storePendingLines(cache, cacheKey, result);
  return result;
}
