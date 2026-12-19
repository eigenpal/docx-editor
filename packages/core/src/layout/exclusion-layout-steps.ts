// Layout under the exclusion zones that anchored drawings, paragraph frames and floating tables
// produce. Moving one moves the text that wraps around it, which can move it again, so the
// blocks are laid out until the zones settle. Steps, so a long pass may pause; see
// `layout-steps.ts`.

import { exclusionColumnLayoutOf, exclusionSourceOrderOf } from './exclusion-collection-inputs.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createDrawingExclusionPasses,
  exclusionZoneChangeCount,
  type CyclePlacement,
} from './drawing-exclusion-passes.ts';
import {
  collectExclusionZonesByPage,
  type ExclusionColumnLayout,
  DrawingExclusionConvergenceError,
  exclusionMapsEqual,
  MAX_DRAWING_EXCLUSION_REFLOW_PASSES,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import { noteExclusionLayoutPass } from './exclusion-pass-observer.ts';
import { knownDrawingFreeBlocks } from './inline-drawing-source.ts';
import {
  createFollowingAnchorTops,
  driftSettles,
  followingDrift,
  type FollowingDrift,
} from './following-anchor-tops.ts';
import { refusalRetriesWithoutHiddenFurniture } from './furniture-drawing-exclusion.ts';
import { createLayoutSession, replaceLayoutSession, type LayoutSession } from './layout-session.ts';
import type { LayoutSteps } from './layout-steps.ts';
import * as frameWrap from './paragraph-frame-exclusion.ts';
import { DEFAULT_REVISION_DISPLAY_MODE } from './revision-projection.ts';
import type { PageRecord } from './semantic-records.ts';
import type { ResolvedSectionColumns } from './section-columns.ts';
import * as tableWrap from './table-float-exclusion.ts';
import {
  markResultUnsettled,
  markSessionUnsettled,
  takeSessionUnsettled,
} from './unsettled-exclusion-layout.ts';
import type { BlockLayoutResult } from './column-balance-layout.ts';
import type { BlockLayoutOptions } from './semantic-layout-options.ts';

/**
 * Zone maps memoized on the pages array plus every input that can move a zone.
 *
 * The wrap-exclusion wrapper collects zones from each section's PREVIOUS pages before every
 * pass, and a multi-section document runs that wrapper once per section per keystroke — for
 * unchanged sections the pages array comes back by identity, so the collection is a replay.
 * The column layout is a fresh object per call, so it keys by content, not identity.
 */
interface ExclusionZonesMemoEntry {
  readonly drawingLayout: BlockLayoutOptions['inlineDrawingLayout'];
  readonly drawingLayoutEpoch: string | undefined;
  readonly drawingSourceOrder: ReadonlyMap<string, number> | undefined;
  readonly columnToken: string;
  readonly zones: ReadonlyMap<number, readonly ExclusionZone[]>;
}

const exclusionZonesByPageMemos = new WeakMap<readonly PageRecord[], ExclusionZonesMemoEntry>();

function columnLayoutToken(layout: ExclusionColumnLayout): string {
  return `${layout.columnCount};${layout.columnGapPt};${layout.contentWidth};${(layout.columnLefts ?? []).join(',')};${(layout.columnWidths ?? []).join(',')}`;
}

// The same pages also fix the positions of w:tblpPr (CT_TblPPr, ECMA-376
// Part 1 §17.4.57) and w:framePr (CT_FramePr, §17.3.1.11). Include both in
// the saved zones so a keystroke does not scan every unchanged section again.
function collectFlowZones(
  pages: readonly PageRecord[],
  options: BlockLayoutOptions,
  columns: ExclusionColumnLayout,
  memoized: boolean
): ReadonlyMap<number, readonly ExclusionZone[]> {
  const { inlineDrawingLayout: drawingLayout, drawingLayoutEpoch, drawingSourceOrder } = options;
  const columnToken = memoized ? columnLayoutToken(columns) : '';
  const cached = memoized && exclusionZonesByPageMemos.get(pages);
  if (
    cached &&
    cached.drawingLayout === drawingLayout &&
    cached.drawingLayoutEpoch === drawingLayoutEpoch &&
    cached.drawingSourceOrder === drawingSourceOrder &&
    cached.columnToken === columnToken
  )
    return cached.zones;
  const drawingZones = drawingLayout
    ? collectExclusionZonesByPage(
        pages,
        drawingLayout,
        columns.contentWidth,
        exclusionSourceOrderOf(options),
        columns
      )
    : new Map<number, readonly ExclusionZone[]>();
  const zones = frameWrap.addParagraphFrameExclusions(
    pages,
    tableWrap.addFloatingTableExclusions(pages, drawingZones, columns),
    columns
  );
  if (memoized)
    exclusionZonesByPageMemos.set(pages, {
      drawingLayout,
      drawingLayoutEpoch,
      drawingSourceOrder,
      columnToken,
      zones,
    });
  return zones;
}

/**
 * A partial w:footnoteReference pass (CT_FtnEdnRef, §17.11.14) can end
 * before a later w:tblpPr (CT_TblPPr, §17.4.57). Such tables only wrap
 * text on their own page. Floating cell admission looks ahead at drawing
 * zones but excludes tables (hasEarlierCellExclusions). Keep every page
 * the probe touched, including pages it tried and then abandoned.
 */
function onlyUnreadTablesRemoved(
  bodies: readonly OoxmlElement[],
  previous: ReadonlyMap<number, readonly ExclusionZone[]>,
  next: ReadonlyMap<number, readonly ExclusionZone[]>,
  keptPages: number,
  last: number
): boolean {
  if (!next.size || previous.size <= next.size) return false;
  // No zone may wrap text in the recomputed suffix. The terminal
  // anchor, in particular, can move when a partial story ends.
  for (const index of next.keys()) if (index >= keptPages) return false;
  if (bodies.at(-1)?.kind !== 'paragraph') return false;
  // A table still in this prefix can be waiting for its anchor.
  const present = new Set<string>();
  for (const block of bodies) if (block.kind === 'table') present.add('table:' + block.id);
  const kept = new Map(previous);
  for (const [index, zones] of previous) {
    if (
      index > last &&
      zones.every(
        (zone) =>
          zone.sourceKind === 'table' &&
          zone.sourceOrder >= bodies.length &&
          !present.has(zone.drawingNodeId)
      )
    )
      kept.delete(index);
  }
  return exclusionMapsEqual(kept, next);
}

// A cycle can publish displaced tables under a map different from the
// final positions. Only a fixed point proves the kept checkpoints.
const settledCheckpoints = new WeakSet<LayoutSession['checkpoints']>();
// When a cycle separates two w:tblpPr tables (CT_TblPPr, ECMA-376 Part 1
// §17.4.57), their final pages omit the temporary band that moved the later
// anchor. Reusing those pages after an edit can keep the earlier table on
// a page where its anchor no longer fits.
const splitTableCheckpoints = new WeakSet<LayoutSession['checkpoints']>();
// The frame check reads only immutable page boxes and their paragraph fragments.
const admittedFrames = new WeakSet<readonly PageRecord[]>();

/** Extra full-document layouts after the reflow pass budget to detect a stable 2-cycle. */
const MAX_DRAWING_EXCLUSION_STABILIZATION_PASSES = 2;

/**
 * Hard ceiling for a reflow that is still settling. Objects positioned against text that
 * wraps the object before them form a chain, and each pass settles about one more link, so a
 * long chain needs more passes than the ordinary budget. The extension runs only while the
 * passes keep reaching fewer changed zones.
 */
const MAX_DRAWING_EXCLUSION_SETTLING_PASSES = 64;
let reflowPassLimit = MAX_DRAWING_EXCLUSION_REFLOW_PASSES;
let settlingPassLimit = MAX_DRAWING_EXCLUSION_SETTLING_PASSES;

/**
 * Lowers the pass budget and the settling ceiling until the returned function runs, so a test
 * reaches them with a small document. @internal
 */
export function limitExclusionPassesForTest(reflow: number, settling: number): () => void {
  reflowPassLimit = reflow;
  settlingPassLimit = settling;
  return () => {
    reflowPassLimit = MAX_DRAWING_EXCLUSION_REFLOW_PASSES;
    settlingPassLimit = MAX_DRAWING_EXCLUSION_SETTLING_PASSES;
  };
}

/**
 * The first pass of a settle that may move the zones of following pictures
 * (`following-anchor-tops.ts`). The passes before it are ordinary passes: they move nothing, and
 * the drift between their maps decides whether passes may move zones (`driftSettles`). A
 * document that settles or cycles within them settles as before.
 */
const FIRST_MOVING_PASS = 5;

/**
 * The passes a window of moves spans. One move settles a chain on each page, because every break
 * of that pass predicts from paragraph tops the same pass placed. A line that the move pushes
 * over a page bottom needs one more. A pass that moved a zone never publishes: the ordinary
 * passes after it check the result, and two of them that again show a chain settling grant one
 * more window, up to `MAX_MOVING_WINDOWS`.
 */
const MOVING_WINDOW_PASSES = 2;
const MAX_MOVING_WINDOWS = 3;

/** Passes a settling reflow may run without a new low of changed zones. */
const SETTLING_PASSES_WITHOUT_PROGRESS = 4;

type OnePass = (
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions
) => LayoutSteps<BlockLayoutResult>;

/**
 * The converged layout of `bodies` under their exclusion zones, or null when nothing in them
 * produces zones (the caller then lays them out once). `layout` is one ordinary pass. An edit
 * starts from the zones of the session's previous pages; see `settleExclusionLayout`.
 */
export function convergeExclusionLayout(
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions,
  columns: ResolvedSectionColumns,
  contentWidthForReflow: number,
  layout: OnePass
): LayoutSteps<BlockLayoutResult | null> {
  return settleExclusionLayout(bodies, revision, options, columns, contentWidthForReflow, layout, {
    seedFromPrevious: true,
  });
}

/**
 * `convergeExclusionLayout`, with pass zero laid out under the zones of the session's previous
 * pages when `seedFromPrevious` holds. A seeded reflow that ends in a cycle, or runs out of
 * passes, settles again from scratch: where a reflow enters a cycle decides which of its maps
 * it publishes under, and an edit must lay out like a fresh layout. An edit that enters a
 * cycle pays for that settle (measured on `page-framed-cycle.test.ts`: 7 passes, against 4 for
 * a fresh layout); later edits that leave the cycle alone keep the one seeded pass.
 *
 * With `moveFollowingZones`, in a single-column flow, windows of passes from `FIRST_MOVING_PASS` on
 * may move the zones of the pictures that a paragraph's last lines wrap to
 * where that pass places them (`following-anchor-tops.ts`). They do so only when the ordinary
 * passes before them show one chain settling a link at a time (`driftSettles`). A pass that moved a zone
 * never publishes and leaves no map in the cycle history: the ordinary passes after it check the
 * result. Where ordinary passes have more than one fixed point, a move may reach another of
 * them; each is a layout whose wrap matches where its pictures sit.
 */
function* settleExclusionLayout(
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions,
  columns: ResolvedSectionColumns,
  contentWidthForReflow: number,
  layout: OnePass,
  {
    seedFromPrevious,
    moveFollowingZones = true,
    // Read once per layout, so a fresh settle after a seeded one uses the same limits.
    limits = { reflow: reflowPassLimit, settling: settlingPassLimit },
  }: {
    readonly seedFromPrevious: boolean;
    readonly moveFollowingZones?: boolean;
    readonly limits?: { readonly reflow: number; readonly settling: number };
  }
): LayoutSteps<BlockLayoutResult | null> {
  if (options.drawingExclusionPass !== undefined || options.drawingExclusionConverged) return null;
  // A drawing provider is shared across sections. A drawing-free section
  // can still wrap around w:framePr (CT_FramePr, ECMA-376 Part 1
  // §17.3.1.11) or w:tblpPr (CT_TblPPr, §17.4.57).
  if (
    (!options.inlineDrawingLayout || knownDrawingFreeBlocks(bodies)) &&
    !frameWrap.hasParagraphFrames(bodies, options.styleCascade) &&
    !(yield* tableWrap.hasFloatingTablesSteps(
      bodies,
      contentWidthForReflow,
      options.styleCascade,
      options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
      options.revisionAuthorFilter,
      options.compatibilityMode
    ))
  )
    return null;
  const exclusionColumnLayout = exclusionColumnLayoutOf(columns, contentWidthForReflow);
  const collectZones = (pages: readonly PageRecord[], memoized = false) =>
    collectFlowZones(pages, options, exclusionColumnLayout, memoized);
  let zonesByPage: ReadonlyMap<number, readonly ExclusionZone[]> = new Map();
  let result: BlockLayoutResult | null = null;
  let converged = false;
  let cycleFallback: CyclePlacement['fallback'];
  const exclusionPasses = createDrawingExclusionPasses(
    bodies,
    options.inlineDrawingLayout,
    limits.reflow,
    options.compatibilityMode
  );
  let passCount = 0;
  let lastCandidateSession: LayoutSession | undefined;
  // Where each pass placed the pictures that the paragraph before them wraps. Single-column
  // flow only: a prediction names a page, not a column, and each trial of a balance search is a
  // settle of its own, where a failed move would cost every trial.
  const followingTops =
    moveFollowingZones && columns.count === 1 && !options.columnBalanceTrial
      ? createFollowingAnchorTops()
      : undefined;
  /** Whether the pass just laid out moved a zone. */
  let movedThisPass = false;
  /** The drift the pass before showed, and whether two passes showed one chain settling. */
  let lastDrift: FollowingDrift | undefined;
  /** Passes left that may move zones, and the windows of such passes granted so far. */
  let movingPassesLeft = 0;
  let movingWindows = 0;
  /** One pass; `predicts` on the seeded pass and the reflow loop's, whose moves it checks. */
  function* layoutExclusionCandidate(
    candidateOptions: BlockLayoutOptions,
    predicts = false
  ): LayoutSteps<BlockLayoutResult> {
    noteExclusionLayoutPass();
    passCount += 1;
    lastCandidateSession = candidateOptions.session;
    const tops = predicts ? followingTops : undefined;
    const mayMove = tops !== undefined && movingPassesLeft > 0;
    if (mayMove) movingPassesLeft -= 1;
    tops?.beginPass(candidateOptions.drawingExclusionZonesByPage, mayMove);
    const candidate = yield* layout(bodies, revision, {
      ...candidateOptions,
      followingAnchorTops: tops,
    });
    movedThisPass = tops?.moved ?? false;
    return candidate;
  }
  function* fallbackUnplaceableFrames(
    candidate: BlockLayoutResult
  ): LayoutSteps<BlockLayoutResult | null> {
    if (admittedFrames.has(candidate.pages)) return null;
    const ids = frameWrap.unplaceableParagraphFrameIds(candidate.pages);
    if (ids.size === 0) {
      admittedFrames.add(candidate.pages);
      return null;
    }
    // IDs only accumulate. After three admission rounds, ordinary flow handles all
    // remaining frames, bounding recursive retries even with changing page reserves.
    const round = options.paragraphFrameFallbackRound ?? 0;
    const disabled = new Set(options.disabledParagraphFrameIds);
    for (const id of round >= 3
      ? frameWrap.unplaceableParagraphFrameIds(candidate.pages, true)
      : ids)
      disabled.add(id);
    const coldSession = options.session ? createLayoutSession() : undefined;
    const fallback = yield* layout(bodies, revision, {
      ...options,
      session: coldSession,
      disabledParagraphFrameIds: disabled,
      paragraphFrameFallbackRound: round + 1,
    });
    if (options.session && coldSession) replaceLayoutSession(options.session, coldSession);
    return fallback;
  }
  const previousPages = seedFromPrevious ? options.session?.previous?.pages : undefined;
  // Taken by every seeded settle, so a mark never outlives the layout it describes.
  const previousUnsettled =
    seedFromPrevious &&
    options.session !== undefined &&
    takeSessionUnsettled(options.session) &&
    previousPages !== undefined;
  const settleFresh = (): LayoutSteps<BlockLayoutResult | null> =>
    settleExclusionLayout(bodies, revision, options, columns, contentWidthForReflow, layout, {
      seedFromPrevious: false,
      moveFollowingZones,
      limits,
    });
  const provenSeed = options.session && settledCheckpoints.has(options.session.checkpoints);
  const splitTables = options.session && splitTableCheckpoints.has(options.session.checkpoints);
  function settled(value: BlockLayoutResult): BlockLayoutResult {
    if (options.session) settledCheckpoints.add(options.session.checkpoints);
    return value;
  }
  if (previousPages) {
    zonesByPage = collectZones(previousPages, true);
    const priorZoneReads =
      provenSeed &&
      options.noteRoundBlockLimit !== undefined &&
      zonesByPage.size > 1 &&
      exclusionPasses.passIndex(0) === 0
        ? { first: Infinity, last: -1 }
        : undefined;
    result = yield* layoutExclusionCandidate(
      {
        ...options,
        drawingExclusionPass: 0,
        drawingExclusionZonesByPage: zonesByPage,
        priorZoneReads,
      },
      true
    );
    const fallback = yield* fallbackUnplaceableFrames(result);
    if (fallback) return fallback;
    // A pass that hands the previous pages back BY IDENTITY was laid under `zonesByPage`
    // and re-collecting from the same page records under the same inputs reproduces the
    // same zones — the equality below is true by construction. Every no-change section of
    // a multi-section document takes this path on every keystroke.
    if (result.pages === previousPages) {
      if (previousUnsettled) {
        markResultUnsettled(result, passCount);
        markSessionUnsettled(options.session!);
      }
      return result;
    }
    // An unsettled layout is no fixed point to seed from (`unsettled-exclusion-layout.ts`).
    if (previousUnsettled || splitTables) return yield* settleFresh();
    const nextZones = collectZones(result.pages, true);
    // The seeded pass moves no zone: no pass before it in this settle recorded a prediction.
    if (exclusionMapsEqual(zonesByPage, nextZones)) return provenSeed ? settled(result) : result;
    if (
      priorZoneReads &&
      priorZoneReads.last >= 0 &&
      options.session &&
      options.session.stats.placed > 0 &&
      onlyUnreadTablesRemoved(
        bodies,
        zonesByPage,
        nextZones,
        Math.min(priorZoneReads.first, options.session.stats.reusedPages),
        Math.max(result.pages.length - 1, priorZoneReads.last)
      )
    )
      return settled(result);
    // A return to the seeded map is a cycle too.
    exclusionPasses.remember(zonesByPage);
    zonesByPage = new Map(nextZones);
    exclusionPasses.remember(nextZones);
  }
  // The common document has an image-layout port but no exclusion-producing anchors. Build
  // pass zero with a disposable session so that, when its collected zone map is empty, that
  // very pass is publishable and can seed the caller's incremental state. Previously the
  // engine retained this complete probe while constructing an identical final layout.
  const publishCandidate = (
    candidate: BlockLayoutResult,
    candidateSession: LayoutSession | undefined
  ): BlockLayoutResult => {
    if (options.session && candidateSession)
      replaceLayoutSession(options.session, candidateSession);
    return candidate;
  };
  function* publishConverged(
    zones: ReadonlyMap<number, readonly ExclusionZone[]>,
    fallback?: CyclePlacement['fallback']
  ): LayoutSteps<BlockLayoutResult> {
    // The caller's session still owns pre-relay pages; resuming it could replay the seeded
    // geometry. Build the converged result cold, then replace the session atomically.
    const candidateSession = options.session ? createLayoutSession() : undefined;
    const candidate = yield* layoutExclusionCandidate({
      ...options,
      session: candidateSession,
      drawingExclusionConverged: true,
      drawingExclusionZonesByPage: zones,
    });
    if (fallback) {
      const retry = fallback(collectZones(candidate.pages), candidate.pages);
      if (retry) return yield* publishConverged(retry);
      if (candidateSession) splitTableCheckpoints.add(candidateSession.checkpoints);
    }
    return publishCandidate(candidate, candidateSession);
  }
  // A reflow that keeps reaching a new low of changed zones is still settling, even when one
  // pass moves a few more zones than the pass before it.
  let fewestChanges = Number.POSITIVE_INFINITY;
  let passesSinceFewest = 0;
  let settling = true;
  const noteChanges = (
    previous: ReadonlyMap<number, readonly ExclusionZone[]>,
    next: ReadonlyMap<number, readonly ExclusionZone[]>
  ): void => {
    // The first collection compares against no zones and says nothing about settling.
    if (previous.size === 0) return;
    const changes = exclusionZoneChangeCount(previous, next);
    if (changes < fewestChanges) {
      fewestChanges = changes;
      passesSinceFewest = 0;
    } else passesSinceFewest += 1;
    settling = passesSinceFewest < SETTLING_PASSES_WITHOUT_PROGRESS;
  };
  /**
   * Compares the zones a pass collected with `zonesByPage`, moves `zonesByPage` on, updates
   * `settling` (the stabilization loop's extension test), and says what the loop does next:
   * publish the pass (`stable`), settle again from scratch (`fresh`, a seeded reflow that
   * cycles), publish under `zonesByPage`, now the cycle's zones (`cycle`), or lay out once more
   * under `zonesByPage`, now the collected zones (`continue`).
   */
  const applyTransition = (
    nextZones: ReadonlyMap<number, readonly ExclusionZone[]>,
    stabilization: boolean
  ): 'stable' | 'fresh' | 'cycle' | 'continue' => {
    const transition = exclusionPasses.advance(zonesByPage, nextZones, stabilization);
    if (transition.kind === 'stable') return 'stable';
    noteChanges(zonesByPage, nextZones);
    if (transition.kind === 'cycle' && previousPages) return 'fresh';
    if (transition.kind === 'cycle') cycleFallback = transition.fallback;
    zonesByPage = transition.kind === 'cycle' ? transition.zones : new Map(nextZones);
    return transition.kind;
  };
  for (let pass = 0; pass < exclusionPasses.maxPasses; pass += 1) {
    const candidateSession = options.session ? createLayoutSession() : undefined;
    result = yield* layoutExclusionCandidate(
      {
        ...options,
        session: candidateSession,
        drawingExclusionPass: exclusionPasses.passIndex(pass),
        drawingExclusionZonesByPage: zonesByPage,
      },
      true
    );
    // A pass that moved a zone never publishes and leaves no map in the reflow's history: the
    // next pass lays out under the zones it collected, moves none, and goes on as any pass does.
    if (movedThisPass) {
      zonesByPage = collectZones(result.pages);
      continue;
    }
    const fallback = yield* fallbackUnplaceableFrames(result);
    if (fallback) return fallback;
    const nextZones = collectZones(result.pages);
    if (nextZones.size === 0) {
      // A candidate laid under seeded zones cannot publish merely because it collected none.
      if (pass === 0 && zonesByPage.size === 0) {
        return publishCandidate(result, candidateSession);
      }
      return yield* publishConverged(nextZones);
    }
    if (followingTops && movingPassesLeft === 0 && movingWindows < MAX_MOVING_WINDOWS) {
      const drift = followingDrift(zonesByPage, nextZones);
      if (
        passCount >= FIRST_MOVING_PASS - 1 &&
        drift !== undefined &&
        lastDrift !== undefined &&
        driftSettles(lastDrift, drift)
      ) {
        movingPassesLeft = MOVING_WINDOW_PASSES;
        movingWindows += 1;
        lastDrift = undefined;
      } else lastDrift = drift;
    }
    const verdict = applyTransition(nextZones, false);
    if (verdict === 'stable') return settled(publishCandidate(result, candidateSession));
    if (verdict === 'fresh') return yield* settleFresh();
    if (verdict === 'cycle') {
      converged = true;
      break;
    }
  }
  if (!converged) {
    for (
      let stab = 0;
      !converged &&
      (stab < MAX_DRAWING_EXCLUSION_STABILIZATION_PASSES ||
        (settling && exclusionPasses.maxPasses + stab < limits.settling));
      stab += 1
    ) {
      const candidateSession = options.session ? createLayoutSession() : undefined;
      result = yield* layoutExclusionCandidate({
        ...options,
        session: candidateSession,
        drawingExclusionPass: exclusionPasses.maxPasses + stab,
        drawingExclusionZonesByPage: zonesByPage,
      });
      const fallback = yield* fallbackUnplaceableFrames(result);
      if (fallback) return fallback;
      const nextZones = collectZones(result.pages);
      const verdict = applyTransition(nextZones, true);
      if (verdict === 'stable') return settled(publishCandidate(result, candidateSession));
      if (verdict === 'fresh') return yield* settleFresh();
      if (verdict === 'cycle') {
        converged = true;
        break;
      }
    }
  }
  if (!converged) {
    if (previousPages) return yield* settleFresh();
    // A column-balance trial treats a refusal as a band that does not fit, and the caller
    // first retries without hidden header and footer zones, which may settle.
    if (options.columnBalanceTrial || refusalRetriesWithoutHiddenFurniture(options))
      throw new DrawingExclusionConvergenceError(
        `wrap exclusion reflow did not settle in ${passCount} passes`
      );
    // Otherwise the last pass publishes: the document opens, and only the wrap that never
    // settled may sit off by a pass. Laying out once more under its zones is no closer.
    markResultUnsettled(result!, passCount);
    const published = publishCandidate(result!, lastCandidateSession);
    if (options.session) markSessionUnsettled(options.session);
    return published;
  }
  return yield* publishConverged(zonesByPage, cycleFallback);
}
