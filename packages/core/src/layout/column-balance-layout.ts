// Section-column balancing over the neutral semantic block-flow pass.

import { TWIPS_PER_POINT, type OoxmlElement } from '@docx-editor.dev/core/store';
import { drainLayoutSteps, type LayoutSteps } from './layout-steps.ts';
import type { RefFieldContext } from './field-ref.ts';
import type { ContinuedPageHost } from './continued-page-zones.ts';
import type { FollowingAnchorTops } from './following-anchor-tops.ts';
import type { LayoutSession } from './layout-session.ts';
import type { RaisedPictureRefusals } from './raised-picture-tables.ts';
import type { PageContentInsets, OverflowPageShell } from './page-furniture-insets.ts';
import type { SectionNeighbours } from './section-edge-neighbours.ts';
import { resolveSectionColumns, type ResolvedSectionColumns } from './section-columns.ts';
import { DEFAULT_SECTION_PROPERTIES, type SectionColumns } from './section-properties.ts';
import type {
  LayoutBox,
  LineRecord,
  PageGeometry,
  PageRecord,
  SemanticLayout,
} from './semantic-records.ts';
import { isOutOfFlowFragment } from './fragment-flow.ts';
import { resultUnsettled } from './unsettled-exclusion-layout.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { raisedFloatAnchors } from './balanced-float-anchors.ts';
import { TablePaginationError } from './semantic-table-layout.ts';

/** Result shared by ordinary and column-balanced block-flow passes. @internal */
export interface BlockLayoutResult {
  readonly layout: SemanticLayout;
  readonly pages: readonly PageRecord[];
  /** Section-local pages completed before the first block with changed flow inputs. */
  readonly unchangedPageCount?: number;
  /** First whole page returned at the same position from the previous layout. */
  readonly reusedTailStart?: number;
  readonly lineCounter: number;
  /** Used height of the LAST page's content column, for a section that continues onto it. */
  readonly endCursorY: number;
  /** Trailing paragraph spacing at the end of the flow, for adjacent-spacing collapse. */
  readonly endSpaceAfter: number;
  /** Whether the last page is the one the flow was still filling. */
  readonly endsOpenPage: boolean;
  /** The pass ended at a page and left out the blocks after it (`note-round-page-stop.ts`). */
  readonly stopped?: true;
  /** Resolve the content box and furniture for a note-overflow sheet at this document index. */
  readonly overflowShellAt: (
    documentPageIndex: number,
    box: LayoutBox,
    pageNumberShift?: number
  ) => OverflowPageShell;
}

/** Session state the balance search reads and publishes. */
type ColumnBalanceSession = Pick<
  LayoutSession,
  'balanceLimit' | 'previous' | 'endCursorY' | 'stats'
>;

/** Internal section-flow inputs layered over a host's semantic options. @internal */
export type BlockLayoutOptions<HostOptions extends object = object> = HostOptions & {
  readonly geometry: PageGeometry;
  readonly sectionColumns?: SectionColumns;
  readonly lineCounterStart?: number;
  readonly flowStartY?: number;
  readonly spaceBeforeCarry?: number;
  readonly pageIndexStart?: number;
  readonly furniturePageNumberStart?: number;
  /** The host sheet's content box when this section continues the previous one. */
  readonly continuedPageInsets?: PageContentInsets;
  /** The host sheet, whose furniture drawings and earlier floats the continued text wraps around. */
  readonly continuedPageFurniture?: ContinuedPageHost;
  /**
   * The section-local page that shows the `first` header and footer (`w:titlePg`). It is 1 when
   * a continued section leaves its host sheet empty, so its first own sheet is its first page.
   */
  readonly titlePageIndex?: 1;
  /** Balance a continuous section's columns instead of filling each to the page bottom. */
  readonly balanceColumns?: boolean;
  /** A continuous section follows, so an empty section-mark paragraph takes no flow height. */
  readonly sectionMarkCollapses?: boolean;
  /** Page-anchored floats of the next section, laid out after this section's mark. */
  readonly trailingHostFloats?: number;
  /**
   * A later section opens the next sheet, so an empty mark right after a page break stays on
   * the sheet the break closed.
   */
  readonly markJoinsBreakSheet?: boolean;
  /** Column bottom on the selected page, used by the bounded balance search. */
  readonly columnRegionBottom?: number;
  /** Section-local page selected for column balancing; defaults to the first page. */
  readonly columnRegionPage?: number;
  /**
   * The anchor tops that the raised floating tables on the balanced page keep from the
   * unbalanced layout (`raisedFloatKeepsUnbalancedPlace`), by table id.
   */
  readonly raisedFloatAnchors?: ReadonlyMap<string, number>;
  readonly compatibilityMode?: number;
  /**
   * Set on a balance search trial, which reads any layout refusal as a band that does not fit,
   * so a wrap reflow that does not settle refuses there instead of publishing.
   */
  readonly columnBalanceTrial?: boolean;
  /**
   * Set by a wrap reflow on its first passes (`following-anchor-tops.ts`). Only the layout a
   * pass publishes reads and records it: the natural layout and the trials of a balance search
   * leave it out, so the bound they find is the one an ordinary pass finds.
   */
  readonly followingAnchorTops?: FollowingAnchorTops;
  /** The pictures a wrap reflow no longer lets move an earlier table (`raised-picture-tables.ts`). */
  readonly raisedPictureRefusals?: RaisedPictureRefusals;
  /** Section page-number format used to measure body page-field placeholders. */
  readonly bodyPageNumberFormat?: string;
  /** The blocks beside this section in the story, also when a cut leaves them out. */
  readonly sectionNeighbours?: SectionNeighbours;
  /** Story REF inputs built by the document composition root. */
  readonly refFields?: RefFieldContext;
  readonly session?: ColumnBalanceSession;
};

/** {@link BlockLayoutPass} as steps that may pause. @internal */
export type BlockLayoutPassSteps<HostOptions extends object> = (
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions<HostOptions>
) => LayoutSteps<BlockLayoutResult>;

/** One ordinary block-flow attempt supplied by semantic layout. @internal */
export type BlockLayoutPass<HostOptions extends object> = (
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions<HostOptions>
) => BlockLayoutResult;

/** Content-relative bottom of each column's content on one page, floored at the region top. */
function columnBottomsOf(
  page: PageRecord,
  columns: ResolvedSectionColumns,
  regionTop: number
): number[] {
  const bottoms = columns.lefts.map(() => regionTop);
  for (const fragment of page.fragments) {
    if (isOutOfFlowFragment(fragment)) continue;
    let column = 0;
    let columnLeft = -Infinity;
    // A fragment starts at its column's left edge plus indents; assign it to the column with
    // the rightmost origin it does not precede (half-point slack for table indents). By
    // position, not index: a right-to-left section stores its columns right to left.
    for (let index = 0; index < columns.count; index += 1) {
      const left = columns.lefts[index]!;
      if (fragment.box.x + 0.5 >= left && left > columnLeft) {
        column = index;
        columnLeft = left;
      }
    }
    bottoms[column] = Math.max(bottoms[column]!, fragment.box.y + fragment.box.height);
  }
  return bottoms;
}

/** The balance search stops once the fitting bound is known this tightly (points). */
const BALANCE_TOLERANCE_PT = 0.25;
const MAX_BALANCE_STEPS = 20;

/** Tallest smallest line, in points, that steps when no compatibility rule sets the steps. */
const MAX_STEPPED_LINE_PT = 12;
/** Change of the column height when no placed line sets it: 240 twips. */
const LINE_STEP_PT = 12;
/** Room for rounding in summed line heights; less than the 0.05pt of one twip. */
const BOUND_SLACK_PT = 0.01;
const ROUNDING = 1e-6;

/** What one trial column height produced. */
interface ColumnTrial {
  /** The balanced page, also when content moved past it. Absent when layout refused. */
  readonly page: PageRecord | undefined;
  readonly fits: boolean;
}

/**
 * First column height to try for a region of plain paragraphs: `firstShare` of the content
 * height, in whole multiples of the smallest line. ECMA-376 Part 1 defines the columns
 * (`w:cols`, CT_Columns, 17.6.4; `w:col`, CT_Column, 17.6.3) but not how a section fills them
 * before a continuous break (`w:type`, CT_SectType, 17.6.22). Layout steps from this height, so
 * the result can be taller than the shortest height that fits.
 */
function lineStepStart(
  regionTop: number,
  total: number,
  firstShare: number,
  smallestLine: number
): number {
  const lines = Math.floor((total * firstShare) / smallestLine + ROUNDING);
  return regionTop + lines * smallestLine + BOUND_SLACK_PT;
}

/**
 * First column height to try under `columnHeightAveragesLines`: `firstShare` of the content
 * height, rounded down to a whole twip and not to whole lines. The sources are those of
 * {@link lineStepStart}.
 */
function averageStepStart(regionTop: number, total: number, firstShare: number): number {
  const height = Math.floor(total * TWIPS_PER_POINT * firstShare + ROUNDING);
  return regionTop + height / TWIPS_PER_POINT + BOUND_SLACK_PT;
}

/** Automatic spacing below a line can cross the limit, as in pagination. */
function lineEndsWithin(line: LineRecord, limit: number): boolean {
  return line.box.y + line.box.height - (line.trailingSpacing ?? 0) <= limit;
}

/**
 * Whether the first line on `page` ends inside `limit`. An empty sheet takes its first line at
 * any height, so the page count alone does not show that a short column holds it.
 */
function firstLineFits(page: PageRecord, limit: number): boolean {
  for (const fragment of page.fragments) {
    if (fragment.kind !== 'paragraph' || isOutOfFlowFragment(fragment)) continue;
    const line = fragment.lines[0];
    if (line) return lineEndsWithin(line, limit);
  }
  return true;
}

/** Heights of the lines on `page` that end inside `limit`, in any column. */
function placedLineHeights(page: PageRecord, limit: number): number[] {
  const heights: number[] = [];
  for (const fragment of page.fragments) {
    if (fragment.kind !== 'paragraph' || isOutOfFlowFragment(fragment)) continue;
    for (const line of fragment.lines)
      if (line.box.height > 0 && lineEndsWithin(line, limit)) heights.push(line.box.height);
  }
  return heights;
}

/**
 * How much taller the next trial is after `page` overflowed at `limit`: the smallest line that
 * the trial placed in any column, and at least 12pt. A height that cannot hold the first line
 * grows by 12pt. Lines the trial did not reach do not count.
 */
function lineStepGrowth(page: PageRecord | undefined, limit: number, smallestLine: number): number {
  if (!page) return Math.max(LINE_STEP_PT, smallestLine);
  if (!firstLineFits(page, limit)) return LINE_STEP_PT;
  const smallest = placedLineHeights(page, limit).reduce((a, b) => Math.min(a, b), Infinity);
  return smallest === Infinity ? LINE_STEP_PT : Math.max(LINE_STEP_PT, smallest);
}

/**
 * {@link lineStepGrowth} under `columnHeightAveragesLines`: the average height of the lines
 * (`w:spacing`, CT_Spacing, ECMA-376 Part 1, 17.3.1.33) that the trial placed, rounded down to
 * a whole twip. The average can be less than 12pt. A trial that placed no line, or whose first
 * line is too tall, gives no average and grows by 12pt.
 */
function averageStepGrowth(page: PageRecord | undefined, limit: number): number {
  if (!page || !firstLineFits(page, limit)) return LINE_STEP_PT;
  const heights = placedLineHeights(page, limit);
  if (heights.length === 0) return LINE_STEP_PT;
  const sum = heights.reduce((a, b) => a + b, 0);
  const average = Math.floor((sum * TWIPS_PER_POINT) / heights.length + ROUNDING);
  // Lines shorter than one twip must still end the search.
  return average > 0 ? average / TWIPS_PER_POINT : LINE_STEP_PT;
}

/**
 * Lay a block run out under its section geometry, balancing columns when asked.
 *
 * A multi-column section balances its final page before a continuous section follows.
 * Plain paragraphs take a height found in line steps: {@link lineStepStart} in modern modes and
 * {@link averageStepStart} in legacy modes. A mode without rules steps only when the lines are
 * small. Other content takes the shortest height that preserves the natural page count. Trial passes are session-less; only the final pass publishes
 * incremental state.
 */
export function layoutBlocksWithColumnBalance<HostOptions extends object>(
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions<HostOptions>,
  layoutPass: BlockLayoutPass<HostOptions>
): BlockLayoutResult {
  return drainLayoutSteps(
    layoutBlocksWithColumnBalanceSteps(bodies, revision, options, function* (b, r, o) {
      return layoutPass(b, r, o);
    })
  );
}

/** {@link layoutBlocksWithColumnBalance} over a pass that may pause; see `layout-steps.ts`. */
export function* layoutBlocksWithColumnBalanceSteps<HostOptions extends object>(
  bodies: readonly OoxmlElement[],
  revision: number,
  options: BlockLayoutOptions<HostOptions>,
  layoutPass: BlockLayoutPassSteps<HostOptions>
): LayoutSteps<BlockLayoutResult> {
  const columns = resolveSectionColumns(
    options.sectionColumns ?? DEFAULT_SECTION_PROPERTIES.columns,
    options.geometry.width - options.geometry.margin.left - options.geometry.margin.right
  );
  if (!options.balanceColumns || columns.count < 2 || options.columnRegionBottom !== undefined) {
    if (options.session) options.session.balanceLimit = null;
    const final = yield* layoutPass(bodies, revision, options);
    if (
      !options.balanceColumns &&
      options.sectionMarkCollapses === true &&
      columns.count > 1 &&
      final.endsOpenPage &&
      final.pages.length > 0
    ) {
      // A continuous successor clears every column, even when balancing is disabled.
      const bottoms = columnBottomsOf(final.pages[final.pages.length - 1]!, columns, 0);
      const endCursorY = bottoms.reduce(
        (bottom, value) => Math.max(bottom, value),
        final.endCursorY
      );
      if (options.session) options.session.endCursorY = endCursorY;
      if (endCursorY !== final.endCursorY) return { ...final, endCursorY };
    }
    return final;
  }

  const session = options.session;
  let balancePage = 0;
  let regionTop = options.flowStartY ?? 0;
  const trialOptions: BlockLayoutOptions<HostOptions> = {
    ...options,
    session: undefined,
    followingAnchorTops: undefined,
  };
  const balancedResult = (final: BlockLayoutResult): BlockLayoutResult => {
    const page = final.pages[balancePage];
    // The next continuous section resumes below the whole balanced region, not below the
    // last column's own cursor.
    const endCursorY = page
      ? Math.max(...columnBottomsOf(page, columns, regionTop))
      : final.endCursorY;
    if (session) session.endCursorY = endCursorY;
    return { ...final, endCursorY };
  };

  // An unchanged section tries its remembered limit first. A stale limit costs one attempt;
  // the bounded search below then refreshes it.
  if (session && session.balanceLimit !== null) {
    const remembered = session.balanceLimit;
    balancePage = Math.max(0, (session.previous?.pages.length ?? 1) - 1);
    regionTop = balancePage === 0 ? (options.flowStartY ?? 0) : 0;
    let attempt: BlockLayoutResult | undefined;
    try {
      attempt = yield* layoutPass(bodies, revision, {
        ...options,
        columnRegionBottom: remembered,
        columnRegionPage: balancePage,
      });
    } catch (error) {
      // An edit or a note reserve can leave a row that this height no longer holds.
      if (!(error instanceof TablePaginationError)) throw error;
    }
    if (
      attempt &&
      session.stats.placed === 0 &&
      session.stats.reusedPages === attempt.pages.length
    ) {
      session.balanceLimit = remembered;
      return balancedResult(attempt);
    }
  }

  const natural = yield* layoutPass(bodies, revision, trialOptions);
  // A natural layout whose wrap never settled makes every trial run to the pass ceiling too,
  // only to refuse: skip the search. Each reflow pass still balances its own candidate.
  if (!natural.pages.length || !natural.endsOpenPage || resultUnsettled(natural)) {
    if (session) session.balanceLimit = null;
    // Without a session to fill, the natural layout is that pass already.
    return session ? yield* layoutPass(bodies, revision, options) : natural;
  }
  balancePage = natural.pages.length - 1;
  regionTop = balancePage === 0 ? (options.flowStartY ?? 0) : 0;
  const pinned = hasCompatibilityRule(options.compatibilityMode, 'raisedFloatKeepsUnbalancedPlace')
    ? raisedFloatAnchors(natural.pages[balancePage])
    : undefined;
  const pins = pinned ? { raisedFloatAnchors: pinned } : {};
  const naturalBottoms = columnBottomsOf(natural.pages[balancePage]!, columns, regionTop);
  const total = naturalBottoms.reduce((sum, bottom) => sum + Math.max(0, bottom - regionTop), 0);
  if (total <= 0) {
    if (session) session.balanceLimit = null;
    return yield* layoutPass(bodies, revision, options);
  }

  // An authored column break owns a line in the column it closes. A shorter band can
  // overflow that line before applying the break and incorrectly remove its flow height.
  let breakBottom = regionTop;
  let columnBreakParagraph: string | undefined;
  // The same walk finds the smallest line, and any content that keeps the shortest-height search.
  let plainParagraphs = !natural.pages[balancePage]!.anchoredDrawings?.length;
  let smallestLine = Infinity;
  for (const fragment of natural.pages[balancePage]!.fragments) {
    if (fragment.kind !== 'paragraph' || fragment.positionedFrame) plainParagraphs = false;
    if (fragment.kind !== 'paragraph' || isOutOfFlowFragment(fragment)) continue;
    // A final w:br (CT_Br, ECMA-376 Part 1, 17.3.3.1) can leave a blank
    // line with w:spacing before it (CT_Spacing, 17.3.1.33). Balancing
    // w:cols (CT_Columns, 17.6.4) must not advance that line a second time
    // and lose its gap before a continuous section (w:type, CT_SectType, 17.6.22).
    if (
      fragment.paragraphId === columnBreakParagraph &&
      fragment.paragraphEnd &&
      fragment.range.start === fragment.range.end &&
      fragment.lines.length === 1 &&
      fragment.spacing.before > 0
    )
      breakBottom = Math.max(breakBottom, fragment.box.y + fragment.box.height);
    columnBreakParagraph = undefined;
    for (const line of fragment.lines) {
      if (line.breakAfter) plainParagraphs = false;
      if (line.box.height > 0) smallestLine = Math.min(smallestLine, line.box.height);
      if (line.breakAfter === 'column') {
        columnBreakParagraph = fragment.paragraphId;
        breakBottom = Math.max(breakBottom, line.box.y + line.box.height);
      }
    }
  }
  let low = Math.max(regionTop + total / columns.count, breakBottom);
  let high = Math.max(...naturalBottoms) + 0.01;
  function* trialAt(limit: number): LayoutSteps<ColumnTrial> {
    try {
      const trial = yield* layoutPass(bodies, revision, {
        ...trialOptions,
        ...pins,
        columnBalanceTrial: true,
        columnRegionBottom: limit,
        columnRegionPage: balancePage,
      });
      return {
        page: trial.pages[balancePage],
        fits: trial.pages.length === natural.pages.length && trial.endsOpenPage,
      };
    } catch {
      // Keep rules or atomic rows can refuse a short band; that is simply "does not fit".
      return { page: undefined, fits: false };
    }
  }
  // The natural bottoms skip out-of-flow fragments, so the starting `high` is a guess until
  // one trial fits. A bound no trial proved must not reach the final pass: when every trial
  // refused, the section keeps its unbalanced layout.
  let proven = false;
  const followsWidths = hasCompatibilityRule(
    options.compatibilityMode,
    'columnHeightFollowsWidths'
  );
  const averagesLines = hasCompatibilityRule(
    options.compatibilityMode,
    'columnHeightAveragesLines'
  );
  // The gaps between columns hold no text, so they do not count in the share.
  const firstShare =
    followsWidths || averagesLines
      ? columns.widths[0]! / columns.widths.reduce((sum, width) => sum + width, 0)
      : 1 / columns.count;
  const steps =
    plainParagraphs &&
    Number.isFinite(smallestLine) &&
    (followsWidths || averagesLines || smallestLine <= MAX_STEPPED_LINE_PT + ROUNDING);
  let stepped: number | undefined;
  if (steps)
    stepped = averagesLines
      ? averageStepStart(regionTop, total, firstShare)
      : lineStepStart(regionTop, total, firstShare, smallestLine);
  let trials = 0;
  while (stepped !== undefined && !proven && trials < MAX_BALANCE_STEPS) {
    const trial = yield* trialAt(stepped);
    trials += 1;
    if (trial.fits && trial.page && firstLineFits(trial.page, stepped)) {
      // This height is proven: the shortest-height search below has nothing left to narrow.
      low = high = stepped;
      proven = true;
    } else if (stepped >= high) {
      // A column as tall as the natural ones holds everything, so a taller one cannot help.
      stepped = undefined;
    } else if (averagesLines) {
      stepped += averageStepGrowth(trial.page, stepped);
    } else {
      stepped += followsWidths ? lineStepGrowth(trial.page, stepped, smallestLine) : LINE_STEP_PT;
    }
  }
  // A wide first column can start taller than needed. Only modern modes step down, and only from
  // a first trial that fits: after growth, the shorter height already failed. Text that moves to
  // a column that is no wider cannot get shorter, so there the even share is a floor that needs
  // no trial.
  if (followsWidths && proven && trials === 1) {
    const step = Math.max(LINE_STEP_PT, smallestLine);
    const narrows = columns.widths.every((width, i) => i === 0 || width <= columns.widths[i - 1]!);
    const floor = regionTop + Math.max(smallestLine, narrows ? total / columns.count : 0);
    while (trials < MAX_BALANCE_STEPS && high - step > floor) {
      const shorter: number = high - step;
      const trial = yield* trialAt(shorter);
      trials += 1;
      if (!trial.fits || !trial.page || !firstLineFits(trial.page, shorter)) break;
      low = high = shorter;
    }
  }
  for (let step = 0; step < MAX_BALANCE_STEPS && high - low > BALANCE_TOLERANCE_PT; step += 1) {
    const mid = (low + high) / 2;
    if ((yield* trialAt(mid)).fits) {
      high = mid;
      proven = true;
    } else low = mid;
  }
  if (!proven && !(yield* trialAt(high)).fits) {
    if (session) session.balanceLimit = null;
    const final = yield* layoutPass(bodies, revision, options);
    // A refused balance still clears every natural column before the next section.
    const endCursorY = Math.max(final.endCursorY, ...naturalBottoms);
    if (session) session.endCursorY = endCursorY;
    return { ...final, endCursorY };
  }

  const final = yield* layoutPass(bodies, revision, {
    ...options,
    ...pins,
    columnRegionBottom: high,
    columnRegionPage: balancePage,
  });
  if (session) session.balanceLimit = high;
  return balancedResult(final);
}
