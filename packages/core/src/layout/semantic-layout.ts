import { sameBlockList, sectionPrepassInputsMatch } from './section-prepass-inputs.ts';
import { tableTextFrame } from './framed-table-float.ts';
import { createSharedFrameFlow } from './framed-table-flow.ts';
import { tableOpeningPage } from './table-opening-page.ts';
import { tryUpdateTableSessionSteps, reuseUnchangedLayout } from './table-text-session.ts';
import { carryLayoutReadCaches } from './layout-read-caches.ts';
import { resolveBodyRefFields } from './style-separator-ref.ts';
import { styleSeparatorToken } from './style-separator-group.ts';
import {
  bodyParagraphCacheKey,
  bodyParagraphOptionFlow,
  bodyParagraphPlacementFlow,
  bodyContentBounds,
  framedParagraphFlow,
} from './body-paragraph-flow.ts';
import { layoutWithCharacterHeadersSteps } from './character-header-layout.ts';
import { contextualParagraphSpacing, flowNeighbourBeside } from './contextual-paragraph-spacing.ts';
import { resolveParagraphFrame } from './paragraph-drop-cap.ts';
import { createLinePlacement } from './drawing-placement-exclusion.ts';
import { createParagraphDrawingWrap, type ParagraphBreakAt } from './paragraph-drawing-wrap.ts';
import { continuedPageZones, continuedWrapFlags } from './continued-page-zones.ts';
import { retainedFurnitureWrap } from './furniture-drawing-exclusion.ts';
import { tocIdSetsOf, tocIdsToken } from './toc-id-sets.ts';
import { createLiveExclusionZones } from './live-exclusion-zones.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import * as sectionPrep from './section-preparation.ts';
import { resolveListAutoSpacing } from './list-auto-spacing.ts';
import { emptyParagraphStyleFields, markStyleOf } from './empty-paragraph-style.ts';
import { frameOrigins, positionedFrameBottom } from './paragraph-frame.ts';
import { ParagraphFrameFlow } from './paragraph-frame-flow.ts';
// Semantic paragraph layout over the canonical tree (tasks 7.1, 7.3).
//
// Produces the revision-tagged records in `semantic-records.ts`: pages, paragraph fragments,
// lines and style spans, each carrying a stable source range. It reads the CANONICAL TREE
// and a measurement port, never the DOM and never ProseMirror.
//
// Lines that fit stay on the page. The remaining lines continue on the next page.
// Both fragments keep the same paragraph ID so selection treats them as one paragraph.

import type { OoxmlElement, OoxmlPart } from '@docx-editor.dev/core/store';
import { WML_MAIN_DOCUMENT_PART } from '../store/package/opc-names.ts';
import { summarizeFlushedPage } from './field-projection.ts';
import { publishSingleSectionLayout } from './single-section-publish.ts';
import { withCountedFurniture } from './furniture-page-count.ts';
import {
  aggregateParagraphTokensForTableBlock,
  framedTokenJoin,
  listTokenForTableBlock,
  paragraphLayoutKey,
  registerTableCellBreakKeys,
  createTableCellBreakKeyCollector,
  retainPassBreakKeys,
  withDrawingContext,
} from './layout-cache.ts';
import { pendingLineFlowExtentAtPlacement, type PendingLine } from './paragraph-flow.ts';
import { rememberSingleOwner } from './story-fragments.ts';
import { placeBodyLine } from './body-line-placement.ts';
import {
  DEFAULT_REVISION_DISPLAY_MODE,
  markRevisionFields,
  visibleParagraphMarkRevisionsOf,
} from './revision-projection.ts';
import {
  appliedSpaceBefore,
  paragraphBorderExtentPt,
  collapsedSpaceBefore,
} from './paragraph-style.ts';
import {
  adjustedBreakIndex,
  markJoinFlowKeys,
  paragraphKeeps,
  KEEP_BREAK_RETRY_ALLOWANCE,
} from './pagination-keeps.ts';
import { keepNextChains } from './pagination-keep-chains.ts';
import { positionedTableDeps } from './table-pinned-break.ts';
import {
  prepareParagraphBreakInputs,
  breakPreparedParagraphLazily,
  createParagraphBreakRetention,
} from './paragraph-break-request.ts';
import { resolveParagraphLayoutInputs } from './style-cascade.ts';
import { collapsingSpaceAfter, columnOpeningSpaceAfter } from './adjacent-paragraph-spacing.ts';
import {
  fillGroupJoins,
  paragraphBorderGroupKey,
  paragraphFillGroupKey,
} from './cell-border-groups.ts';
import { paragraphBoxOutdent } from './paragraph-indent.ts';
import {
  groupOpeningEdge,
  groupOpeningExtentPt,
  groupOpeningGapPt,
  paragraphFragmentBorders,
} from './paragraph-fragment-borders.ts';
import { heightForWrap, holdsOnlyPageBreak } from './pending-line.ts';
import {
  interimSectionAligner,
  publishLayoutPass,
  withLayoutDisplayMode,
} from './layout-pass-publish.ts';
import { createLeadingBreakGroups } from './leading-break-border-group.ts';
import { prepareLargeTableStructures, type TableAnchorFrames } from './semantic-table.ts';
import * as tableFloat from './table-float-position.ts';
import { paragraphOrderForWrap } from './paragraph-document-order.ts';
import * as tableWrap from './table-float-exclusion.ts';
import {
  bodyAnchorFrameBase,
  openingAbove,
  holdsDrawingIn,
  atKeptBreakY,
  holdsOnlyColumnBreak,
  opensWithPageBreak,
  gapAfterLeadingBreak,
  sectionMarkHoldsNothing,
  paragraphPaintsNothing,
  plainSpaceAfter,
} from './body-flow-helpers.ts';
import { shiftAnchoredDrawingY } from './drawing-overlap.ts';
import { createOwnAnchorPageFit, linesWithOwnAnchorNeeds } from './paragraph-own-anchors.ts';
import {
  collectAnchoredDrawings as collectAnchoredDrawingRecords,
  drawingSourceOrder,
} from './anchored-drawing-collect.ts';
import { keptFloatAnchor } from './balanced-float-anchors.ts';
import { createEarlierLinePush, ownTableStaysForAnchor } from './earlier-line-push.ts';
import { createRaisedPictureTables } from './raised-picture-tables.ts';
import { createStackPlacement } from './table-float-stack.ts';
import { isBareSectionMark, markCarriedAfter, tableClosedByMark } from './section-mark-break.ts';
import { sectionMarkFrameRules } from './section-mark-page-frame.ts';
import {
  createTableBorderOwnershipBudget,
  createTableVMergeResolveBudget,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import {
  paginateTableInFlowSteps,
  type TableFlowCursor,
  type TableFlowPlacementResult,
} from './table-flow-pagination.ts';
import { planTableRestartPass } from './table-restart-pass.ts';
import { tableKeepFlow } from './table-row-keeps.ts';
import * as terminalTables from './terminal-table-anchor.ts';
import { mergeBoundariesOf, remapMergedLines } from './merged-paragraph-ranges.ts';
import { resolvedParagraphMarkChangeSites } from './revision-formatting-projection.ts';
import { paragraphMergeGroupOf, storyBlocks } from './story-roots.ts';
import {
  clipInlineDrawingToBodyBand,
  columnPaperClip,
  anchoredDrawingAtomsInParagraph,
  pageClipRegion,
  shiftAnchoredDrawingRecords,
  type AnchoredDrawingRecord,
  type InlineDrawingRecord,
} from './drawing-layout.ts';
import {
  DrawingExclusionConvergenceError,
  exclusionLayoutToken,
  MAX_ANCHOR_PAGE_DEFERRALS,
  sortDrawingsForPaint,
  travellingTopAndBottomSkip,
  withAnchoredDrawingLayoutFallback,
  type ExclusionZone,
  MAX_DRAWING_EXCLUSION_REFLOW_PASSES,
} from './drawing-exclusion.ts';
import { bodyLineId } from './body-line-id.ts';
import { fragmentAnchorFrame, paragraphAnchorPublishers } from './anchor-frame-lines.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { drawingTokenForTableBlockMemo, withDrawingSourceOrder } from './inline-drawing-source.ts';
import { furnitureLayoutContext, remapPage } from './hf-layout.ts';
import type { BodyPageFieldContext } from './field-page-furniture.ts';
import { createSectionPageFurniture } from './section-page-furniture.ts';
import { createPageContentInsets } from './page-furniture-insets.ts';
import { convergenceTailShiftAllowed } from './page-reuse-guards.ts';
import { commonKeyPrefix, commonKeySuffix } from './flow-key-diff.ts';
import { createPreviousPassZones } from './previous-pass-zones.ts';
import { floatingBandSpaceAfter, ownTableKeepsTop } from './table-band-space-after.ts';
import { hostSheetGeometry } from './continued-sheet-geometry.ts';
import { TextTableCarry } from './table-text-carry.ts';
import { moveCoveredLines } from './table-covered-lines.ts';
import { documentOpeningCellParagraph } from './table-cell-terminator.ts';
import { layoutPassContextKey } from './layout-pass-context-key.ts';
import { controlsForPass } from './content-control-quiet-pass.ts';
import {
  DEFAULT_SECTION_PROPERTIES,
  enumerateDocumentSectionsFromBlocks,
  sectionsOfFirstBlocks,
  paragraphSectionNode,
  sectionCharacterGridPt,
  sectionLineGridPt,
} from './section-properties.ts';
import { opensBelowPinnedTables, pageBreakBeforeRules, pinnedToPage } from './page-break-before.ts';
import { characterGridCascade } from './character-grid-cascade.ts';
import { pageTopLine } from './suppress-top-spacing.ts';
import { geometryOnPage } from './page-geometry.ts';
import { geometryForLayout } from './page-margin-settings.ts';
import { markBodyOnlyPages, previousBodyLayout } from './previous-body-pages.ts';
import { columnBoxAt, columnSeparatorBoxes, resolveSectionColumns } from './section-columns.ts';
import {
  inheritNotesLayoutInput,
  layoutSemanticDocumentWithNotesSteps,
  noteRoundBlocks,
} from './note-pagination.ts';
import {
  closingSpaceAfterPt,
  droppableSpacingPt,
  keepNoteClosing,
  pageNoteFit,
} from './note-area-fit.ts';
import { blockPassProducer } from './pass-producer.ts';
import { documentProjectionOptions } from './document-property-context.ts';

import {
  DEFAULT_PAGE_GEOMETRY,
  type BlockFragmentRecord,
  type ParagraphFragmentRecord,
  type LayoutBox,
  type LineRecord,
  type PageRecord,
  type SemanticLayout,
} from './semantic-records.ts';
import { withResolvedListItems, sessionListItemSteps } from './list-resolve.ts';
import { withTrackedListNumbers } from './list-number-changes.ts';
import { relabelListMarkers } from './list-marker-reuse.ts';
import { firstLineSlotToken, openingLineBoxToken, withOpeningBox } from './opening-line-box.ts';
import { limitBodyBlocks } from './body-block-limit.ts';
import { forgetOpeningPageRefs, checkOpeningRefs } from './field-pageref-opening.ts';
import { refTokenForTableBlock } from './field-ref.ts';
import {
  createListFirstLineMetrics,
  listMarkerAlignShift,
  listMarkerLineOffset,
  markerLineStart,
  publishListMarker,
} from './list-marker.ts';
import { FlowCheckpointOwner, flowCheckpointsMatch } from './flow-checkpoint.ts';
import { sessionLayoutOptions } from './session-layout-options.ts';
import { sectionReserveResume } from './note-reserve-resume.ts';
import {
  holdsStoppedPass,
  rejoinLimit,
  rejoinStoppedPass,
  sectionPageStop,
  stoppedFlowKeys,
} from './note-round-page-stop.ts';
import {
  convergedCheckpoints,
  nextParityDependent,
  type FlowCheckpoint,
} from './layout-session.ts';
import { furnitureForSection, layoutMultiSectionDocumentSteps } from './multi-section-layout.ts';
import { hostedStoryFlowDeps, layoutTextboxStory } from './textbox-story-layout.ts';
import { inlineDrawingFlow } from './inline-textbox-flow.ts';
import { convergeExclusionLayout } from './exclusion-layout-steps.ts';
import { withTablePageProgress } from './interim-layout.ts';
import { withAlignedProgress, withInterimLayout, withRelabeledProgress } from './interim-layout.ts';
import { layoutWithFurnitureRetry } from './furniture-retry-layout.ts';
import {
  drainLayoutSteps,
  stepsInFieldScope,
  withFieldScope,
  type LayoutSteps,
} from './layout-steps.ts';
import { preparedBlocks, preparedKeyScope } from './prepared-block-memo.ts';
import { sameTableLead, tableTopLeads } from './cell-edge-neighbours.ts';
import { resolveSectionEdges, sectionNeighboursOf } from './section-edge-neighbours.ts';
import { tableOpening } from './table-opening.ts';
import type { BlockLayoutResult } from './column-balance-layout.ts';
import type { BlockLayoutOptions, SemanticLayoutOptions } from './semantic-layout-options.ts';
import type { PreparedBlock, SectionPrepass } from './section-prepass-types.ts';
import { sectionFlowKeys } from './section-flow-keys.ts';

/**
 * Lay one story part out into pages.
 *
 * The engine's layout entry point. Walks body, header, footer and note roots, flattens block
 * SDTs, paginates tables with header-row repeats and vertical merges, and resolves every
 * paragraph through the style cascade.
 *
 * Incremental when given a {@link LayoutSession}: per-block cache keys plus flow checkpoints mean
 * a pass that changes nothing returns the previous pages by identity.
 */
export function layoutSemanticDocument(
  part: OoxmlPart,
  revision: number,
  options: SemanticLayoutOptions
): SemanticLayout {
  return withFieldScope(options, () =>
    drainLayoutSteps(layoutSemanticDocumentSteps(part, revision, options))
  );
}

/**
 * Runs {@link layoutSemanticDocument} in steps so the host can yield to input.
 * @internal
 */
export function layoutSemanticDocumentSteps(
  part: OoxmlPart,
  revision: number,
  options: SemanticLayoutOptions
): LayoutSteps<SemanticLayout> {
  const opts = sessionLayoutOptions(options);
  return stepsInFieldScope(options, layoutInModeSteps(part, revision, opts));
}

function* layoutInModeSteps(
  part: OoxmlPart,
  revision: number,
  options: SemanticLayoutOptions
): LayoutSteps<SemanticLayout> {
  // ONE revision projection for both. Section block ranges index this exact list; using a
  // different display mode or author predicate maps filtered blocks to the wrong geometry.
  const displayMode = options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const authorFilter = options.revisionAuthorFilter;
  const { blocks, all: allBlocks } = limitBodyBlocks(
    storyBlocks(part, displayMode, authorFilter, options.styleCascade, options.numberingIndex),
    options
  );
  // A prefix that cuts nothing IS the document: its page fields and footnote search are final.
  if (options.bodyBlockLimit !== undefined && blocks.length === allBlocks.length)
    options = { ...options, bodyBlockLimit: undefined };
  const allSections = enumerateDocumentSectionsFromBlocks(part, allBlocks).sections;
  const sections = sectionsOfFirstBlocks(allSections, blocks.length);
  if (blocks.length >= 512) yield;
  const projection = documentProjectionOptions(part, options, displayMode);
  // Full-body list resolve so counters continue across sections and table cells.
  const drawingOptions = withDrawingSourceOrder(withOpeningBox(projection, part, allBlocks), part);
  if (blocks.length >= 512) yield;
  const optionsWithLists = withTrackedListNumbers(
    options.session
      ? yield* sessionListItemSteps(drawingOptions, allBlocks, options.session)
      : withResolvedListItems(drawingOptions, allBlocks),
    drawingOptions,
    { part, displayMode, authorFilter, blocks: allBlocks, session: options.session }
  );

  // Resolve REF targets across the whole body, including targets beyond the opening cut.
  // Share the bookmark and numbering context with sections and notes. It is null without REF.
  // NOTEREF uses the same section bounds and note properties as attachNotesToLayout.
  if (blocks.length >= 512) yield;
  const refFields = resolveBodyRefFields(part, allBlocks, allSections, optionsWithLists);
  const optionsForBody = refFields === null ? optionsWithLists : { ...optionsWithLists, refFields };
  const check = checkOpeningRefs(part, revision, options, refFields, layoutSemanticDocumentSteps);
  if (check) yield* check;

  function* runBodySteps(opts: SemanticLayoutOptions): LayoutSteps<SemanticLayout> {
    const [roundBlocks, roundSections] = noteRoundBlocks(part, blocks, sections, opts);
    if (sections.length > 1) {
      // Each section already marks its pages. Keep that guarantee on the combined body list.
      const body = yield* withRelabeledProgress(
        layoutMultiSectionDocumentSteps(
          roundBlocks,
          roundSections,
          revision,
          opts,
          layoutBlocksWithGeometrySteps,
          allBlocks
        ),
        optionsWithLists.listItems,
        options.measurer
      );
      markBodyOnlyPages(body.pages);
      return body;
    }

    const section = roundSections[0];
    const furniture = furnitureForSection(opts, 0, roundSections.length) ?? opts.furniture;
    const geometry =
      opts.geometry ??
      (section ? geometryForLayout(section.properties, opts, furniture) : DEFAULT_PAGE_GEOMETRY);
    const sectionNumbering = section?.properties.pageNumbering;
    const interim = {
      revision,
      numbering: sectionNumbering,
      listItems: optionsWithLists.listItems,
    };
    const laid = yield* withInterimLayout(
      layoutBlocksWithGeometrySteps(roundBlocks, revision, {
        ...opts,
        geometry,
        furniture,
        furniturePageNumberStart: sectionNumbering?.start ?? 1,
        paragraphLineUnitPt: sectionLineGridPt(section?.properties),
        characterGridPt: sectionCharacterGridPt(section?.properties),
        // A cut leaves out the block after the prefix, not its style (§17.3.1.9).
        sectionNeighbours: sectionNeighboursOf(allBlocks, roundSections, 0, roundBlocks.length, 0),
        sectionColumns: section?.properties.columns ?? DEFAULT_SECTION_PROPERTIES.columns,
        ...(section?.properties.pageBorders
          ? { sectionPageBorders: section.properties.pageBorders }
          : {}),
        ...(sectionNumbering?.fmt ? { bodyPageNumberFormat: sectionNumbering.fmt } : {}),
      }),
      { ...interim, measurer: options.measurer }
    );
    return publishSingleSectionLayout(laid, sectionNumbering, opts);
  }
  const finish = (layout: SemanticLayout): SemanticLayout => {
    let projected = withLayoutDisplayMode(layout, displayMode);
    // Reused records keep the labels they were laid out with; renumbered ones get theirs here.
    // A sliced open's prefix passes only append blocks, which renumber nothing before them.
    if (options.session && options.bodyBlockLimit === undefined) {
      forgetOpeningPageRefs(options.session);
      projected = relabelListMarkers(projected, optionsWithLists.listItems, options.measurer);
    }
    const pass = publishLayoutPass(projected, part, controls, allBlocks, sections, blocks);
    carryLayoutReadCaches(layout, pass.published, pass.retained);
    if (options.session) options.session.previous = pass.retained;
    return pass.published;
  };

  if (!options.notes && options.session) {
    options.session.notes = null;
    options.session.notePageBottomReserves = null;
  }
  // Notes inherit the body's projector seams and document properties (link, field link, doc
  // props) unless the notes input pinned its own — see `inheritNotesLayoutInput`. The REF
  // context rides along the same way: the note flow folds each paragraph's resolved values
  // into its break key and the notes-pass fingerprint folds the values token, so a
  // renumbering edit repaints the notes that cite the renumbered target.
  const notesInput =
    options.notes &&
    inheritNotesLayoutInput(options.notes, refFields ? { ...options, refFields } : options);
  const controls = controlsForPass(part, options);
  const run = (opts: SemanticLayoutOptions): LayoutSteps<SemanticLayout> =>
    notesInput
      ? layoutSemanticDocumentWithNotesSteps(part, sections, opts, notesInput, runBodySteps, blocks)
      : runBodySteps(opts);
  const steps = layoutWithCharacterHeadersSteps(part, optionsForBody, (opts) =>
    sections.length > 1
      ? run(opts)
      : withCountedFurniture(opts, furnitureForSection(opts, 0, 1) ?? opts.furniture, run)
  );
  const aligner = interimSectionAligner(part, controls.token, sections, blocks);
  return finish(yield* withAlignedProgress(steps, aligner));
}

function* layoutBlocksPass(
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions
): LayoutSteps<BlockLayoutResult> {
  const geometry = options.geometry;
  const keyScope = preparedKeyScope(options.cache);
  const keyFor = options.cache?.keyFor?.bind(options.cache) ?? paragraphLayoutKey;
  const contentWidthForReflow = geometry.width - geometry.margin.left - geometry.margin.right;
  const columns = resolveSectionColumns(
    options.sectionColumns ?? DEFAULT_SECTION_PROPERTIES.columns,
    contentWidthForReflow
  );
  // Drawings, frames and floating tables reflow under the zones they produce; that loop
  // lays the blocks out again, so it owns the result when it applies.
  const exclusions = yield* convergeExclusionLayout(
    bodies,
    revision,
    options,
    columns,
    contentWidthForReflow,
    layoutBlocksWithGeometrySteps
  );
  if (exclusions) return exclusions;

  const { measurer, cache, listItems, refFields, defaultTabStopPt } = options;
  const styleCascade = characterGridCascade(options.styleCascade, options.characterGridPt);
  const displayMode = options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE;
  const authorFilter = options.revisionAuthorFilter;
  const showsMarkup = displayMode === 'all-markup';
  const tocIds = tocIdSetsOf(options);
  /** `''` for a part with no TOC, which skips the per-block verdict scan entirely. */
  const tocToken = tocIdsToken(tocIds);
  const producer = blockPassProducer(options, styleCascade);

  // Prepass and incremental keys use the first region. Placement re-prepares a block when it
  // enters an unequal-width later column; multi-column passes conservatively skip resume.
  const contentWidth = columns.widths[0]!;
  const keptTables = tableKeepFlow(options, contentWidth, styleCascade);

  // PAGE FURNITURE. A header taller than the top-margin remainder pushes that page's content
  // area down, by the variant the page itself shows (`page-furniture-insets.ts`).
  const furniture = options.furniture;
  const headerDistance = geometry.headerDistance ?? 36;
  const footerDistance = geometry.footerDistance ?? 36;
  const pageBottomReserves = options.pageBottomReserves;
  const session = options.session;
  const lineCounterStart = options.lineCounterStart ?? 0;
  // Physical sheet position remains separate from displayed header/footer numbering.
  const pageIndexStart = options.pageIndexStart ?? 0;
  const furniturePageNumberStart = options.furniturePageNumberStart ?? pageIndexStart + 1;
  const hostNumber = options.continuedPageFurniture?.pageFieldSource?.pageNumber;
  const furnitureContext =
    furnitureLayoutContext(furniture, headerDistance, footerDistance, options.titlePageIndex) +
    (furniture?.evenAndOddHeaders || geometry.evenPageMargin
      ? `|fp:${furniturePageNumberStart & 1}${hostNumber === undefined ? '' : hostNumber & 1}`
      : '');
  const geometryAt = (i: number) =>
    geometryOnPage(geometry, (i ? undefined : hostNumber) ?? furniturePageNumberStart + i);
  const flowStartY = options.flowStartY ?? 0;
  const spaceBeforeCarry = options.spaceBeforeCarry ?? 0;
  const insetsFor = createPageContentInsets({
    ...(furniture ? { furniture } : {}),
    pageHeight: geometry.height,
    marginTop: geometry.margin.top,
    marginBottom: geometry.margin.bottom,
    headerDistance,
    footerDistance,
    pageIndexStart,
    pageNumberStart: furniturePageNumberStart,
    ...(options.continuedPageInsets ? { continuedPageInsets: options.continuedPageInsets } : {}),
    ...(options.titlePageIndex ? { titlePageIndex: options.titlePageIndex } : {}),
  });
  /**
   * What the body flow measures a page-field placeholder against.
   *
   * The section's `w:pgNumType/@w:fmt` rides along as the format a PAGE field without
   * switches renders in. A section is one format, so this is fixed for the pass.
   */
  const bodyPageFieldContext: BodyPageFieldContext = Object.freeze(
    options.bodyPageNumberFormat !== undefined ? { format: options.bodyPageNumberFormat } : {}
  );
  const leadingBreakGroups = createLeadingBreakGroups(options, bodyPageFieldContext);

  const columnRegionBottom = options.columnRegionBottom;
  const columnRegionPage = options.columnRegionPage ?? 0;
  const continuedInsets = options.continuedPageInsets;
  // Local page 0 of a continued section IS the host sheet: its text wraps around the host's
  // header and footer drawings (never this section's) and the floats earlier sections left.
  const continuedZones =
    continuedInsets && options.continuedPageFurniture
      ? continuedPageZones(
          options.continuedPageFurniture,
          continuedInsets,
          geometryAt(0).margin.left,
          contentWidthForReflow,
          {
            omitHiddenFurniture: options.yieldHiddenFurnitureZones,
            drawingLayout: options.inlineDrawingLayout,
          }
        )
      : undefined;
  const contextFor = layoutPassContextKey({
    geometry,
    flowStartY,
    spaceBeforeCarry,
    continuedInsets,
    continuedZones: continuedZones ? exclusionLayoutToken(continuedZones) : '',
    furnitureContext,
    columns,
    columnRegionBottom,
    columnRegionPage,
    sectionPageBorders: options.sectionPageBorders,
    sectionMarkCollapses: options.sectionMarkCollapses,
  });
  // Only the reserve entries THIS pass can read belong in its context key.
  const reserveResume = sectionReserveResume(
    session,
    contextFor,
    pageBottomReserves,
    pageIndexStart,
    options.pageBottomReservesFollowFlow === true
  );
  const context = reserveResume.context;
  const startPageParity = pageIndexStart & 1;
  /** Set when this pass reads page parity: an inside or outside anchor, or mirrored sides. */
  let usedPageParity = geometry.evenPageMargin !== undefined;
  const collectingCellBreakKeys = createTableCellBreakKeyCollector();
  const markPageParityRead = (): void => {
    usedPageParity = true;
  };

  const pages: PageRecord[] = [];
  // Built HERE, above the unchanged-pass early return below, not beside the flow that uses it.
  // `overflowShellAt` is handed to the notes pass by that return; a closure over a `const`
  // declared after it would stay in its temporal dead zone, as the rest never runs there.
  const sectionFurniture = createSectionPageFurniture({
    ...(furniture ? { furniture } : {}),
    geometry,
    headerDistance,
    footerDistance,
    pageIndexStart,
    pageNumberStart: furniturePageNumberStart,
    hostPageNumber: hostNumber,
    ...(options.titlePageIndex ? { titlePageIndex: options.titlePageIndex } : {}),
    contentWidth: contentWidthForReflow,
    insetsFor,
    completedPages: pages,
    ...(options.sectionPageBorders ? { pageBorders: options.sectionPageBorders } : {}),
  });
  const { pageBox, overflowShellAt, furnitureZonesFor, pageShell } = sectionFurniture;

  const { furnitureHasWrap, furnitureHoldsTables, admission } = continuedWrapFlags(
    retainedFurnitureWrap(furniture, options.yieldHiddenFurnitureZones, furnitureZonesFor),
    continuedZones
  );
  const liveZones = createLiveExclusionZones(options, columns, contentWidthForReflow, bodies);
  const previousPassZones = createPreviousPassZones(
    options,
    continuedZones,
    furnitureHoldsTables,
    furnitureZonesFor
  );
  const pageExclusionZones = (): readonly ExclusionZone[] =>
    liveZones.zones(pages, pendingAnchoredDrawings, previousPassZones(pages.length));

  /**
   * Available body height on the page currently being filled (`pages.length`).
   *
   * A balance-search limit binds the selected page only: content pushed past it lands on a
   * full-height overflow page, so a block taller than the limit still terminates, and the
   * search reads an increased page count as "does not fit".
   */
  const contentHeightOf = (reservedPt: number, index = pages.length): number => {
    const base = Math.max(1, insetsFor(index).height - reservedPt);
    return columnRegionBottom !== undefined && index === columnRegionPage
      ? Math.max(1, Math.min(base, columnRegionBottom))
      : base;
  };
  const contentHeight = (index = pages.length): number =>
    // Reserves are keyed by DOCUMENT page index (computeFootnoteReserves); this pass fills
    // the document page at `pageIndexStart + index`. A continuous section's local page 0
    // IS the previous section's last sheet: both passes read the same document slot, so
    // every flow sharing the sheet stops above the same note area.
    contentHeightOf(reserveResume.reserveAt(index) ?? 0, index);
  const noteReserveHere = () => reserveResume.reserveAt(pages.length);
  /** The same band with the footnote reserve ignored — the table paginator's recovery. */
  const unreservedContentHeight = (): number => contentHeightOf(0);

  // Prepass: everything needed to KEY a paragraph, before any of them is placed. Resuming
  // means knowing where the first change is, and that cannot be discovered while walking.
  //
  // Memoized on NODE IDENTITY: a paragraph the commit did not touch is the same object, and
  // its properties, indents and key derive from nothing but the node, the available width
  // and the producer. Recomputing the key — a serialization of the paragraph's subtree —
  // for every paragraph on every pass made the prepass, not placement, the cost of an
  // incremental layout: a one-character edit re-keyed the entire document.
  // Constant per pass. `withDrawingContext` folds it into EVERY per-block drawing token
  // and into the prepass epoch below, so key namespacing and memo validity can never
  // disagree about which context minted a key — including a caller that supplies tokens
  // while toggling the context, which a fallback-only namespace could not separate.
  const hasInlineDrawingContext = options.inlineDrawingLayout !== undefined;
  // Body textbox stories flow without a page-field context: a PAGE field inside a body text
  // box contributes only its cached result, like a direct body field.
  const layoutTextboxStoryForBody = (
    projection: import('../store/package/drawing-projection.ts').DrawingProjection
  ) =>
    layoutTextboxStory(projection, {
      measurer,
      producer,
      cache,
      styleCascade: options.styleCascade,
      ...(defaultTabStopPt !== undefined ? { defaultTabStopPt } : {}),
      compatibilityMode: options.compatibilityMode,
      maxUnwrappedBoxWidthPt: contentWidthForReflow,
      ...(displayMode ? { displayMode } : {}),
      ...(authorFilter ? { revisionAuthorFilter: authorFilter } : {}),
      ...(options.documentProperties ? { documentProperties: options.documentProperties } : {}),
      ...(options.projectLink ? { projectLink: options.projectLink } : {}),
      ...(options.projectFieldLink ? { projectFieldLink: options.projectFieldLink } : {}),
      showFieldCodes: options.showFieldCodes,
      ...(options.numberingIndex ? { numberingIndex: options.numberingIndex } : {}),
      inlineDrawingLayout: options.inlineDrawingLayout,
      drawingTokenForParagraph: options.drawingTokenForParagraph,
      projectionTokenForParagraph: options.projectionTokenForParagraph,
      projectionTokenForTable: options.projectionTokenForTable,
    });
  // ONE capability for every hosted-story fold of this flow. The prepass block fold and
  // the cell lane below therefore cannot drift to different numbering inputs, and a future
  // lane cannot publish hosted stories without carrying the invalidation provider too.
  const hostedStory = hasInlineDrawingContext
    ? hostedStoryFlowDeps(
        layoutTextboxStoryForBody,
        options.numberingIndex,
        options.styleCascade,
        displayMode,
        authorFilter
      )
    : undefined;
  const marksPageBreak = options.sectionMarkCollapses !== true;
  const prepareBlock = (block: OoxmlElement, availableWidth: number): PreparedBlock => {
    // The RAW token, compared by the memo below so a table's kilobyte aggregate keeps its
    // identity fast path; the context joins only when a key is actually built. `||`, not
    // `??`, matching the cell lane: a per-paragraph callback answering `''` falls through
    // to the document-wide token.
    const paragraphDrawingToken =
      block.kind === 'paragraph'
        ? styleSeparatorToken(block, options.drawingTokenForParagraph) ||
          options.drawingLayoutToken ||
          ''
        : block.kind === 'table' && options.drawingTokenForParagraph
          ? drawingTokenForTableBlockMemo(
              block,
              options.drawingLayoutEpoch,
              options.drawingTokenForParagraph
            ) ||
            options.drawingLayoutToken ||
            ''
          : options.drawingLayoutToken || '';
    const projectionToken = `${
      block.kind === 'paragraph'
        ? styleSeparatorToken(block, options.projectionTokenForParagraph)
        : block.kind === 'table' && options.projectionTokenForParagraph
          ? (options.projectionTokenForTable?.(block) ??
            aggregateParagraphTokensForTableBlock(block, options.projectionTokenForParagraph))
          : ''
    }|${options.paragraphLineUnitPt ?? '-'}`;
    // A TABLE'S LIST STATE IS ITS CELLS'. `listItems` is keyed by PARAGRAPH, and a numbered
    // list that continues inside a table cell has its markers there — so reading the table's
    // own id gave an empty token, and a renumbering that left the table's flow key untouched
    // reused the cell markers verbatim. The drawing token aggregates for the same reason.
    // The list state of any text-box story this block hosts, for the same reason: its markers
    // come from `numbering.xml`, and a numbering edit moves nothing else in this block's key.
    const hostedListToken = styleSeparatorToken(block, hostedStory?.hostedListTokenForParagraph);
    // Length-framed pair: both sides embed file-influenced marker text (and the table
    // aggregate itself contains NULs), so no separator join stays injective.
    const ownToken =
      block.kind === 'table'
        ? listTokenForTableBlock(block, listItems, options.styleCascade)
        : firstLineSlotToken(listItems?.get(block.id), options.openingLineBox, block.id);
    const listToken =
      ownToken === '' && hostedListToken === '' ? '' : framedTokenJoin([ownToken, hostedListToken]);
    // The RESOLVED VALUES this block's REF fields paint. The block's own subtree is identical
    // after a renumbering edit elsewhere, so only this token can invalidate its memo and key.
    const refToken =
      refFields === undefined
        ? ''
        : block.kind === 'table'
          ? refTokenForTableBlock(block, refFields)
          : styleSeparatorToken(block, (member) => refFields.tokenForParagraph(member.id));
    const frameMode = options.disabledParagraphFrameIds?.has(block.id)
      ? 'off'
      : columns.count === 1
        ? 'body'
        : 'page';
    const memo = preparedBlocks.get(block);
    if (
      memo &&
      memo.keyScope === keyScope &&
      memo.contentWidth === availableWidth &&
      memo.frameMode === frameMode &&
      memo.marksPageBreak === marksPageBreak &&
      memo.producer === producer &&
      memo.drawingToken === paragraphDrawingToken &&
      memo.projectionToken === projectionToken &&
      memo.listToken === listToken &&
      memo.refToken === refToken &&
      memo.drawingContext === hasInlineDrawingContext
    ) {
      return memo.entry;
    }
    const keyedDrawingToken = withDrawingContext(paragraphDrawingToken, hasInlineDrawingContext);
    let entry: PreparedBlock;
    if (block.kind === 'table') {
      // Include cell and hosted-story list tokens to invalidate keys after renumbering.
      entry = {
        kind: 'table',
        table: block,
        opening: tableOpening(block, options),
        key: keyFor({
          paragraph: block,
          properties: [
            ...(listToken ? [{ localName: 'list', attributes: { token: listToken } }] : []),
            ...(refToken ? [{ localName: 'refFields', attributes: { token: refToken } }] : []),
          ],
          width: availableWidth,
          producer,
          drawingToken: keyedDrawingToken,
          projectionToken,
        }),
      };
    } else {
      const listItem = listItems?.get(block.id);
      let preparedParagraph = resolveParagraphLayoutInputs(
        block,
        availableWidth,
        styleCascade,
        listItem,
        undefined,
        false,
        options.paragraphLineUnitPt
      );
      const frame =
        frameMode !== 'off'
          ? resolveParagraphFrame(
              block,
              preparedParagraph,
              measurer,
              styleCascade,
              options.inlineDrawingLayout,
              options.compatibilityMode,
              frameMode === 'page'
            )
          : undefined;
      if (frame)
        preparedParagraph = resolveParagraphLayoutInputs(
          block,
          frame.width,
          styleCascade,
          listItem,
          undefined,
          false,
          options.paragraphLineUnitPt
        );
      const {
        props,
        indent,
        available,
        alignment,
        spacing,
        lineSpacing,
        contextualSpacing,
        styleId,
        outlineLevel,
        inheritedRunProperties,
        markRunProperties,
      } = preparedParagraph;
      // ECMA-376 Part 1 §17.6.18 w:sectPr (CT_SectPr), §17.3.1.24 w:pBdr (CT_PBdr)
      // and §17.3.1.31 w:shd (CT_Shd). A bare mark has no paragraph border. When a
      // continuous section follows (§17.6.22 w:type, CT_SectType), its line can retain shading.
      const bareMark = !listItem && isBareSectionMark(block);
      const borders = bareMark ? {} : preparedParagraph.borders;
      const shading = bareMark && marksPageBreak ? undefined : preparedParagraph.shading;
      const { tabStops, properties: breakProperties } = prepareParagraphBreakInputs(
        preparedParagraph,
        defaultTabStopPt,
        { listToken: listItem ? ownToken : ownToken || undefined, hostedListToken, refToken }
      );
      entry = {
        kind: 'paragraph',
        ...(frame ? { frame } : {}),
        paragraph: block,
        props,
        indent,
        available,
        alignment,
        spacing,
        lineSpacing,
        contextualSpacing,
        styleId,
        outlineLevel,
        borders,
        // The box's own INSETS, not its resolved edges. `available` is
        // `contentWidth - indent.left - indent.right`, so keying on `indent.left + available`
        // folded the CONTENT WIDTH into the group's identity — and a multi-column section
        // prepares the prepass at column 0's width while placing each block at the width of
        // the column it lands in. With unequal columns those two never agreed, so grouping
        // collapsed outside column 0 and every paragraph there drew its own box. Which
        // column a paragraph lands in is a layout outcome; the group is an authored
        // relationship between neighbours, and only the authored insets may decide it.
        borderGroupKey: paragraphBorderGroupKey({ borders, indent, props }),
        shading,
        fillGroupKey: paragraphFillGroupKey({ shading, borders, indent, props }),
        inheritedRunProperties,
        markRunProperties,
        tabStops,
        keeps: paragraphKeeps(props),
        ...(listItem ? { listItem } : {}),
        key: keyFor({
          paragraph: block,
          properties: breakProperties,
          width: available,
          producer,
          drawingToken: keyedDrawingToken,
          projectionToken,
        }),
      };
    }
    preparedBlocks.set(block, {
      keyScope,
      contentWidth: availableWidth,
      frameMode,
      marksPageBreak,
      producer,
      drawingToken: paragraphDrawingToken,
      projectionToken,
      listToken,
      refToken,
      drawingContext: hasInlineDrawingContext,
      entry,
    });
    return entry;
  };
  const { framePolicy, drawingEpoch, projectionEpoch } = sectionPrep.prepassEpochs(
    options,
    columns.count,
    hasInlineDrawingContext
  );
  const prepassMemo = session?.prepass as SectionPrepass | null | undefined;
  const prepassInputs = {
    keyScope,
    framePolicy,
    drawingEpoch,
    projectionEpoch,
    producer,
    contentWidth,
    styleCascade,
    numberingIndex: options.numberingIndex,
    tocToken,
    refToken: refFields?.valuesToken ?? '',
    openingLineBoxToken: openingLineBoxToken(options.openingLineBox),
  };
  const prepassNonListInputsValid = sectionPrepassInputsMatch(prepassMemo, prepassInputs);
  // A list toggle leaves other tables valid. Their keys and cached cells check list tokens.
  const numberingBefore = prepassMemo?.numberingIndex;
  const autofitInputsEqual =
    prepassNonListInputsValid ||
    sectionPrepassInputsMatch(prepassMemo, { ...prepassInputs, numberingIndex: numberingBefore });
  const prepassInputsValid = prepassNonListInputsValid && prepassMemo.listItems === listItems;
  const edges = resolveSectionEdges(bodies[0], options, prepassMemo?.edges);
  const prepassValid =
    prepassInputsValid && prepassMemo.edges === edges && sameBlockList(prepassMemo.bodies, bodies);
  if (!prepassValid)
    yield* prepareLargeTableStructures(
      bodies,
      contentWidth,
      styleCascade,
      displayMode,
      authorFilter,
      options.compatibilityMode
    );
  const prepass: SectionPrepass = prepassValid ? prepassMemo : yield* buildSectionPrepass();
  function* buildSectionPrepass(): LayoutSteps<SectionPrepass> {
    // Frame admission can change during wrap probes without moving resource epochs.
    const unframed = columns.count === 1 && !options.disabledParagraphFrameIds;
    const reusable = prepassInputsValid && unframed ? prepassMemo : null;
    // Only the list map moved: a paragraph keeps its entry while its own list item is the same.
    const listMoved = !reusable && prepassNonListInputsValid && unframed ? prepassMemo : null;
    const orderSource = reusable ?? (autofitInputsEqual ? prepassMemo : null);
    const prepared = resolveListAutoSpacing(
      yield* sectionPrep.prepareSectionBlockSteps(
        bodies,
        reusable ?? listMoved,
        (block) => prepareBlock(block, contentWidth),
        listMoved
          ? (block) =>
              block.kind === 'paragraph' &&
              listMoved.listItems?.get(block.id) === listItems?.get(block.id)
          : undefined
      ),
      options.paragraphLineUnitPt,
      styleCascade,
      unframed,
      edges
    );
    if (prepared.length >= 512) yield;
    const keys = prepared.map((entry) => entry.key);
    const { positioned, terminalTextTables } = terminalTables.sectionTableAnchors(
      prepared,
      contentWidth,
      styleCascade,
      displayMode,
      authorFilter,
      options.compatibilityMode
    );
    // The flow keys and what they read: keep flags, marker texts, and the interned keys.
    if (prepared.length >= 512) yield;
    const flowFolds = sectionFlowKeys({
      prepared,
      keys,
      positioned,
      terminalTextTables,
      styleCascade,
      edges,
      listItems,
      tocToken,
      tocIds,
      leadingBreakFlowKeys: leadingBreakGroups.flowKeys,
      keptTables,
      flowKeyIntern: prepassMemo?.flowKeyIntern,
    });

    return {
      ...prepassInputs,
      positioned,
      bodies,
      edges,
      listItems,
      drawingEpoch: drawingEpoch ?? '',
      projectionEpoch: projectionEpoch ?? '',
      prepared,
      keys,
      paragraphDocumentOrder: sectionPrep.paragraphOrderMemo(orderSource, bodies),
      ...flowFolds,
      terminalTextTables,
    };
  }
  if (session && drawingEpoch !== null && projectionEpoch !== null && !prepassValid) {
    session.prepass = prepass;
  }
  if (!prepassValid && bodies.length >= 512) yield;
  const { prepared, keys, keepsNext, terminalTextTables } = prepass;
  const paragraphDocumentOrder = paragraphOrderForWrap(
    options.wrapOrder ?? prepass.paragraphDocumentOrder,
    options.wrapOrder?.blocks ?? prepared,
    contentWidth,
    styleCascade,
    displayMode,
    authorFilter,
    options.compatibilityMode
  );
  const flowKeys = markJoinFlowKeys(prepass.flowKeys, options.markJoinsBreakSheet === true);
  const { positionedTables, positionedTablePolicy } = prepass.positioned;
  /** Retain the whole document's live keys — block keys plus recorded table-cell keys. */
  const publishRetainedKeys = (): void =>
    retainPassBreakKeys(cache, options.retainKeys, keys, () =>
      prepared.flatMap((entry) => (entry.kind === 'table' ? [entry.table] : []))
    );
  const previous = previousBodyLayout(session?.previous ?? null);
  // A geometry or producer change invalidates every checkpoint, because it moves every
  // break; resuming from one would place new content against a stale flow. A parity flip
  // only matters when the previous pass actually read parity (even/odd headers or an
  // inside/outside-anchored drawing).
  const comparable =
    previous !== null &&
    session !== undefined &&
    (session.context === context || reserveResume.moved !== undefined) &&
    session.producer === producer &&
    (!session.parityDependent || session.startPageParity === startPageParity);
  const resumable = columns.count === 1 && comparable;
  const pageStop = sectionPageStop(
    options,
    pageIndexStart,
    columns.count,
    positionedTables.length > 0 || terminalTextTables !== undefined
  );

  const keyPrefix = comparable ? commonKeyPrefix(flowKeys, session.keys) : 0;
  /** The first paragraph whose layout inputs differ from the previous pass. */
  const firstChanged = comparable ? reserveResume.resumeLimit(session.checkpoints, keyPrefix) : 0;
  const rejoinBefore = pageStop === undefined ? 0 : rejoinLimit(session, keyPrefix);
  // How many trailing paragraphs are unchanged: where the flow may reconverge. Content after an
  // edit is reused only if it is the same AND lands in the same place; this bounds the first half.
  const commonSuffix = resumable ? commonKeySuffix(flowKeys, session.keys, firstChanged) : 0;

  // NOTHING CHANGED. Every key matches and the document is the same length, so the previous
  // layout still describes it exactly — re-placing it would allocate a second set of
  // identical records and destroy the identity a consumer uses to skip repainting.
  if (comparable && firstChanged === prepared.length && prepared.length === session.keys.length) {
    const unchanged = reuseUnchangedLayout(session, revision, lineCounterStart);
    session.startPageParity = startPageParity;
    publishRetainedKeys();
    return { ...unchanged, overflowShellAt };
  }
  const positionedFlow = tableFloat.positionedTableFlow(positionedTables, flowKeys);
  const positionedByTable = new Map(positionedTables.map((anchor) => [anchor.table.id, anchor]));
  const earlierLinePush = createEarlierLinePush(paragraphDocumentOrder);
  let pageFragments: BlockFragmentRecord[] = [];
  let columnIndex = 0;
  let regionFragmentStart = 0;
  const columnLeft = (): number => columns.lefts[columnIndex]!;
  const columnWidth = (): number => columns.widths[columnIndex]!;
  const anchorFrames = (): TableAnchorFrames => ({
    text: { left: columnLeft(), width: columnWidth() },
    margin: { left: 0, width: contentWidthForReflow },
    page: { left: -geometryAt(pages.length).margin.left, width: geometry.width },
  });
  const regionHasFragments = (): boolean =>
    tableFloat.hasFlowFragments(pageFragments, regionFragmentStart);
  let pendingAnchoredDrawings: AnchoredDrawingRecord[] = [];
  let deferredAnchoredDrawings: AnchoredDrawingRecord[] = [];
  const anchorPageDeferCounts = new Map<string, number>();
  const pendingFloatIds = new Set<string>();
  const floatSignals: tableFloat.PositionedTableAnchorSignal[] = [];
  const noteFit = pageNoteFit(
    options.compatibilityMode,
    () => previousPassZones(pages.length),
    pendingFloatIds,
    floatSignals
  );
  // Adjacent tables with the same position stack (`table-float-stack.ts`).
  const stacks = createStackPlacement(positionedTables, {
    fragments: () => pageFragments,
    cursorY: () => cursorY,
    pushOf: (anchorId, order) => earlierLinePush.of(pages.length, flowColumnIndex, anchorId, order),
  });
  // A table stays when its band pushes its own anchor on, with its frame's paragraphs.
  const ownTableStays = (anchorId: string, extent: number): boolean =>
    sharedFrames.leavesAfterPush(anchorId, () =>
      ownTableStaysForAnchor(pageExclusionZones(), anchorId, {
        column: columns.count > 1 ? flowColumnIndex : undefined,
        keepWhole: tableDeps.styleCascade?.doNotBreakWrappedTables === true,
        pushed: earlierLinePush.of(pages.length, flowColumnIndex, anchorId),
        positionedTables,
        cursorY,
        extent,
        bottom: contentHeight(),
      })
    );
  /** Records that `anchorId` reached `anchorY` on the page being filled. */
  // `cursorY` is declared below, so it is read in the body and not in a parameter default.
  const noteAnchor = (anchorId: string, anchorY?: number): void =>
    positionedFlow.note(
      floatSignals,
      anchorId,
      flowColumnIndex,
      pageFragments.length,
      anchorY ?? cursorY
    );
  // Pass-local: the shared flow token prevents checkpoint resume inside this group.
  const terminalTextTableIds = new Set<string>();
  // A continuous section resumes below earlier content. Keep the previous paragraph's
  // space after and suppress space before only at a page top.
  const paragraphFrames = new ParagraphFrameFlow(options.compatibilityMode);
  const sharedFrames = createSharedFrameFlow({
    positionedTables,
    prepared,
    pendingTables: pendingFloatIds,
    pendingParagraphs: () => paragraphFrames.checkpoint(),
    publish: (anchorId) => publishParagraphFrames(anchorId, cursorY, [], cursorY),
  });
  let cursorY = flowStartY;
  // A continuous section can open its column region below content already on the sheet.
  let columnRegionTop = flowStartY;
  let flowColumnIndex = 0;
  let lineCounter = lineCounterStart;
  let previousSpaceAfter = spaceBeforeCarry;
  /** Whether a trailing page break kept the section mark on its sheet (`markJoinsBreakSheet`). */
  let markOnBreakSheet = false;
  const sectionMarkIndex = prepared.length - 1 - (options.trailingHostFloats ?? 0);
  const checkpoints: FlowCheckpoint[] = [];
  const textCarry = new TextTableCarry({
    fragments: () => pageFragments,
    setFragments: (next) => void (pageFragments = next),
    column: () => ({ left: columnLeft(), width: columnWidth() }),
    enabled: styleCascade?.textBesideBrokenFloatingTable === true,
    applies: () => columns.count === 1 && !(continuedInsets && pages.length === 0),
  });
  const raisedPictures = createRaisedPictureTables(
    options,
    prepared,
    columns.count,
    () => pages.length
  );
  const checkpointOwner = new FlowCheckpointOwner({
    textCarry,
    raisedPictures,
    lineMoves: earlierLinePush.moves,
    paragraphFrames,
    positionedFlow,
    pendingFloatIds,
    floatSignals,
    anchorPageDeferCounts,
  });
  const checkpointNow = (): FlowCheckpoint =>
    checkpointOwner.capture({
      pageCount: pages.length,
      pageFragments,
      pendingAnchoredDrawings,
      deferredAnchoredDrawings,
      cursorY,
      lineCounter,
      previousSpaceAfter,
      flowColumnIndex,
      markOnBreakSheet,
    });
  let startIndex = 0;
  let placed = 0;
  let reusedPages = 0;
  let firstParagraphOfSection = flowStartY === 0;

  // RESUME. The checkpoint before the first changed paragraph describes a flow the new
  // document still agrees with, so the pages completed by then are carried over by
  // REFERENCE — unchanged pages keep their identity, which is what lets a consumer skip
  // repainting them. The restored line counter is the checkpoint's own, not moved by a change
  // of `lineCounterStart`: body line ids are paragraph-local, and the counter only carries a
  // line total to the next section's start.
  const restoreFlow = (checkpoint: FlowCheckpoint): void => {
    ({
      pageFragments,
      pendingAnchoredDrawings,
      deferredAnchoredDrawings,
      cursorY,
      flowColumnIndex,
      lineCounter,
      previousSpaceAfter,
      markOnBreakSheet,
    } = checkpointOwner.restore(checkpoint));
    columnIndex = flowColumnIndex;
    // One column: the region opens at the flow start on the first page and at the top after.
    [columnRegionTop, regionFragmentStart] = [checkpoint.pageCount === 0 ? flowStartY : 0, 0];
    firstParagraphOfSection = checkpoint === session!.checkpoints[0] && flowStartY === 0;
  };
  const resumeFrom = (checkpoint: FlowCheckpoint): void => {
    pages.length = 0;
    pages.push(...previous!.pages.slice(0, checkpoint.pageCount));
    reusedPages = pages.length;
    restoreFlow(checkpoint);
  };
  if (resumable && firstChanged > 0 && firstChanged < session.checkpoints.length) {
    resumeFrom(session.checkpoints[firstChanged]!);
    startIndex = firstChanged;
    checkpoints.push(...session.checkpoints.slice(0, firstChanged));
  }

  const columnCount = columns.count;
  const anchorColumnBox = (box: LayoutBox) =>
    columnBoxAt(columns, flowColumnIndex, contentWidth, box);

  const anchorFrameBase = () =>
    bodyAnchorFrameBase({
      pageNumber: pageIndexStart + pages.length + 1,
      onPageParityRead: markPageParityRead,
      // A continued section's first sheet keeps the host's bottom margin (17.6.11, 17.6.22).
      geometry: hostSheetGeometry(
        geometryAt(pages.length),
        pages.length === 0 ? continuedInsets : undefined
      ),
      insets: insetsFor(pages.length),
      contentWidth,
      contentHeight: contentHeight(),
      ownerPartName: options.inlineDrawingLayout?.ownerPartName ?? WML_MAIN_DOCUMENT_PART,
      compatibilityMode: options.compatibilityMode,
    });

  const pageContentClip = (): LayoutBox => pageClipRegion(anchorFrameBase());
  const lineAnchorsBeforeBandPush = hasCompatibilityRule(
    options.compatibilityMode,
    'lineAnchorsBeforeBandPush'
  );
  const anchorScope = {
    drawingLayout: options.inlineDrawingLayout,
    displayMode,
    revisionAuthorFilter: authorFilter,
    layoutTextboxStory: hostedStory?.layoutTextboxStoryFor,
  };

  const sourceOrderOf = drawingSourceOrder(options.inlineDrawingLayout, options.drawingSourceOrder);

  const collectAnchoredDrawings = (drawings: readonly AnchoredDrawingRecord[]): void =>
    collectAnchoredDrawingRecords(
      drawings,
      {
        pending: pendingAnchoredDrawings,
        deferred: deferredAnchoredDrawings,
        deferCounts: anchorPageDeferCounts,
      },
      sourceOrderOf,
      options.inlineDrawingLayout ? anchorFrameBase : undefined
    );
  const { publishPictures, publishFramePictures } = paragraphAnchorPublishers(
    prepared,
    anchorScope,
    anchorFrameBase,
    pageContentClip,
    measurer,
    sourceOrderOf,
    collectAnchoredDrawings
  );

  const { publishParagraphFrames, anchorZones } = paragraphFrames.placement({
    origins: (y: number, anchorTop?: number) =>
      frameOrigins(
        pageIndexStart + pages.length + 1,
        geometryAt(pages.length),
        insetsFor(pages.length).top,
        { x: columnLeft(), y, width: columnWidth(), height: contentHeight() - y },
        anchorTop
      ),
    columnIndex: () => flowColumnIndex,
    onPageParityRead: markPageParityRead,
    anchorPictures: publishFramePictures,
    publishFragment: (fragment) => pageFragments.push(fragment),
  });

  const carryDeferredToNextPage = (): void => {
    if (deferredAnchoredDrawings.length === 0) return;
    const carried = deferredAnchoredDrawings.map((drawing) =>
      shiftAnchoredDrawingY(drawing, cursorY - drawing.y)
    );
    deferredAnchoredDrawings = [];
    collectAnchoredDrawings(carried);
  };

  let publishPositionedTablesForPage = (): void => undefined;
  const flushPage = (): void => {
    publishPositionedTablesForPage();
    sharedFrames.place(pageFragments, tableDeps.onAnchorShift);
    const { usedBottom, hasBodyPageFields } = summarizeFlushedPage(pageFragments, columnRegionTop);
    // Header and footer furniture and page borders come with the shell (`pageShell`).
    pages.push({
      ...pageShell(pages.length),
      fragments: pageFragments,
      hasBodyPageFields,
      ...(columns.separator
        ? { columnSeparators: columnSeparatorBoxes(columns, columnRegionTop, usedBottom) }
        : {}),
      ...(pendingAnchoredDrawings.length > 0
        ? { anchoredDrawings: sortDrawingsForPaint(pendingAnchoredDrawings) }
        : {}),
    });
    pageFragments = textCarry.nextPage();
    pendingAnchoredDrawings = [];
    cursorY = 0;
    columnIndex = 0;
    flowColumnIndex = 0;
    columnRegionTop = 0;
    regionFragmentStart = 0;
  };

  const advanceColumn = (): void => {
    if (columnIndex + 1 < columns.count) {
      columnIndex += 1;
      [flowColumnIndex, cursorY, previousSpaceAfter] = [columnIndex, columnRegionTop, 0];
      regionFragmentStart = pageFragments.length;
      return;
    }
    flushPage();
    carryDeferredToNextPage();
  };

  // Share counters/cache with body flow; budget border ownership and vMerge once per pass.
  const tableDeps: TableFlowDeps = {
    paragraphLineUnitPt: options.paragraphLineUnitPt,
    ...positionedTableDeps(positionedTables, positionedTablePolicy),
    measurer,
    cache,
    producer,
    // Per table node, so retention can name cell entries of tables a resumed pass never places.
    onCellBreakKey: collectingCellBreakKeys.add,
    nextLineId: (paragraphId, start, lineIndex, occurrence) => {
      lineCounter += 1;
      return bodyLineId(paragraphId, start, lineIndex, occurrence);
    },
    // A repeated header keeps its section-local occurrence when a section moves.
    pageOccurrenceKey: () => String(pages.length),
    tableProbeFrame: () => `${pages.length}:${flowColumnIndex}:${contentHeight()}`,
    styleCascade,
    // The document's first paragraph keeps its end mark (`cellHidesEndMark`).
    documentFirstParagraphId:
      pageIndexStart === 0 && flowStartY === 0
        ? documentOpeningCellParagraph(bodies[0])
        : undefined,
    tableTopLeads: tableTopLeads(prepared, styleCascade, edges),
    listItems,
    ...(defaultTabStopPt !== undefined ? { defaultTabStopPt } : {}),
    compatibilityMode: options.compatibilityMode,
    ...(options.projectLink ? { projectLink: options.projectLink } : {}),
    ...(options.projectFieldLink ? { projectFieldLink: options.projectFieldLink } : {}),
    showFieldCodes: options.showFieldCodes,
    fieldCodeRanges: options.fieldCodeRanges,
    tocLinkStyleRanges: options.tocLinkStyleRanges,
    ...(options.documentProperties ? { documentProperties: options.documentProperties } : {}),
    // Body flow: page fields in table cells paint a placeholder for document finalize to fill.
    bodyPageFields: bodyPageFieldContext,
    ...(refFields ? { refFields } : {}),
    ...(options.noteMarks ? { noteMarks: options.noteMarks } : {}),
    // `!== undefined`, matching how every key lane derives the context bit, so the cell
    // lane's namespace can never disagree with the body's about whether a context exists.
    ...(options.inlineDrawingLayout !== undefined
      ? { inlineDrawingLayout: options.inlineDrawingLayout }
      : {}),
    ...(options.drawingTokenForParagraph
      ? { drawingTokenForParagraph: options.drawingTokenForParagraph }
      : options.drawingLayoutToken
        ? { drawingLayoutToken: options.drawingLayoutToken }
        : {}),
    ...(options.projectionTokenForParagraph
      ? { projectionTokenForParagraph: options.projectionTokenForParagraph }
      : {}),
    ...(options.inlineDrawingLayout
      ? {
          anchorFrameBase,
          pageContentClip,
          hostedStory,
          publishAnchoredDrawings: collectAnchoredDrawings,
          collectAnchoredDrawings,
          columnBoxForParagraph: anchorColumnBox,
          onAnchorShift: (paragraphId, dy) =>
            shiftAnchoredDrawingRecords(pendingAnchoredDrawings, paragraphId, dy),
          onAnchorRepublish: (paragraphId, drawings) => {
            for (let index = pendingAnchoredDrawings.length - 1; index >= 0; index -= 1) {
              if (pendingAnchoredDrawings[index]!.anchorParagraphId === paragraphId) {
                pendingAnchoredDrawings.splice(index, 1);
              }
            }
            pendingAnchoredDrawings.push(...drawings);
          },
        }
      : {}),
    ...(options.inlineDrawingLayout || furnitureHasWrap
      ? { pageExclusionZones, paragraphOrderIndex: (id: string) => paragraphDocumentOrder.get(id) }
      : {}),
    raisedPictures: raisedPictures.hook,
    borderOwnershipBudget: createTableBorderOwnershipBudget(),
    vMergeResolveBudget: createTableVMergeResolveBudget(),
    displayMode,
    ...(authorFilter ? { revisionAuthorFilter: authorFilter } : {}),
  };

  // Returns the other pages as they were, so never when a page's reserve moved.
  const tablePagesKept =
    resumable &&
    !holdsStoppedPass(session) &&
    reserveResume.moved === undefined &&
    !furnitureHasWrap &&
    // Live zones too: a pass that finds any collects them, and the next pass is not eligible.
    !options.drawingExclusionZonesByPage?.size;
  const tableUpdate = yield* tryUpdateTableSessionSteps({
    session,
    previous: prepassMemo,
    prepass,
    inputsEqual: prepassInputsValid,
    rowInputsEqual: autofitInputsEqual,
    widthInputsEqual: prepassNonListInputsValid,
    eligible: tablePagesKept,
    flowKeys,
    canRestore: !pageBottomReserves?.size && previous === session?.previous,
    firstChanged,
    commonSuffix,
    deps: tableDeps,
    pageBand: contentHeight,
    pageIndexStart,
    revision,
    lineCounterStart,
  });
  if (tableUpdate) {
    if (session && previous?.pages.length !== tableUpdate.pages.length)
      reserveResume.publish(session, tableUpdate.pages.length);
    publishRetainedKeys();
    return { ...tableUpdate, overflowShellAt };
  }
  // A changed table restarts at a page its edit left standing (`table-page-restart.ts`).
  // The restart proves the kept pages from the table's structure rows, which hold none of
  // the pass inputs outside the tree: drawing resources, projections, field references,
  // styles, and width. A pass that moved one of those (a picture that finished decoding)
  // must not keep pages laid out with the old value.
  const restart =
    tablePagesKept && positionedTables.length === 0 && prepassNonListInputsValid
      ? planTableRestartPass({
          prepared,
          index: firstChanged,
          checkpoints: session.checkpoints,
          pages: previous!.pages,
          pageIndexStart,
          width: columnWidth(),
          deps: tableDeps,
          previous: prepassMemo?.prepared[firstChanged],
          sameLead: sameTableLead(prepassMemo, prepass, firstChanged),
          keys: collectingCellBreakKeys,
          resumeFrom,
          columnCount: columns.count,
          placed: () => ([previousSpaceAfter, firstParagraphOfSection] = [0, false]),
        })
      : null;
  if (restart) startIndex = firstChanged;

  type PreparedParagraph = Extract<PreparedBlock, { kind: 'paragraph' }>;

  const firstLineSlotOf = createListFirstLineMetrics(listItems, measurer, options.openingLineBox);

  const { rememberBreakKey, releasePlacedBreaks } = createParagraphBreakRetention(cache, options);

  const paragraphDrawingWrap = createParagraphDrawingWrap({
    moves: earlierLinePush.moves,
    compatibilityMode: options.compatibilityMode,
    displayMode,
    revisionAuthorFilter: authorFilter,
    seedForwardOnly: (options.drawingExclusionPass ?? 0) < 0,
    // A keepNext lookahead breaks paragraphs where they do not stay, so one keepNext paragraph
    // turns off zone moves for the whole flow.
    followingTops: keepsNext.some(Boolean) ? undefined : options.followingAnchorTops,
    raisedTablePush: raisedPictures.pushOf,
    drawingLayout: options.inlineDrawingLayout,
    ...(hostedStory ? { layoutTextboxStory: hostedStory.layoutTextboxStoryFor } : {}),
    paragraphAt: (index) => {
      const entry = prepared[index];
      return entry?.kind === 'paragraph' ? entry : undefined;
    },
    paragraphOrder: paragraphDocumentOrder,
    paragraphIndex: (id) =>
      prepared.findIndex((entry) => entry.kind === 'paragraph' && entry.paragraph.id === id),
    tableIndex: (id) =>
      prepared.findIndex((entry) => entry.kind === 'table' && entry.table.id === id),
    columns,
  });

  const { breaksBeforeAt, keepsBeforeAtPageStart, spaceBeforeAt } = pageBreakBeforeRules(
    { blocks: prepared, floatingTables: positionedTablePolicy },
    options.compatibilityMode,
    () => firstParagraphOfSection,
    // The HTML automatic gap only: under fixed spacing the authored measurement stays.
    styleCascade?.fixedParagraphSpacing !== true && pageIndexStart === 0 && flowStartY === 0
  );
  const ownFrame = sectionMarkFrameRules(prepared, options, pageExclusionZones, breaksBeforeAt);

  // Placement and keep-with-next lookahead share cached line breaks.
  const breakBlock = (entry: PreparedParagraph, entryIndex: number, at: ParagraphBreakAt = {}) => {
    const { startOffset = 0, placedParagraphStartY, omittedAnchor, placesLines = false } = at;
    const paragraphId = entry.paragraph.id;
    const keepEmptyTocPlaceholder = tocIds.placeholder?.has(paragraphId) ?? false;
    const suppressChrome =
      options.fieldCodeRanges?.get(paragraphId)?.some((range) => range.suppressParagraph) ||
      (!keepEmptyTocPlaceholder &&
        ((tocIds.chrome?.has(paragraphId) ?? false) ||
          (tocIds.suppressed?.has(paragraphId) ?? false)));
    const available = entry.available;
    const columnX = columnLeft();
    // Exclusions use placed coordinates. The flow cursor still precedes spacing and the opening
    // border; measuring there can wrap around a cleared float or paint through one below the gap.
    let paragraphStartY = placedParagraphStartY ?? cursorY;
    let paragraphSpaceBefore = at.placedSpaceBefore ?? 0;
    if (placedParagraphStartY === undefined && startOffset === 0 && !entry.frame) {
      const previous = prepared[entryIndex - 1];
      const sameStyle =
        entry.styleId !== null &&
        flowNeighbourBeside(prepared, entryIndex, -1, styleCascade, edges) === entry.styleId;
      const before =
        entry.contextualSpacing && sameStyle
          ? 0
          : spaceBeforeAt(entryIndex, entry, entry.spacing.before);
      const boundary = leadingBreakGroups.boundary(previous, entry);
      paragraphSpaceBefore = appliedSpaceBefore(
        before,
        previousSpaceAfter,
        cursorY === 0 && !regionHasFragments(),
        keepsBeforeAtPageStart(entryIndex, entry)
      );
      paragraphStartY += paragraphSpaceBefore + groupOpeningExtentPt(boundary, entry.borders);
    }
    const zones = ownFrame.zones(entryIndex, paragraphStartY);
    const localPageZones = paragraphDrawingWrap.breakZones(
      entry,
      entryIndex,
      flowColumnIndex,
      placesLines && !entry.frame && startOffset === 0
        ? anchorZones(zones, paragraphId, paragraphStartY, cursorY)
        : zones,
      anchorFrameBase,
      paragraphStartY,
      columnX,
      columnX + columnWidth(),
      startOffset,
      paragraphSpaceBefore,
      omittedAnchor,
      placesLines
        ? {
            pageIndex: pages.length,
            regionBottom: contentHeight(),
            breakWithout: (id) =>
              breakBlock(entry, entryIndex, { ...at, omittedAnchor: id, placesLines: false }),
          }
        : undefined
    );
    const exclusionToken = exclusionLayoutToken(localPageZones, contentHeight());
    const anchorParagraphStartY =
      paragraphStartY - paragraphDrawingWrap.displacement(pages.length, paragraphId);
    const cacheKey =
      cache && !suppressChrome && !paragraphDrawingWrap.skipsBreakCache()
        ? bodyParagraphCacheKey(entry, options.inlineDrawingLayout, {
            exclusionToken,
            paragraphStartY,
            anchorParagraphStartY,
            paragraphSpaceBefore,
            regionBottomY: contentHeight(),
            columnIndex: flowColumnIndex,
            startOffset,
            frameMarginLeft: geometryAt(pages.length).margin.left,
            pageNumber: pageIndexStart + pages.length + 1,
          })
        : null;
    if (cacheKey !== null) rememberBreakKey(paragraphId, cacheKey);
    // The placement-dependent flow options are built only when the measured break is absent.
    return breakPreparedParagraphLazily(cache, cacheKey, () => ({
      bodyLineUnit: options.paragraphLineUnitPt ?? null,
      compatibilityMode: options.compatibilityMode,
      paragraph: entry.paragraph,
      paragraphId,
      indentLeft: entry.indent.left,
      available,
      measurer,
      formatting: entry,
      producer,
      styleCascade,
      tabStops: entry.tabStops,
      flow: {
        ...firstLineSlotOf(entry),
        startOffset,
        marginExtent: { left: 0, right: entry.indent.left + available + entry.indent.right },
        ...bodyParagraphOptionFlow(entry.paragraph, options),
        // Body flow: an empty-cache page field paints a placeholder finalize substitutes per page.
        bodyPageFields: bodyPageFieldContext,
        ...(refFields ? { refFields } : {}),
        displayMode,
        ...(authorFilter ? { revisionAuthorFilter: authorFilter } : {}),
        ...inlineDrawingFlow(options.inlineDrawingLayout, hostedStory),
        ...framedParagraphFlow(entry.frame !== undefined),
        ...bodyContentBounds(entry.indent, available, columnCount > 1 ? columnWidth() : undefined),
        ...bodyParagraphPlacementFlow({
          paragraphStartY,
          anchorParagraphStartY,
          anchorFrameBase: anchorFrameBase(),
          regionBottomY: contentHeight(),
          paragraphSpaceBefore,
          pageExclusionZones: localPageZones,
          suppressChrome,
        }),
      },
    }));
  };

  const pageExclusionZonesForEntry = (entry: PreparedParagraph, at: number) =>
    paragraphDrawingWrap.select(entry, at, flowColumnIndex, ownFrame.zones(at, cursorY), {
      placement: true,
    });

  const { placementZonesForLine, placementSkipBefore } = createLinePlacement({
    cursorY: () => cursorY,
    paragraphOrder: paragraphDocumentOrder,
    drawingLayout: options.inlineDrawingLayout,
    compatibilityMode: options.compatibilityMode,
    displayMode,
    ...(authorFilter ? { revisionAuthorFilter: authorFilter } : {}),
    pageZones: pageExclusionZonesForEntry,
    band: (entry) =>
      columnCount > 1
        ? { left: columnLeft(), right: columnLeft() + columnWidth() }
        : { left: 0, right: entry.indent.left + entry.available + entry.indent.right },
    paragraphTop: (id, y) => y - paragraphDrawingWrap.displacement(pages.length, id),
    columnIndex: () => flowColumnIndex,
    frameBase: anchorFrameBase,
    ...(hostedStory ? { layoutTextboxStory: hostedStory.layoutTextboxStoryFor } : {}),
  });

  const clipLineDrawing = (drawing: InlineDrawingRecord): InlineDrawingRecord =>
    clipInlineDrawingToBodyBand(
      drawing,
      columnPaperClip(pageContentClip(), columns, columnIndex),
      contentHeight()
    );

  /**
   * The part of a fragment's first-line skip that its own `wrapTopAndBottom` anchors cause.
   * When it and the line exceed an empty region, moving on only adds blank pages.
   */
  const ownBandSkip = (
    entry: PreparedParagraph,
    entryIndex: number,
    brokenLines: readonly PendingLine[],
    lineIndex: number,
    fragmentParagraphStartY: number,
    spaceBefore: number
  ): number =>
    travellingTopAndBottomSkip(cursorY, brokenLines[lineIndex]!.height, spaceBefore, {
      inherited: pageExclusionZonesForEntry(entry, entryIndex),
      // The zones the next line would see: the page's, plus the bands of this line's anchors.
      withOwn: placementZonesForLine(
        entry,
        entryIndex,
        brokenLines,
        lineIndex + 1,
        lineIndex,
        fragmentParagraphStartY - spaceBefore,
        new Map()
      ),
    });

  const tableVerticalFrames = (anchorY: number) =>
    tableFloat.bodyTableVerticalAnchorFrames(anchorFrameBase(), anchorY, geometry.margin.top);
  const anchorTableBand = tableWrap.anchorTableBandOf({
    anchors: positionedTables,
    pending: pendingFloatIds,
    width: columnWidth,
    deps: tableDeps,
    frames: anchorFrames,
    verticalFrames: tableVerticalFrames,
    earlier: () => pageFragments,
    signals: floatSignals,
    pushOf: stacks.push,
    addedHeight: sharedFrames.addedHeight,
  });

  const layoutTableInFlow = (...args: Parameters<typeof layoutTableInFlowSteps>): boolean => {
    const [table, y, inText, next, dx, stackTop] = args;
    return drainLayoutSteps(layoutTableInFlowSteps(table, y, inText, next, dx, stackTop)).outOfFlow;
  };
  /** {@link layoutTableInFlow}, pausing between table rows. */
  function* layoutTableInFlowSteps(
    table: OoxmlElement,
    anchorY = cursorY,
    positionTextTable = false,
    next?: number,
    positionShiftX = 0,
    stackTop?: number
  ): LayoutSteps<TableFlowPlacementResult> {
    const savedCursorY = cursorY;
    const { resume, keyBase } = restart?.takeResume() ?? { keyBase: 0 };
    const positioned = positionedByTable.get(table.id);
    // Text beside a broken text-anchored table's first fragment (`table-text-carry.ts`).
    const carry = textCarry.open(positionTextTable ? undefined : positioned, anchorY);
    // The paginator owns the cursor. The adapter syncs it around each story-flow advance.
    const flow: TableFlowCursor = {
      positionTextTable,
      positionShiftX,
      ...(stackTop !== undefined ? { stackTop } : {}),
      cursorY: anchorY,
      columnWidth,
      columnLeft,
      flowColumn: () => (columns.count > 1 ? flowColumnIndex : undefined),
      contentHeight,
      unreservedContentHeight,
      trialEndsAbovePage: () =>
        !!options.columnBalanceTrial &&
        unreservedContentHeight() + 0.001 < insetsFor(pages.length).height,
      advanceColumn: () => {
        if (carry.hold(flow)) return;
        cursorY = flow.cursorY;
        advanceColumn();
        flow.cursorY = carry.moved(cursorY);
      },
      advancePage: () => {
        if (carry.hold(flow)) return;
        flushPage();
        carryDeferredToNextPage();
        flow.cursorY = carry.moved(cursorY);
      },
      moveCoveredLines: (band) => {
        if (columnRegionTop > 0 || textCarry.pending || pendingFloatIds.size) return undefined;
        if (pendingAnchoredDrawings.length || deferredAnchoredDrawings.length) return undefined;
        if (paragraphFrames.checkpoint() || pageExclusionZones().length) return undefined;
        const moved = moveCoveredLines(pageFragments, band, contentHeight(), options);
        if (moved) pageFragments = moved.fragments;
        return moved?.dy;
      },
      pageHoldsContent: (top) => pageFragments.length > 0 || top > 0,
      // One column opens every continuation at the page top, and resumes only run there.
      columnTop: () => (columns.count > 1 ? columnRegionTop : 0),
      // The first column keeps the page answer: a continuous section can open it below content.
      regionHoldsContent: (top) =>
        columnIndex > 0
          ? regionHasFragments() || top > columnRegionTop
          : flow.pageHoldsContent(top),
      anchorFrames,
      verticalAnchorFrames: () => tableVerticalFrames(anchorY),
      styleCascade,
      displayMode,
      ...(authorFilter ? { revisionAuthorFilter: authorFilter } : {}),
      deps: tableDeps,
      compatibilityMode: options.compatibilityMode,
      shiftAnchor: (paragraphId, dy) =>
        shiftAnchoredDrawingRecords(pendingAnchoredDrawings, paragraphId, dy),
      // Each page gets a new fragment array. Always append to the current one.
      publishFragment: (fragment, wraps) =>
        carry.published(
          pageFragments.push(
            tableWrap.withFloatingWrap(fragment, positioned, flowColumnIndex, wraps)
          )
        ),
      followingKeepOpening: (room, fresh) =>
        next === undefined ? undefined : keepChains.opening(next, room, fresh),
      ...(resume ? { resume } : {}),
      pageStartState: () =>
        pendingAnchoredDrawings.length ||
        deferredAnchoredDrawings.length ||
        anchorPageDeferCounts.size
          ? undefined
          : { lineCounter, breakKeys: keyBase + collectingCellBreakKeys.keys().length },
    };
    const steps = paginateTableInFlowSteps(table, flow);
    const live = session && !positioned ? pages : undefined;
    const result = yield* withTablePageProgress(steps, live, table, options);
    cursorY = result.outOfFlow ? savedCursorY : (carry.close() ?? flow.cursorY);
    return result;
  }

  publishPositionedTablesForPage = (): void =>
    tableFloat.publishPositionedTablesOnPage(
      positionedTables,
      pendingFloatIds,
      pageFragments,
      floatSignals,
      (table, anchorColumn, anchorY, anchorFragmentIndex) => {
        const savedColumn = columnIndex;
        const savedFlowColumn = flowColumnIndex;
        columnIndex = anchorColumn;
        flowColumnIndex = anchorColumn;
        collectingCellBreakKeys.begin();
        try {
          // A table that stacks starts at the bottom of the one above it, whatever its anchor.
          const stacked = stacks.top(table.id);
          // A raised table keeps the place its anchor had before it pushed earlier lines down.
          const start = tableWrap.positionedTableStart(
            table,
            keptFloatAnchor(options, pages.length, table.id) ?? anchorY - stacks.push(table.id),
            columnWidth(),
            anchorFrames(),
            pageFragments,
            sharedFrames.outside(table.id, pageFragments.slice(0, anchorFragmentIndex)),
            tableDeps,
            contentHeight()
          );
          if (stacked !== undefined) layoutTableInFlow(table, anchorY, true, undefined, 0, stacked);
          else layoutTableInFlow(table, start.anchorY, true, undefined, start.dx);
          registerTableCellBreakKeys(table, collectingCellBreakKeys.keys());
        } finally {
          collectingCellBreakKeys.end();
          columnIndex = savedColumn;
          flowColumnIndex = savedFlowColumn;
        }
      }
    );
  /** The section's last flow block, when it is an empty paragraph carrying the section mark. */
  const emptySectionMarkAt = (at: number, lines?: readonly PendingLine[]) => {
    const mark = prepared[at];
    return at === sectionMarkIndex &&
      mark?.kind === 'paragraph' &&
      !mark.frame &&
      paragraphSectionNode(mark.paragraph) !== undefined &&
      (listItems?.get(mark.paragraph.id) ?? mark.listItem) === undefined &&
      sectionMarkHoldsNothing(mark, lines ?? breakBlock(mark, at), options.inlineDrawingLayout)
      ? mark
      : undefined;
  };
  const closingTableAt = (at: number, entry: PreparedParagraph) =>
    tableClosedByMark(prepared[at - 1], entry.paragraph, positionedByTable, options);
  // Before a continuous section, the empty closing mark is out of flow; its fragment stays.
  const collapsesSectionMark = (at: number, lines?: readonly PendingLine[]): boolean => {
    if (markOnBreakSheet && at === sectionMarkIndex) return true;
    if (options.sectionMarkCollapses !== true || ownFrame.keepsLine(at)) return false;
    const mark = emptySectionMarkAt(at, lines);
    return mark !== undefined && !breaksBeforeAt(at, mark) && !closingTableAt(at, mark);
  };
  // `w:keepNext` chains. Members measure at THIS column's width (a memo hit when equal).
  const keepChains = keepNextChains(
    {
      blocks: prepared,
      drawings: options.inlineDrawingLayout,
      contextKey: () => {
        const zones = pageExclusionZones();
        const base = `${columnWidth()}:${markOnBreakSheet}:`;
        return zones.length
          ? base +
              `${flowColumnIndex}:${cursorY}:${previousSpaceAfter}:${firstParagraphOfSection}:${exclusionLayoutToken(zones)}`
          : base;
      },
      linesFor: (at) => {
        const member = prepareBlock(bodies[at]!, columnWidth());
        if (member.kind !== 'paragraph') return [];
        return linesWithOwnAnchorNeeds(bodies[at]!, breakBlock(member, at), {
          ...anchorScope,
          modern: () => anchorFrameBase().wrappedParagraphAnchorBottom === 'margin',
          opening: () =>
            openingAbove(member, prepared[at - 1], styleCascade?.fixedParagraphSpacing),
          spaceAfter: () => plainSpaceAfter(prepared, at, styleCascade, edges),
        });
      },
      skipBlock: (at) =>
        prepared[at]?.kind === 'paragraph' && (!!prepared[at].frame || !!emptySectionMarkAt(at)),
      breaksBefore: (at) => prepared[at]?.kind === 'paragraph' && breaksBeforeAt(at, prepared[at]),
      sumAdjacentSpacing: styleCascade?.fixedParagraphSpacing,
      multiColumn: columns.count > 1,
      noteClosing: () => keepNoteClosing(noteReserveHere(), pageFragments, noteFit),
      tableOpening: (at) =>
        keptTables.opening(prepared[at], columnWidth(), contentHeight(), tableDeps),
    },
    options.compatibilityMode
  );
  let converged = false;
  /** The block before which the pass ended at a page; see `note-round-page-stop.ts`. */
  let stoppedAt: number | undefined;
  let rejoined = false;
  let convergedAt = prepared.length;
  let reusedTailStart: number | undefined;
  let replacedOpening = false;
  /** Whole pages the convergence tail moved by; reused checkpoints shift with it. */
  let convergedPageDelta = 0;
  let reportedPages = 0;
  for (let index = startIndex; index < prepared.length; index += 1) {
    // A live pass reports each completed page, so a host can show them before it ends.
    if (session && pages.length > reportedPages) {
      reportedPages = pages.length;
      yield { pages };
    }
    const entry = prepareBlock(bodies[index]!, columnWidth());

    // The flow as it stands BEFORE this block: what a later pass resumes from.
    checkpoints[index] = restart?.checkpointAt(index, checkpointNow) ?? checkpointNow();

    // Check for convergence at every unchanged block. A text edit can change the
    // open page until it flushes. A table that spans the page can also close it
    // with a fresh paragraph prefix when that prefix keeps its geometry.
    if (resumable && commonSuffix > 0 && index >= prepared.length - commonSuffix) {
      const mark = session.checkpoints[index + (session.keys.length - prepared.length)];
      if (mark) reserveResume.followShift(pages.length - mark.pageCount); // A seeded notes pass.
      const tailHolds = mark && reserveResume.tailHolds(mark, pages.length);
      if (mark && tailHolds) {
        // The shift rule first (delta 0 appends, else `remapPage`): it costs less than the compare.
        const delta = pages.length - mark.pageCount;
        const shiftedTail = delta !== 0 ? reserveResume.shiftedTail(mark, pages.length) : undefined;
        const shiftable = convergenceTailShiftAllowed({
          delta,
          titlePage: furniture?.titlePage === true,
          evenAndOddHeaders: furniture?.evenAndOddHeaders === true,
          parityDependent: session.parityDependent,
          usedPageParity,
          markPageCount: mark.pageCount,
          continuedInsets: continuedInsets !== undefined,
          firstPageBorders:
            options.sectionPageBorders !== undefined &&
            options.sectionPageBorders.display !== 'allPages',
          hasNoteReserves: pageBottomReserves !== undefined && !shiftedTail,
          hasExclusionZones:
            (options.drawingExclusionZonesByPage?.size ?? 0) > 0 || liveZones.sawLiveZones,
        });
        const at = checkpoints[index]!;
        const matches = shiftable && flowCheckpointsMatch(mark, at);
        const opening =
          !matches &&
          shiftable &&
          !delta &&
          entry.kind === 'table' &&
          tablePagesKept &&
          previous === session.previous &&
          prepassInputsValid &&
          !liveZones.sawLiveZones
            ? tableOpeningPage(prepassMemo, prepass, index, session, at)
            : undefined;
        if (matches || opening) {
          if (shiftedTail) reserveResume.adoptShiftedTail(shiftedTail);
          const tail =
            delta === 0
              ? previous!.pages.slice(mark.pageCount)
              : previous!.pages
                  .slice(mark.pageCount)
                  .map((page, offset) =>
                    remapPage(page, pages.length + offset, pageBox(pages.length + offset).y)
                  );
          if (opening) {
            tail[0] = opening;
            replacedOpening = true;
          }
          if (!delta) reusedTailStart = pages.length + Number(!!opening);
          pages.push(...tail);
          reusedPages += tail.length - (opening ? 1 : 0);
          converged = true;
          convergedAt = index;
          convergedPageDelta = delta;
          // Line ids are paragraph-local, so a changed line count before this join does not
          // invalidate the tail. Still carry the tail's line COUNT so a multi-section
          // orchestrator receives the correct terminal count for this revision.
          lineCounter += session.endLineCounter - mark.lineCounter;
          break;
        }
      }
    }

    if (pageStop !== undefined && !liveZones.sawLiveZones) {
      const rest =
        index < rejoinBefore && reserveResume.tailHolds(session!.checkpoints[index]!, pages.length)
          ? rejoinStoppedPass(session!, checkpoints, index)
          : undefined;
      if (rest) {
        pages.push(...rest.pages);
        reusedPages += rest.pages.length;
        restoreFlow(rest.checkpoint);
        rejoined = true;
        index = rejoinBefore - 1;
        continue;
      }
      if (pages.length >= pageStop) {
        stoppedAt = index;
        break;
      }
    }

    placed += 1;

    if (entry.kind === 'table') {
      const { table } = entry;
      const paginate = () => layoutTableInFlowSteps(table, cursorY, false, index + 1);
      if (restart && (yield* restart.run(table, index, paginate))) continue;
      if (terminalTextTableIds.has(entry.table.id)) continue;
      if (
        terminalTextTables?.start === index &&
        columns.count === 1 &&
        pendingFloatIds.size === 0 &&
        !pageFragments.some(tableFloat.isOutOfFlowTableFragment) &&
        !pageExclusionZones().length
      ) {
        const anchor = prepared[terminalTextTables.anchorIndex]!;
        if (anchor.kind === 'paragraph') {
          const anchorLines = breakBlock(anchor, terminalTextTables.anchorIndex);
          if (anchorLines.length === 1 && anchorLines[0]!.spans.length === 0) {
            // The cursor already includes the lead paragraph's after-spacing. Use the
            // same collapsed gap as anchor placement; after-spacing never decides fit.
            const before = collapsedSpaceBefore(anchor.spacing.before, previousSpaceAfter);
            const placed = terminalTables.placeTerminalTextTables(terminalTextTables, {
              cursorY: cursorY + before,
              anchorHeight: anchorLines[0]!.height,
              contentWidth,
              contentHeight: contentHeight(),
              frames: anchorFrames(),
              deps: tableDeps,
              styleCascade,
              displayMode,
              authorFilter,
            });
            if (placed) {
              const tagged = terminalTables.withTerminalFloatingWrap(
                placed.fragments,
                positionedTables,
                flowColumnIndex
              );
              for (const fragment of tagged) pageFragments.push(fragment);
              for (const [memberIndex, table] of terminalTextTables.tables.entries()) {
                terminalTextTableIds.add(table.id);
                registerTableCellBreakKeys(table, placed.cellBreakKeys[memberIndex]!);
              }
              continue;
            }
          }
        }
      }
      if (
        positionedTablePolicy.has(entry.table.id) &&
        tableWrap.admitsAtAnchor(entry.table, tableDeps, {
          allowBreak: columns.count === 1,
          zones: admission(
            liveZones.byPage(pages, pendingAnchoredDrawings, options.drawingExclusionZonesByPage)
          ),
          page: pages.length,
          width: Math.min(...columns.widths),
          frames: anchorFrames(),
          verticalFrames: tableVerticalFrames(cursorY),
          bottom: contentHeight(),
          sharesAnchor: tableFloat.sharesAnchor(positionedTables, entry.table.id),
        })
      ) {
        positionedFlow.add(pendingFloatIds, entry.table.id);
        // It opens the section. A text anchor stands in the flow: the space after above is whole.
        const onText = positionedByTable.get(entry.table.id)?.float.vertAnchor === 'text';
        if (onText) previousSpaceAfter = 0;
        if (onText || pinnedToPage(positionedByTable, entry.table)) firstParagraphOfSection = false;
        continue;
      }
      // Tables waiting for the anchor of a text-anchored table placed in the flow are placed
      // where the body reaches that table, even when it then moves to the next page.
      const inFlow = positionedByTable.get(entry.table.id);
      // A section with only w:framePr content (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) has no
      // regular paragraph to anchor the table. Keep its frame place; add no empty paragraph.
      if (!inFlow && tableTextFrame(entry.table))
        sharedFrames.noteUnanchored(entry.table.id, { sourceOrder: index, columnIndex });
      if (inFlow?.float.vertAnchor === 'text') noteAnchor(inFlow.anchorId);
      // The waiting tables this one stacks below go into the flow first, right above it.
      for (const waiting of stacks.takeWaiting(entry.table.id, pendingFloatIds)) {
        const waitingTable = positionedByTable.get(waiting)!.table;
        collectingCellBreakKeys.begin();
        layoutTableInFlow(waitingTable, stacks.anchor(waiting), false, index);
        registerTableCellBreakKeys(waitingTable, collectingCellBreakKeys.keys());
        collectingCellBreakKeys.end();
      }
      // ECMA-376 Part 1, w:framePr (CT_FramePr, §17.3.1.11) and w:tblpPr
      // (CT_TblPPr, §17.4.57) use ST_VAnchor (§17.18.100). A text-anchored table in flow shares
      // the preceding frame's text position. Publish the frame before the table
      // can split and move the cursor to its continuation page.
      if (
        (inFlow ? inFlow.float.vertAnchor === 'text' : tableDeps.pageExclusionZones) &&
        paragraphFrames.checkpoint()
      )
        publishParagraphFrames(entry.table.id, cursorY);
      // An in-flow table anchors the floating tables before it, and starts below the bands
      // of those floats, or of a page-positioned float spanning the column, that cross its top.
      cursorY = positionedFlow.noteTable(
        floatSignals,
        entry.table.id,
        flowColumnIndex,
        pageFragments.length,
        cursorY,
        pageExclusionZones(),
        // Its clearance needs the published wrap zones (`table-float-collision.ts`).
        !inFlow && tableDeps.pageExclusionZones !== undefined
      );
      const top = stacks.anchor(entry.table.id);
      collectingCellBreakKeys.begin();
      try {
        const { outOfFlow } = yield* layoutTableInFlowSteps(entry.table, top, false, index + 1);
        if (!outOfFlow) previousSpaceAfter = 0;
        firstParagraphOfSection = false;
        registerTableCellBreakKeys(entry.table, collectingCellBreakKeys.keys());
      } finally {
        collectingCellBreakKeys.end();
      }
      continue;
    }

    const frame = entry.frame;
    const { paragraph, props, contextualSpacing, styleId, borders, shading, keeps } = entry;
    // Width-specific preparation owns line inputs; the prepass owns neighbor spacing.
    const preparedEntry = prepared[index]!;
    const preparedSpacing =
      preparedEntry.kind === 'paragraph' ? preparedEntry.spacing : entry.spacing;
    const closingTable = preparedSpacing.before > 0 ? closingTableAt(index, entry) : undefined;
    // An empty section mark adds no space before below a floating table, only below an inline one.
    const startBefore =
      closingTable && positionedByTable.has(closingTable.id) && emptySectionMarkAt(index)
        ? 0
        : spaceBeforeAt(index, entry, preparedSpacing.before);
    const authoredSpacing =
      startBefore === preparedSpacing.before
        ? preparedSpacing
        : { ...preparedSpacing, before: startBefore };
    let { indent, alignment, markRunProperties } = entry;
    const rtl = paragraphIsRtl(entry.props);
    let available = entry.available;
    const previousEntry = index > 0 ? prepared[index - 1] : undefined;
    const nextEntry = prepared[index + 1];
    const listItem = listItems?.get(paragraph.id) ?? entry.listItem;
    // A list marker owns the first-line slot (§17.9.30). A hanging indent wins
    // when both firstLine and hanging are present.
    const paragraphId = paragraph.id;
    const textTablesFit = () =>
      tableWrap.staysBeforeAnchorBreak(
        positionedTables,
        pendingFloatIds,
        paragraphId,
        () => cursorY + anchorTableBand(paragraphId, cursorY, 0) <= contentHeight()
      );
    // Matching outer borders share a box until a page break (`paragraphBorderGroupKey`).
    const boundaryAbove = leadingBreakGroups.boundary(previousEntry, entry);
    let boundaryBelow = leadingBreakGroups.boundary(entry, nextEntry);
    // A collapsed section mark paints no rules, so the box above it closes on its own.
    if (boundaryBelow && collapsesSectionMark(index + 1)) boundaryBelow = undefined;
    const fillContinuesAbove = fillGroupJoins(previousEntry, entry, boundaryAbove !== undefined);
    const fillContinuesBelow = fillGroupJoins(entry, nextEntry, boundaryBelow !== undefined);
    // Opens: the top rule, or `w:between` inside a group. Closes: the bottom rule, or nothing.
    const topEdge = groupOpeningEdge(boundaryAbove, borders);
    const closingEdge = boundaryBelow ? undefined : borders.bottom;
    const topExtent = groupOpeningExtentPt(boundaryAbove, borders);
    const borderExtent = paragraphBorderExtentPt(closingEdge);

    // A fresh section already starts on a new sheet. Only break when this sheet
    // holds content, including the host content of a continued section.
    if (
      breaksBeforeAt(index, entry) &&
      (pageFragments.length > 0 || cursorY > 0) &&
      !(markOnBreakSheet && index === sectionMarkIndex)
    ) {
      if (sharedFrames.leaves(paragraphId, textTablesFit)) noteAnchor(paragraphId, cursorY);
      flushPage();
      previousSpaceAfter = 0;
    }

    let lines = breakBlock(entry, index, { placesLines: true });
    const measureBackwardWrap = (at: ParagraphBreakAt = {}): void => {
      paragraphDrawingWrap.measure(pages.length, index, pageExclusionZones(), lines, (anchorId) =>
        breakBlock(entry, index, { ...at, omittedAnchor: anchorId })
      );
    };
    measureBackwardWrap();
    if (lines.length === 0) {
      // Cross-paragraph TOC field chrome: tree preserved, no painted row or flow height.
      releasePlacedBreaks(paragraphId);
      noteAnchor(paragraph.id);
      continue;
    }
    const sectionMark = paragraphSectionNode(paragraph) !== undefined;
    const markerStart = markerLineStart(lines);
    // Only the mark that ends a section (w:sectPr, CT_SectPr, ECMA-376 Part 1 §17.6.18) can stay
    // past the bottom margin. Any other empty paragraph (w:p, CT_P, §17.3.1.22) needs room for its
    // line. A w:lastRenderedPageBreak (CT_Empty, §17.3.3.13) records an earlier layout.
    const bareMark =
      sectionMark && paragraphPaintsNothing(entry, lines, options.inlineDrawingLayout);
    const collapsedMark = sectionMark && !frame && collapsesSectionMark(index, lines);
    const holdsSheet = (): boolean =>
      collapsedMark ||
      (bareMark &&
        (columnRegionBottom === undefined || pages.length !== columnRegionPage) &&
        columnIndex + 1 >= columns.count);
    // Floating tables and text frames anchor at the paragraph start, which would stay behind.
    const leadingBreak = (): boolean =>
      leadingBreakGroups.admits(previousEntry, entry) &&
      paragraphFrames.checkpoint() === undefined &&
      !tableFloat.positionedTablesByAnchor(positionedTables).has(paragraphId) &&
      opensWithPageBreak(entry, lines, options, contentHeight() - cursorY);
    // `w:contextualSpacing` (17.3.1.9) drops the gap between paragraphs of the SAME style.
    // ListParagraph styles can set it to suppress paragraph gaps between list items.
    const spacing = contextualParagraphSpacing(
      collapsedMark ? { before: 0, after: 0 } : authoredSpacing,
      contextualSpacing,
      styleId,
      flowNeighbourBeside(prepared, index, -1, styleCascade, edges),
      flowNeighbourBeside(prepared, index, 1, styleCascade, edges)
    );
    // Whether a line's own wrapping objects still cross the margin (`wrappedAnchorsEndAtBottomMargin`).
    const pageFit = createOwnAnchorPageFit(paragraph, {
      ...anchorScope,
      frameBase: anchorFrameBase,
      column: () => ({ x: columnLeft(), width: columnWidth() }),
      spaceAfter: () => plainSpaceAfter(prepared, index, styleCascade, edges),
    });
    let keepTailAt = -1; // Where a kept paragraph that splits early breaks; a rebreak clears it.
    const rebreakInCurrentColumn = (at: ParagraphBreakAt = {}): void => {
      const next = prepareBlock(paragraph, columnWidth());
      if (next.kind !== 'paragraph') return;
      indent = next.indent;
      alignment = next.alignment;
      available = next.available;
      markRunProperties = next.markRunProperties;
      // Export caches release superseded suffixes; live caches retain their normal
      // memo policy. Otherwise a long paragraph keeps a full pending-line tree for
      // every page it crosses, even after those lines have been published.
      releasePlacedBreaks(paragraphId);
      lines = [...breakBlock(next, index, { ...at, placesLines: true })];
      keepTailAt = -1;
      measureBackwardWrap(at);
    };

    const savedFrameFlow =
      frame || collapsedMark ? { cursorY, previousSpaceAfter, firstParagraphOfSection } : null;
    const frameStart = frame
      ? paragraphFrames.start(
          frame,
          previousEntry?.kind === 'paragraph' ? previousEntry.paragraph.id : undefined
        )
      : null;
    if (frameStart) {
      cursorY = frameStart.cursorY;
      previousSpaceAfter = collapsingSpaceAfter(frameStart.previousSpaceAfter, styleCascade);
    }

    // A held mark whose line misses the bottom paints nothing there and takes no room from a
    // footnote area: it stays out of the flow, as a collapsed mark does.
    let markPastBottom = false;
    // Fit uses unsuppressed lead; top-of-page suppression applies after any flush below.
    if (!frame) {
      const lead = collapsedSpaceBefore(spacing.before, previousSpaceAfter);
      const emptyStyle = markStyleOf(markRunProperties, styleCascade?.themeFonts);
      // Spacing-after never decides its own line's fit (§17.3.1.33): trailing space clips at the
      // break. Only the closing border rule is painted below the last line, so only it joins the
      // budget; an oversized `w:after` (the signature-block idiom) would mint blank pages.
      const firstTail = lines.length <= 1 ? borderExtent : 0;
      const prospectiveFirstTop = cursorY + lead + topExtent;
      const firstZones = placementZonesForLine(
        entry,
        index,
        lines,
        0,
        0,
        prospectiveFirstTop,
        new Map()
      );
      const firstExtent = lines[0]
        ? pendingLineFlowExtentAtPlacement(prospectiveFirstTop, lines[0], firstZones, firstTail)
        : measurer.lineMetrics(emptyStyle).height + firstTail;
      let needed =
        lead +
        topExtent +
        Math.max(
          firstExtent,
          paragraphFrames.requiredAnchorBand(lines),
          anchorTableBand(paragraphId, prospectiveFirstTop, firstExtent)
        );
      // An own object that cannot end at the bottom margin takes the paragraph along.
      const ownY = () => cursorY - paragraphDrawingWrap.displacement(pages.length, paragraphId);
      const anchorMoves =
        !!lines[0] && pageFit.moves(lines[0], lines.length <= 1, ownY, cursorY, lead + topExtent);
      // A final kept table row already prices the next paragraph as part of its group
      // (`w:keepNext`, CT_OnOff, ECMA-376 Part 1 §17.3.1.15).
      const keepHead =
        keeps.keepNext && !keepsNext[index - 1] && !keptTables.endsKept(previousEntry);
      if (keepHead) {
        needed = keepChains.reserve(needed, index, previousSpaceAfter, {
          cursorY,
          contentHeight: contentHeight(),
          lead:
            lead +
            tableWrap.keptTableSkip(firstZones, prospectiveFirstTop, lines[0]?.exclusionSkipBefore),
          topExtent,
          pricedLead: collapsedMark
            ? 0
            : collapsedSpaceBefore(authoredSpacing.before, previousSpaceAfter),
        });
      }
      markPastBottom = !collapsedMark && cursorY + needed > contentHeight() && holdsSheet();
      const overflows = cursorY + needed > contentHeight() || anchorMoves;
      if (overflows && cursorY > 0 && !holdsSheet() && !leadingBreak()) {
        const plainExtent = lead + topExtent + (lines[0]?.height ?? 0) + firstTail;
        const own = () => (keepHead && textTablesFit()) || ownTableStays(paragraphId, plainExtent);
        const shared = () => cursorY + plainExtent <= contentHeight() && textTablesFit();
        if (sharedFrames.leaves(paragraphId, own, shared)) noteAnchor(paragraphId, cursorY);
        const spaceAbove = regionHasFragments() ? previousSpaceAfter : 0;
        advanceColumn();
        previousSpaceAfter = columnOpeningSpaceAfter(spaceAbove, cursorY);
        rebreakInCurrentColumn();
      }
    }

    // In legacy layout, an anchor that its own floating table covers there does not open it.
    const atTopOfPage =
      cursorY === 0 &&
      !regionHasFragments() &&
      (!ownTableKeepsTop(options.compatibilityMode, pageExclusionZones(), paragraphId) ||
        opensBelowPinnedTables(positionedByTable, prepared, index));
    // Leading break lines take no space before and draw no rule; the text after them opens.
    let breakLinesOnly = !frame && leadingBreak();
    const collapsedBefore = collapsedSpaceBefore(spacing.before, previousSpaceAfter);
    const appliedBefore = breakLinesOnly
      ? 0
      : appliedSpaceBefore(
          spacing.before,
          previousSpaceAfter,
          frame ? false : atTopOfPage,
          frame ? false : keepsBeforeAtPageStart(index, entry)
        );
    if (appliedBefore > 0) cursorY += appliedBefore;
    // Below its own floating table the anchor no longer opens the page: it keeps that space.
    const ownTableBefore = breakLinesOnly ? 0 : collapsedBefore;
    // The top rule and its gap are flow height above the first line, exactly as the bottom
    // rule is flow height below the last — pagination has to see both or a boxed paragraph
    // overhangs the bottom margin. The space above a `w:between` rule drops at a page top.
    const ruleExtent = topExtent - groupOpeningGapPt(boundaryAbove);
    const pageTopGap = atTopOfPage ? topExtent - ruleExtent : 0;
    if (topExtent > 0 && !breakLinesOnly) cursorY += topExtent - pageTopGap;
    firstParagraphOfSection = false;
    keepTailAt = keepChains.tailBreak(index, lines.length, cursorY, contentHeight());

    // Place the lines, fragmenting at page boundaries.
    let fragmentIndex = 0;
    let pending: LineRecord[] = [];
    const closingAfter = (line: PendingLine): number =>
      closingSpaceAfterPt(noteReserveHere(), pageFragments, pending, line, spacing.after, noteFit);
    const droppedBelow = (line: PendingLine): number =>
      droppableSpacingPt(noteReserveHere(), pageFragments, pending, line, noteFit);
    let fragmentStart = lines[0]?.start ?? 0;
    let fragmentBefore = appliedBefore;
    // A continued paragraph reserves its top border only on the first fragment.
    let fragmentTopExtent = breakLinesOnly ? 0 : topExtent - pageTopGap;
    let endedWithPageBreak = false;
    /** The fragment is a leading page break's empty line, kept out of flow on a full page. */
    let keptBreakLine = false;
    /** Where that kept line would sit unclamped: its shading fills there, past the band. */
    let keptBreakY = 0;
    const openAfterBreak = (endsHere: boolean): void => {
      fragmentBefore = 0;
      fragmentTopExtent = 0;
      endedWithPageBreak = endsHere;
      if (endsHere || !breakLinesOnly) return;
      breakLinesOnly = false;
      fragmentBefore = gapAfterLeadingBreak(
        columnRegionTop,
        collapsedBefore,
        options.compatibilityMode
      );
      fragmentTopExtent = paragraphBorderExtentPt(borders.top);
      cursorY += fragmentBefore + fragmentTopExtent;
    };
    let fragmentParagraphStartY = cursorY;
    /** Clearance applied above the fragment's first placed line, for anchor framing. */
    let fragmentFirstLineSkip = 0;
    /** How far alignment moved the fragment's first line; its list marker moves with it. */
    let fragmentFirstAlignOffset = 0;
    const appliedSkipByLineIndex = new Map<number, number>();
    previousSpaceAfter = 0;
    const paragraphHasAnchors =
      options.inlineDrawingLayout !== undefined &&
      anchoredDrawingAtomsInParagraph(entry.paragraph, options.inlineDrawingLayout).length > 0;

    const { revisions: markRevisions, formatRevision: markFormatRevision } =
      visibleParagraphMarkRevisionsOf(entry.paragraph, displayMode, authorFilter);
    const markChangeSites = resolvedParagraphMarkChangeSites(
      entry.paragraph,
      displayMode,
      authorFilter
    );
    const mergeGroup = paragraphMergeGroupOf(entry.paragraph);
    const mergeBoundaries = mergeGroup
      ? mergeBoundariesOf(mergeGroup, displayMode, authorFilter)
      : null;

    // The fragment's first line skip that wrapping bands caused (see `fragmentAnchorFrame`).
    const bandSkip = (applied = fragmentFirstLineSkip) =>
      Math.max(0, applied - (lines[fragmentFirstLine]?.anchorClearanceBefore ?? 0));
    /** The paragraph top this fragment's anchors publish against (`applied`: first line skip). */
    const anchorParagraphY = (applied = fragmentFirstLineSkip): number =>
      fragmentParagraphStartY -
      fragmentBefore -
      fragmentTopExtent +
      applied -
      bandSkip(applied) -
      paragraphDrawingWrap.displacement(pages.length, paragraphId);
    const flushFragment = (isLast: boolean): void => {
      if (pending.length === 0) return;
      const regionX = columnLeft();
      const linesTop = pending[0]!.box.y;
      const top = linesTop - fragmentBefore - fragmentTopExtent;
      const linesBottom =
        pending[pending.length - 1]!.box.y + pending[pending.length - 1]!.box.height;
      const appliedAfter = isLast ? spacing.after : 0;
      const fragmentBorders = paragraphFragmentBorders({
        borders,
        // Only text after leading break lines opens a later fragment: with its own top rule.
        topEdge: fragmentIndex === 0 ? topEdge : borders.top,
        closingEdge,
        boundaryAbove,
        boundaryBelow,
        fillContinuesAbove,
        fillContinuesBelow,
        ...(frame ? {} : { flowBottomLimit: contentHeight() }),
        inFrame: Boolean(frame),
        isLast,
        fragmentIndex,
        topExtent: fragmentTopExtent,
        appliedAfter,
        top,
        linesTop,
        linesBottom,
        regionX,
        indentLeft: indent.left,
        available,
        outdent: paragraphBoxOutdent(indent, rtl),
        drawn: !breakLinesOnly,
      });
      const { strokes, bottomBorder: bottomBorderRecord, fillBox } = fragmentBorders;
      const { bottom, height, undrawn } = fragmentBorders;
      if (isLast) cursorY = Math.max(cursorY, bottom);
      // A resolved view lays a run of paragraphs out as one. The layout is what the document
      // becomes; the identity has to stay what the document HAS, or an edit in the merged half
      // addresses a position the store does not hold.
      const mergedLines = mergeBoundaries ? remapMergedLines(pending, mergeBoundaries) : null;
      const holdsMarker =
        markerStart === undefined ? fragmentIndex === 0 : pending[0]!.range.start === markerStart;
      // The column offset goes in before the pieces and the picture are placed from the box.
      const marker = holdsMarker
        ? publishListMarker(
            listItem,
            measurer,
            pending[0],
            regionX + listMarkerAlignShift(fragmentFirstAlignOffset, alignment, rtl),
            rtl ? indent.left + available + indent.right : undefined,
            options.inlineDrawingLayout?.pictureBulletResource,
            showsMarkup ? markRevisions : undefined
          )
        : undefined;
      if (!frame && fragmentIndex === 0) {
        const top = fragmentParagraphStartY - fragmentBefore - fragmentTopExtent;
        publishParagraphFrames(paragraphId, fragmentParagraphStartY, pending, top);
        noteAnchor(paragraphId, top);
      }
      const publishedFragment: ParagraphFragmentRecord = {
        kind: 'paragraph',
        id: `${paragraphId}#f${fragmentIndex}`,
        paragraphId,
        fragmentIndex,
        range: mergedLines
          ? // A merged fragment holds more than one paragraph and this field holds one range,
            // so it cannot be the fragment's extent. It takes the one its LAST line reports —
            // where the fragment ENDS — and everything that resolves a position reads spans
            // instead, which name their own paragraphs. `pushLineCaretStops` reads `start`
            // from here only to dedupe a continuation line's first stop, and a merged
            // fragment's lines are compared against their own segment starts anyway.
            mergedLines[mergedLines.length - 1]!.range
          : {
              paragraphId,
              start: fragmentStart,
              end: pending[pending.length - 1]!.range.end,
            },
        props,
        styleId: entry.styleId,
        outlineLevel: entry.outlineLevel,
        alignment: entry.alignment,
        spacing: { before: fragmentBefore, after: appliedAfter },
        indent,
        // A collapsed section mark takes no height, so it paints no rules (§17.3.1.24).
        ...(bottomBorderRecord && !collapsedMark ? { bottomBorder: bottomBorderRecord } : {}),
        ...(strokes.length > 0 && !collapsedMark ? { borders: strokes } : {}),
        ...(collapsedMark ? {} : undrawn),
        ...(collapsedMark || keptBreakLine || markPastBottom ? { outOfFlow: true as const } : {}),
        ...(shading === undefined || collapsedMark
          ? {}
          : {
              shading,
              // Shading (§17.3.1.31) fills from rule to rule, `w:space` padding included,
              // and through the spacing between paragraphs that paint the same fill
              // (`paragraphFillBox`). Borders paint after it, so the frame is never covered.
              shadingBox: atKeptBreakY(
                fillBox,
                keptBreakLine ? { y: keptBreakY, clip: pageContentClip() } : undefined
              ),
            }),
        tabStops: entry.tabStops,
        ...(marker ? { marker } : {}),
        // Final fragment only — a paragraph split across pages must not draw two pilcrows —
        // and `all-markup` only, as attribution draws in All Markup alone. The record's
        // own declaration carries the rest of the reasoning.
        ...(isLast ? { paragraphEnd: true as const } : {}),
        ...(isLast && showsMarkup ? markRevisionFields(markRevisions, markFormatRevision) : {}),
        ...(isLast && markChangeSites.length > 0 ? { markChangeSites } : {}),
        lines: mergedLines ?? pending,
        ...emptyParagraphStyleFields(pending, markRunProperties, styleCascade?.themeFonts, isLast),
        box: { x: regionX + indent.left, y: top, width: available, height },
      };
      if (options.session && !mergedLines)
        rememberSingleOwner(publishedFragment, !paragraphHasAnchors);
      if (frame) paragraphFrames.add(frame, publishedFragment, frameStart?.groupId, index);
      else pageFragments.push(publishedFragment);
      const anchorRange = {
        start: fragmentIndex === 0 ? 0 : fragmentStart,
        end: isLast ? Infinity : pending[pending.length - 1]!.range.end,
      };
      if (!frame && paragraphHasAnchors && holdsDrawingIn(entry.paragraph, anchorRange)) {
        const anchorFrame = fragmentAnchorFrame({
          pending,
          top,
          height,
          column: { x: regionX, width: columnWidth() },
          indentLeft: indent.left,
          available,
          displacement: paragraphDrawingWrap.displacement(pages.length, paragraphId),
          bandSkip: bandSkip(),
          lineBeforeBandPush: lineAnchorsBeforeBandPush,
        });
        publishPictures(
          entry.paragraph,
          { box: anchorFrame.paragraphBox, lines: anchorFrame.lines },
          anchorColumnBox(anchorFrame.paragraphBox),
          anchorRange,
          hasCompatibilityRule(options.compatibilityMode, 'columnOffsetsBesideSquare')
            ? pageExclusionZones()
            : undefined
        );
      }
      fragmentIndex += 1;
      fragmentStart = pending[pending.length - 1]!.range.end;
      pending = [];
      fragmentBefore = 0;
      fragmentTopExtent = 0;
    };

    // First line of this paragraph on the CURRENT page: the anchor a keep rule retreats to.
    // Not always 0 — a paragraph already cut by a page boundary keeps what it kept. Each
    // retreat moves a line onto a later page, so the walk terminates; `maxRetreats` guards a
    // future rule that could cycle, and fails OPEN at the natural break rather than throwing.
    let fragmentFirstLine = 0;
    let retreats = 0;
    let maxRetreats = lines.length + KEEP_BREAK_RETRY_ALLOWANCE;
    let emptyFurnitureAdvances = 0;

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      let pendingLine = lines[lineIndex]!;
      const isLastLine = lineIndex === lines.length - 1;
      // Spacing-after stays out of the fit budget (firstTail note above), except above notes.
      const tail = isLastLine ? borderExtent + closingAfter(pendingLine) : 0;
      const bandAfter = isLastLine
        ? floatingBandSpaceAfter(options.compatibilityMode, spacing.after)
        : 0;
      if (lineIndex === fragmentFirstLine) {
        fragmentParagraphStartY = cursorY;
      }
      const skipBefore = frame
        ? 0
        : placementSkipBefore(
            entry,
            index,
            lines,
            lineIndex,
            fragmentFirstLine,
            fragmentParagraphStartY,
            pendingLine,
            appliedSkipByLineIndex,
            fragmentBefore,
            bandAfter,
            fragmentIndex === 0 ? ownTableBefore : 0
          );
      // Auto spacing below the glyph band may cross the bottom text margin, not a footnote
      // area. The painted line keeps its full box; only the pagination budget drops it.
      // An empty anchor's own clearance moves its mark, not the anchor onto another sheet.
      const lineExtent =
        (pendingLine.anchorClearanceBefore ?? skipBefore) +
        Math.max(0, pendingLine.height - droppedBelow(pendingLine)) +
        tail;
      // A leading page break's empty line stays: the break itself opens the next sheet.
      keptBreakLine =
        !frame && lineIndex === 0 && cursorY + lineExtent > contentHeight() && leadingBreak();
      // An own object that cannot end at the bottom margin takes its line to the next column.
      const anchorMoves =
        (pending.length > 0 || regionHasFragments() || columnRegionTop > 0) &&
        pageFit.moves(
          pendingLine,
          isLastLine,
          () => anchorParagraphY(pending.length > 0 ? undefined : skipBefore),
          cursorY + skipBefore - (pending.length > 0 ? 0 : fragmentBefore + fragmentTopExtent),
          pending.length > 0 ? 0 : fragmentBefore + fragmentTopExtent
        );
      // An intrinsically oversized line cannot fit another empty sheet; publish it once.
      const overflowsPage =
        lineIndex === keepTailAt ||
        (!frame &&
          (cursorY + lineExtent > contentHeight() || anchorMoves) &&
          !holdsSheet() &&
          !keptBreakLine &&
          (pending.length > 0 ||
            pageFragments.length > 0 ||
            columnRegionTop > 0 ||
            ((pages.length > 0 || (furnitureHasWrap && skipBefore > 0)) &&
              ownBandSkip(entry, index, lines, lineIndex, fragmentParagraphStartY, fragmentBefore) +
                Math.max(0, pendingLine.height - pendingLine.trailingSpacing) +
                tail <=
                contentHeight())));
      if (overflowsPage) {
        // A floating table that the previous pass placed beside this anchor stays there when
        // its band pushes the anchor on: only the anchor moves to the next column or page.
        const first = lineIndex === 0 && fragmentIndex === 0 && !frame;
        if (first && ownTableStays(paragraphId, lineExtent - skipBefore))
          noteAnchor(paragraphId, cursorY);
        if (
          !regionHasFragments() &&
          skipBefore > 0 &&
          pageExclusionZones().some((zone) => zone.sourceKind === 'furniture') &&
          ++emptyFurnitureAdvances > MAX_DRAWING_EXCLUSION_REFLOW_PASSES * columnCount
        ) {
          throw new DrawingExclusionConvergenceError(
            'wrapping page furniture leaves no room for body content'
          );
        }
        // The earlier section still occupies the page above a continuous section.
        const alone = columnRegionTop === 0 && !regionHasFragments();
        const breakAt =
          retreats < maxRetreats
            ? adjustedBreakIndex(lineIndex, fragmentFirstLine, lines.length, keeps, alone)
            : lineIndex;
        const retreated = breakAt < lineIndex;
        // Un-placing hands line ids BACK: a line re-placed on the next page must carry the id
        // it already took, or every id below it is out of step with a clean pass.
        for (let back = lineIndex; back > breakAt; back -= 1) {
          const removed = pending.pop()!;
          const removedSkip =
            appliedSkipByLineIndex.get(back - 1) ?? lines[back - 1]!.exclusionSkipBefore ?? 0;
          appliedSkipByLineIndex.delete(back - 1);
          cursorY -= removed.box.height + removedSkip;
          lineCounter -= 1;
        }
        // Moving WHOLE carries the top rule. So does an own object that takes the first line along.
        const movesWhole =
          (retreated || anchorMoves) && pending.length === 0 && fragmentIndex === 0;
        const nextOffset = lines[breakAt]!.start;
        const priorColumnWidth = columnWidth();
        const priorPageHadExclusions = pageExclusionZones().length > 0;
        // An anchor that keeps or widow rules move whole leaves its own table here as well.
        if (movesWhole && retreated && !frame && ownTableStays(paragraphId, lines[0]!.height))
          noteAnchor(paragraphId, cursorY);
        // The section opening collapses with nothing when it leaves its first column empty.
        const before = columnIndex > 0 || regionHasFragments() ? collapsedBefore : spacing.before;
        flushFragment(false);
        advanceColumn();
        // As in `columnOpeningSpaceAfter`, a later column keeps the space and a page top drops it.
        fragmentBefore = movesWhole && retreated && columnRegionTop > 0 ? before : 0;
        if (!movesWhole) fragmentTopExtent = 0;
        cursorY += fragmentBefore + fragmentTopExtent;
        if (
          columnWidth() !== priorColumnWidth ||
          priorPageHadExclusions ||
          pageExclusionZones().length > 0
        ) {
          // The remaining model text sees the new page's bands even when its
          // column width is unchanged. Old wrap advances and vertical skips are
          // placement-specific and cannot travel with a pre-broken line.
          rebreakInCurrentColumn({
            startOffset: nextOffset,
            placedParagraphStartY: cursorY,
            placedSpaceBefore: fragmentBefore,
          });
          keepTailAt = keepChains.tailFrom(index, lines, 0, cursorY, contentHeight());
          appliedSkipByLineIndex.clear();
          maxRetreats = Math.max(maxRetreats, lines.length + KEEP_BREAK_RETRY_ALLOWANCE);
          fragmentFirstLine = 0;
          if (retreated) retreats += 1;
          lineIndex = -1;
          continue;
        }
        fragmentFirstLine = breakAt;
        fragmentParagraphStartY = cursorY;
        keepTailAt = keepChains.tailFrom(index, lines, breakAt, cursorY, contentHeight());
        if (retreated || (columnRegionTop > 0 && cursorY + lineExtent > contentHeight())) {
          if (retreated) retreats += 1;
          lineIndex = breakAt - 1;
          continue;
        }
      }
      emptyFurnitureAdvances = 0;
      const columnX = columnLeft();
      appliedSkipByLineIndex.set(lineIndex, skipBefore);
      if (skipBefore > 0)
        earlierLinePush.note(
          pages.length,
          flowColumnIndex,
          paragraphId,
          cursorY,
          heightForWrap(pendingLine) + bandAfter,
          skipBefore,
          pageExclusionZones()
        );
      cursorY += skipBefore;
      // Inside the band, so the page's notes and furniture still see the body where it ends.
      if (keptBreakLine) {
        keptBreakY = cursorY;
        cursorY = Math.min(cursorY, Math.max(0, contentHeight() - pendingLine.height));
      }
      const opensPage = cursorY === 0 && pending.length === 0 && !regionHasFragments();
      pendingLine = pageTopLine(pendingLine, entry.lineSpacing, styleCascade, opensPage);
      const { record, alignOffset } = placeBodyLine({
        pendingLine,
        paragraphId,
        lineIndex,
        isLastLine,
        y: cursorY,
        columnX,
        indentLeft: indent.left,
        available,
        rtl,
        alignment,
        props: entry.props,
        styleCascade,
        measurer,
        spaceBefore: pending.length ? 0 : fragmentBefore + Math.min(fragmentTopExtent, ruleExtent),
        spaceAfter: borderExtent + spacing.after + groupOpeningGapPt(boundaryBelow),
        clipDrawing: clipLineDrawing,
      });
      lineCounter += 1;
      if (pending.length === 0) {
        fragmentFirstLineSkip = skipBefore;
        fragmentFirstAlignOffset = listMarkerLineOffset(
          alignOffset,
          Math.max(1, available - (pendingLine.firstLineOffset ?? 0))
        );
      }
      pending.push(record);
      cursorY += pendingLine.height;
      // An own object that still crosses the bottom margin here ends the page after its line.
      const opening = pending.length > 1 ? 0 : fragmentBefore + fragmentTopExtent;
      const lineY = record.box.y - opening;
      if (
        !frame &&
        pageFit.crosses(pendingLine, isLastLine, () => anchorParagraphY(), lineY, opening)
      )
        cursorY = Math.max(cursorY, contentHeight());
      if (pendingLine.columnBreakAfter) {
        const priorColumnWidth = columnWidth();
        const priorPageHadExclusions = pageExclusionZones().length > 0;
        flushFragment(isLastLine);
        advanceColumn();
        const next = lines[lineIndex + 1];
        openAfterBreak(!next || holdsOnlyPageBreak(next) || holdsOnlyColumnBreak(next));
        if (
          !isLastLine &&
          (columnWidth() !== priorColumnWidth ||
            priorPageHadExclusions ||
            pageExclusionZones().length > 0)
        ) {
          rebreakInCurrentColumn({ startOffset: pendingLine.end, placedParagraphStartY: cursorY });
          appliedSkipByLineIndex.clear();
          maxRetreats = Math.max(maxRetreats, lines.length + KEEP_BREAK_RETRY_ALLOWANCE);
          fragmentFirstLine = 0;
          lineIndex = -1;
          continue;
        }
        fragmentFirstLine = lineIndex + 1;
      } else if (pendingLine.pageBreakAfter) {
        const priorPageHadExclusions = pageExclusionZones().length > 0;
        flushFragment(isLastLine);
        // Keep the empty section mark with its break when the next section opens a sheet.
        if (isLastLine && options.markJoinsBreakSheet && !frame && emptySectionMarkAt(index + 1)) {
          markOnBreakSheet = true;
        } else flushPage();
        // The text starts on this sheet, so its space after collapses with the next paragraph.
        openAfterBreak(isLastLine || holdsOnlyPageBreak(lines[lineIndex + 1]!));
        if (!isLastLine && (priorPageHadExclusions || pageExclusionZones().length > 0)) {
          rebreakInCurrentColumn({ startOffset: pendingLine.end, placedParagraphStartY: cursorY });
          appliedSkipByLineIndex.clear();
          maxRetreats = Math.max(maxRetreats, lines.length + KEEP_BREAK_RETRY_ALLOWANCE);
          fragmentFirstLine = 0;
          lineIndex = -1;
          continue;
        }
        // An explicit break is the author's cut; the keep rules apply afresh after it.
        fragmentFirstLine = lineIndex + 1;
      }
    }
    flushFragment(true);
    releasePlacedBreaks(paragraphId);
    previousSpaceAfter = collapsingSpaceAfter(endedWithPageBreak ? 0 : spacing.after, styleCascade);
    if (savedFrameFlow) {
      cursorY = savedFrameFlow.cursorY;
      // The next paragraph's space before collapses against a collapsed mark's space after.
      const own = collapsingSpaceAfter(authoredSpacing.after, styleCascade);
      const carried = savedFrameFlow.previousSpaceAfter;
      previousSpaceAfter = collapsedMark ? markCarriedAfter(paragraph, own, carried) : carried;
      firstParagraphOfSection = savedFrameFlow.firstParagraphOfSection;
    }
  }
  const ended = !converged && stoppedAt === undefined;
  if (ended) publishParagraphFrames('', cursorY);

  // A terminal checkpoint lets a new final paragraph resume after the old last block.
  if (ended) checkpoints[prepared.length] = checkpointNow();

  // Captured BEFORE the terminal flush, which zeroes the cursor. A converged pass stopped
  // early and never walked the tail, so its end state is the one the previous pass stored.
  // Floats on the last sheet do not move it: a section continuing there wraps around them.
  let endCursorY = converged && session ? session.endCursorY : cursorY;
  const endSpaceAfter = converged && session ? session.endSpaceAfter : previousSpaceAfter;
  // The terminal flush closes the page the flow was still filling. When it does NOT run,
  // the last page was already closed by a page break and the cursor sits at the top of a
  // sheet that was never opened — nothing may be appended to what is in `pages`.
  const flushesOpenPage =
    ended && (pageFragments.length > 0 || floatSignals.length > 0 || pages.length === 0);
  const endsOpenPage = converged && session ? session.endsOpenPage : flushesOpenPage;

  if (flushesOpenPage) {
    flushPage();
    endCursorY = Math.max(
      endCursorY,
      positionedFrameBottom(pages.at(-1)!.fragments, pages.at(-1)!.contentBox.height)
    );
  }
  while (ended && (textCarry.pending || pageFragments.length > 0)) flushPage();
  let terminalFlushAttempts = 0;
  const maxTerminalFlushAttempts = MAX_ANCHOR_PAGE_DEFERRALS * 4 + 8;
  while (
    stoppedAt === undefined &&
    (pendingAnchoredDrawings.length > 0 || deferredAnchoredDrawings.length > 0) &&
    terminalFlushAttempts < maxTerminalFlushAttempts
  ) {
    terminalFlushAttempts += 1;
    if (pendingAnchoredDrawings.length === 0) carryDeferredToNextPage();
    flushPage();
  }
  if (stoppedAt === undefined && deferredAnchoredDrawings.length > 0) {
    pendingAnchoredDrawings.push(
      ...deferredAnchoredDrawings.map((drawing) =>
        withAnchoredDrawingLayoutFallback(drawing, 'page-defer-exhausted')
      )
    );
    deferredAnchoredDrawings = [];
    flushPage();
  }
  // Entries this pass never asked for are gone from the document or changed context; holding
  // them would let the cache grow with the session rather than with the document.
  // Retain by the keys of every paragraph in the DOCUMENT, not just those this pass
  // re-placed: a resumed pass never visits the prefix, and evicting its entries would make
  // the next full pass measure the whole document again.
  publishRetainedKeys();
  markBodyOnlyPages(pages);
  const layout: SemanticLayout = {
    revision,
    pages,
    ...(options.displayMode ? { displayMode: options.displayMode } : {}),
  };
  if (session) {
    session.previous = layout;
    session.checkpoints = converged
      ? convergedCheckpoints(checkpoints, session.checkpoints, {
          at: convergedAt,
          removedBlocks: session.keys.length - prepared.length,
          pageDelta: convergedPageDelta,
        })
      : checkpoints;
    // A table edit can resume here. Keep the prefix we just published.
    if (replacedOpening) session.checkpoints[convergedAt] = checkpoints[convergedAt]!;
    session.keys = stoppedAt === undefined ? flowKeys : stoppedFlowKeys(flowKeys, stoppedAt);
    reserveResume.publish(session, pages.length);
    session.producer = producer;
    session.parityDependent = nextParityDependent(
      session.parityDependent,
      usedPageParity || furniture?.evenAndOddHeaders === true,
      startIndex === 0 && !converged && !rejoined
    );
    session.startPageParity = startPageParity;
    session.startLineCounter = lineCounterStart;
    session.endLineCounter = lineCounter;
    session.endCursorY = endCursorY;
    session.endSpaceAfter = endSpaceAfter;
    session.endsOpenPage = endsOpenPage;
    session.stats = {
      placed,
      total: prepared.length,
      reusedPages,
      fullPasses: session.stats.fullPasses + (startIndex === 0 ? 1 : 0),
    };
  }
  return {
    layout,
    pages,
    unchangedPageCount: checkpoints[firstChanged]?.pageCount ?? 0,
    reusedTailStart,
    lineCounter,
    endCursorY,
    endSpaceAfter,
    endsOpenPage,
    overflowShellAt,
    ...(stoppedAt === undefined ? {} : { stopped: true }),
  };
}

function layoutBlocksWithGeometrySteps(
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions
): LayoutSteps<BlockLayoutResult> {
  return layoutWithFurnitureRetry(bodies, revision, options, layoutBlocksPass);
}

export * from './semantic-layout-exports.ts';
