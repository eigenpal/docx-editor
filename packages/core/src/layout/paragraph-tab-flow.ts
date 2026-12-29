import type { CellAnchorScope } from './cell-anchor-layout.ts';
import {
  nextTabDestination,
  TAB_PEN_TOLERANCE_PT,
  tabAdvanceWidth,
  tabStopPastPen,
  type TabDestination,
  type ResolvedTabStops,
} from './paragraph-tabs.ts';

import type { FieldAwarePiece, PositionalTab } from './field-projection.ts';
import {
  followsSingleLineBreak,
  measureFollowingTabSegment,
  measureTabSegmentOnLine,
  measureWordAfterTab,
  positionalTabDestination,
  stopInLaterPassage,
  type PassagesAtTab,
  type Piece,
  type TabSegmentOnLine,
  type TabWordBreaks,
  type WordAfterTab,
} from './paragraph-piece-metrics.ts';
import type { CjkParagraphBreaks } from './cjk-paragraph-breaks.ts';
import { wordBoundaries } from './cjk-line-break.ts';
import { fittedLineOpenDecision } from './fit-text-groups.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import type { EquationSpanRecord } from './equation-layout.ts';
import type { TextMeasurer } from './semantic-records.ts';

const OVERFLOW_TOLERANCE_PT = 0.001;
/** A pen within this distance of the right indent ends at it, not past it. */
const PAST_INDENT_TOLERANCE_PT = 0.01;

/** What `tabClosesLine` depends on besides the stops, the pen, and the right edge. */
export interface TabCloseOptions {
  /** A positional tab whose position the pen has passed (`tabBehindPen`). */
  readonly behindPen?: boolean;
  /** The cell scope for replaying a tab past the cell edge (`cellTabReplayScope`). */
  readonly scope?: CellAnchorScope | undefined;
  /**
   * A legacy mode outside a table cell: a custom stop at the pen counts as a stop past it, so
   * text aligned on a stop at the edge keeps its trailing tabs on its line.
   * An inline w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) with wp:inline
   * (CT_Inline, §20.4.2.8) occupies one position at its own width. It does not
   * align text to w:tab (CT_TabStop, §17.3.1.37). A w:tab character (CT_Empty,
   * §17.3.3.32) directly after the drawing still needs a stop ahead of the pen.
   */
  readonly edgeStopKeepsTabs: boolean;
  /** Left-to-right, not positional, and no exclusion zone cuts the line short of the right edge. */
  readonly plain: boolean;
  /** The line has no room left. */
  readonly lineFull: boolean;
  /** Content that takes room follows the tab. */
  readonly contentFollows: boolean;
  /** Set if another ordinary tab follows directly (`tabPairsOf`). */
  readonly pair?: TabPair | undefined;
  /**
   * The line has no bound: a legacy mode, after a stop at or past the right indent that keeps
   * its position (an aligned stop, see `alignedStopBound`, or a custom left stop past the margin).
   */
  readonly unbounded?: boolean;
  /**
   * The edge that a custom left stop must pass for its tab to open the next line
   * (`tabOpensLineEdge`), or `undefined` where a stop past the pen takes the tab on its
   * line.
   */
  readonly opensPast?: number | undefined;
}

/** A tab with another ordinary tab directly after it. */
export interface TabPair {
  /** The pen on a fresh line. */
  readonly start: number;
  /** The tab is one of the tabs that open a body paragraph (`leadingTabsEnd`). */
  readonly leading: boolean;
}

/**
 * The offset after the ordinary tabs that open a paragraph. Any other content ends them, also
 * content without width: a positional tab, a field result, or an anchor.
 */
function leadingTabsEnd(pieces: readonly Piece[]): number {
  let end = 0;
  for (const piece of pieces) {
    if (isLayoutOwnedPiece(piece)) return end;
    for (let offset = 0; offset < piece.text.length; offset += 1)
      if (piece.text[offset] !== '\t') return end;
    end = piece.end;
  }
  return end;
}

/**
 * Finds adjacent w:tab characters (CT_Empty, ECMA-376 Part 1 §17.3.3.32), which can span runs.
 * After visible content, the final pair before a right edge is reserved for the text that
 * follows, and each earlier tab can still use a center stop on its own line.
 *
 * The tabs that open an ordinary body paragraph reserve nothing. Each one advances to the next
 * stop (w:tabs, CT_Tabs, §17.3.1.38; w:tab, CT_TabStop, §17.3.1.37), and a tab after the last
 * stop opens the next line. A list marker is content before the tabs, and a text frame keeps
 * the pair, as do cells, headers, footers, and notes.
 *
 * `allPieces` is the whole paragraph, so a continuation from a later line sees the same opening
 * tabs. They are scanned at most once per break, on the first pair.
 */
export function tabPairsOf(
  pieces: readonly Piece[],
  allPieces: readonly Piece[],
  flow: ParagraphFlowOptions | undefined
): (index: number, boundary: number, start: number) => TabPair | undefined {
  const ordinaryBody =
    flow?.columnBreaksEndColumns === true &&
    flow.pageBreaksIgnored !== true &&
    flow.firstLineAfterLeadingBreaks !== true;
  let leadingEnd: number | undefined;
  return (index, boundary, start) => {
    const { text, start: pieceStart } = pieces[index]!;
    if (boundary < text.length) {
      if (text[boundary] !== '\t') return undefined;
    } else {
      const next = pieces[index + 1];
      if (!next?.text.startsWith('\t') || next.positionalTab) return undefined;
    }
    const leading =
      ordinaryBody && pieceStart + boundary <= (leadingEnd ??= leadingTabsEnd(allPieces));
    return { start, leading };
  };
}

/**
 * For a center stop followed by a right stop at the edge, passing the center
 * leaves only one stop for two tabs. Start both on the next line if the same
 * pair of stops is available there. ECMA-376 Part 1 §17.3.1.38 w:tabs (CT_Tabs),
 * §17.3.1.37 w:tab (CT_TabStop), §17.18.84 ST_TabJc.
 */
function canReplayPair(tabs: ResolvedTabStops, start: number, edge: number): boolean {
  const first = nextTabDestination(tabs, start, Infinity);
  if (first.alignment !== 'center' || first.leader) return false;
  const second = nextTabDestination(tabs, first.positionPt, Infinity);
  return second.alignment === 'right' && second.positionPt === edge;
}

/**
 * The edge that a custom left stop must pass for a tab after content to open the next line:
 * the margin, or the right indent (`ind`, `CT_Ind`, ECMA-376 Part 1, 17.3.1.12) where a
 * negative indent puts it past the margin. A stop between a positive right indent and the
 * margin does not pass it, so its tab stays on the line. A flow that states no margin extent
 * has the right indent as its margin.
 *
 * In a table cell (`tc`, 17.4.65) the margin is the cell's text edge. `undefined` where the
 * rule does not hold: before compatibility mode 15 (`customStopPastMarginOpensLine` in the
 * compatibility rules), and on a line that a wrapped object narrows.
 */
export function tabOpensLineEdge(
  flow: ParagraphFlowOptions | undefined,
  rightEdge: number,
  zonesActive: boolean
): number | undefined {
  if (flow?.customStopPastMarginOpensLine !== true || zonesActive) return undefined;
  return Math.max(rightEdge, flow.marginExtent?.right ?? rightEdge);
}

/**
 * Whether a tab at `currentX` closes its line before it is placed.
 *
 * A tab on a full line closes it when content follows. In a cell, the real next stop is
 * tested before clamping consumes a wrapped cell tab at the old edge. A tab whose next stop
 * is a left stop past the right edge opens the next line, even with nothing after it, and
 * reaches its first stop there, unless a custom stop lies past the pen: that stop takes the
 * tab on this line at the edge (with `edgeStopKeepsTabs`, a stop at the pen too). With
 * `opensPast`, a custom stop takes the tab on this line only up to that edge: a stop past it
 * opens the next line as a default stop does. On a line without a bound, a tab past the
 * right edge stays on the line and advances along the stops there.
 *
 * ECMA-376 Part 1 §17.3.3.32 (`tab`) defines only where a tab advances to. It does not say
 * what happens when that stop lies past the right edge, so this line break is a layout rule
 * (see `edgeStopKeepsTrailingTabs` and `customStopPastMarginOpensLine` in the compatibility
 * rules).
 */
export function tabClosesLine(
  tabs: ResolvedTabStops,
  currentX: number,
  rightEdge: number,
  options: TabCloseOptions
): boolean {
  const { scope, edgeStopKeepsTabs, plain, lineFull, contentFollows, opensPast } = options;
  const unbounded = options.unbounded ?? false;
  if (!plain) return lineFull && contentFollows;
  if (unbounded && tabStopPastPen(currentX, rightEdge)) return false;
  const next = nextTabDestination(tabs, currentX, Number.POSITIVE_INFINITY);
  const pastEdge = next.alignment === 'left' && tabStopPastPen(next.positionPt, rightEdge);
  // A zero w:defaultTabStop (CT_TwipsMeasure, ECMA-376 Part 1 §17.15.1.25)
  // removes the advance, but a trailing w:tab (CT_Empty, §17.3.3.32) still
  // needs a line position. A full line moves it to the next line.
  if (lineFull && tabs.defaultIntervalPt === 0 && next.positionPt === currentX) return true;
  // ECMA-376 Part 1 §17.3.1.12 w:ind (CT_Ind) can end a line before the
  // cell margin. A w:tab (CT_Empty, §17.3.3.32) can still reach a custom
  // w:tab (CT_TabStop, §17.3.1.37) up to that margin in modern layout.
  const withinMargin = opensPast !== undefined && !tabStopPastPen(next.positionPt, opensPast);
  const pastCell = scope?.inTableCell === true && pastEdge && !withinMargin;
  if ((lineFull || pastCell) && contentFollows) return true;
  if (
    contentFollows &&
    !edgeStopKeepsTabs &&
    options.pair?.leading === false &&
    next.alignment === 'right' &&
    !next.leader &&
    Math.abs(next.positionPt - rightEdge) <= TAB_PEN_TOLERANCE_PT &&
    canReplayPair(tabs, options.pair.start, next.positionPt)
  )
    return true;
  if (!pastEdge) return false;
  // In modern layout, w:ind (CT_Ind, §17.3.1.12) can leave room for one
  // left stop before the margin. Keep adjacent w:tab characters (CT_Empty,
  // ECMA-376 Part 1 §17.3.3.32) together when only the first stop fits.
  // Choose the stops again on the next line (w:tabs, CT_Tabs, §17.3.1.38).
  if (withinMargin && contentFollows && options.pair !== undefined && !scope?.inTableCell) {
    const second = nextTabDestination(tabs, next.positionPt, Infinity);
    if (second.alignment === 'left' && tabStopPastPen(second.positionPt, opensPast)) return true;
  }
  // `next` is a custom stop here, or a default stop, which opens the next line below anyway.
  if (opensPast !== undefined && tabStopPastPen(next.positionPt, opensPast)) return true;
  const holds = (positionPt: number) =>
    edgeStopKeepsTabs
      ? positionPt >= currentX - TAB_PEN_TOLERANCE_PT
      : tabStopPastPen(positionPt, currentX);
  return !tabs.stops.some((stop) => !stop.numberingOnly && holds(stop.positionPt));
}

/**
 * The bound of the text aligned at a center, right, or decimal stop: how far it may run, and
 * the stop it is aligned at (`tab`, Custom Tab Stop, `CT_TabStop`, ECMA-376 Part 1, 17.3.1.37;
 * `ST_TabJc`, 17.18.84). The standard states only the alignment at the stop. The bound is a
 * layout rule:
 *
 * - A stop before the right indent (`ind`, `CT_Ind`, 17.3.1.12): the text ends at the indent.
 * - A stop from the right indent up to the margin: the text ends at the margin.
 * - A stop past the margin reaches the margin, and its text ends at the right indent.
 * - With `alignedTabsPastIndent` (a legacy mode, `alignedTabStopsPastIndent` in the
 *   compatibility rules), a stop at or past the right indent keeps its position, and its text
 *   has no bound: it runs past the margin and does not wrap.
 *
 * A positional tab (`ptab`, `CT_PTab`, 17.3.3.23) states its own position and follows the first
 * two rules in every mode. A right-to-left paragraph bounds the text at its line end in every
 * mode; a positional tab there keeps the plain advance. A story without a margin extent (a
 * header, a footer, a note) has the right indent as its margin.
 */
function alignedStopBound(
  tabs: ResolvedTabStops,
  stopX: number,
  stopRight: number,
  tabEdge: number,
  alignedTabsPastIndent: boolean
): { readonly destination: TabDestination; readonly bound: number } {
  const stated = nextTabDestination(tabs, stopX, Number.POSITIVE_INFINITY);
  const atOrPastIndent = stated.positionPt >= stopRight - TAB_PEN_TOLERANCE_PT;
  if (alignedTabsPastIndent && atOrPastIndent)
    return { destination: stated, bound: Number.POSITIVE_INFINITY };
  const destination = nextTabDestination(tabs, stopX, tabEdge);
  return { destination, bound: boundOfStopAt(stated.positionPt, stopRight, tabEdge) };
}

/** The bound of text aligned at `positionPt`: the margin from the right indent up to the margin. */
function boundOfStopAt(positionPt: number, stopRight: number, tabEdge: number): number {
  const upToMargin =
    positionPt >= stopRight - TAB_PEN_TOLERANCE_PT && !tabStopPastPen(positionPt, tabEdge);
  return upToMargin ? tabEdge : stopRight;
}

/** What `tabDestinationForFlow` depends on besides the stops and the edges of the line. */
export interface TabFlowPolicy {
  /** A legacy mode: a custom left stop past the margin is honoured, and its text has no bound. */
  readonly pastMargin?: boolean;
  /** A right-to-left paragraph: stops count from the other edge. */
  readonly rtl?: boolean;
  /**
   * The furthest point that the text after an earlier tab of the line may run to: the furthest
   * bound of those tabs, or the margin (no bound with `pastMargin`) after a left stop past the
   * right indent.
   */
  readonly segmentRight?: number;
  /** A legacy mode: an aligned stop at or past the right indent keeps its position. */
  readonly alignedTabsPastIndent?: boolean;
}

/**
 * Choose the ordinary or positional destination without changing either stop policy, and how
 * far the text after the tab may run (`segmentRight`), given the furthest such point so far.
 *
 * An aligned stop's text runs to the bound of its stop (`alignedStopBound`, `bound`). A left
 * stop may lie past the right indent: it reaches the margin, and its text may run to the margin.
 * With `pastMargin` (a legacy mode) any custom left stop is honoured and its text has no bound.
 * `bound` is set where the stop aligns its text against a bound (`alignedTabWidth`).
 */
export function tabDestinationForFlow(
  tabs: ResolvedTabStops,
  stopX: number,
  stopRight: number,
  tabEdge: number,
  currentX: number,
  rightEdge: number,
  positional: TabDestination | null,
  policy: TabFlowPolicy = {}
): TabDestination & { readonly segmentRight: number; readonly bound?: number } {
  const {
    pastMargin = false,
    rtl = false,
    segmentRight = 0,
    alignedTabsPastIndent = false,
  } = policy;
  const authored = nextTabDestination(tabs, stopX, tabEdge);
  if (positional === null && !rtl && authored.alignment !== 'left') {
    const { destination, bound } = alignedStopBound(
      tabs,
      stopX,
      stopRight,
      tabEdge,
      alignedTabsPastIndent
    );
    return { ...destination, segmentRight: Math.max(segmentRight, bound), bound };
  }
  // Only a custom stop reaches past the right indent; the default grid stops at it.
  const customAhead = tabs.stops.some(
    (stop) => !stop.numberingOnly && tabStopPastPen(stop.positionPt, stopX)
  );
  const destination =
    positional === null
      ? authored.alignment !== 'left'
        ? authored
        : !customAhead
          ? // A line without a bound keeps the default grid past the right indent.
            nextTabDestination(
              tabs,
              stopX,
              segmentRight === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : stopRight
            )
          : pastMargin
            ? nextTabDestination(tabs, stopX, Number.POSITIVE_INFINITY)
            : authored
      : Number.isFinite(positional.positionPt) &&
          (positional.positionPt > currentX || (!rtl && positional.alignment === 'left'))
        ? // A left positional tab at or behind the pen takes no advance: at the pen it has
          // reached its position, and one behind a pen with content before it opened the next
          // line first (`tabBehindPen`).
          positional
        : // Any other positional tab at or behind the pen advances to the next ordinary stop.
          // That stop places its text with the plain advance, without a bound.
          {
            ...nextTabDestination(tabs, currentX, rightEdge),
            ...(positional.leader ? { leader: positional.leader } : {}),
          };
  // Right-to-left stops count from the other edge; their text keeps the measure.
  let right = segmentRight;
  if (
    destination.alignment !== 'left' &&
    (rtl ? positional === null : destination === positional)
  ) {
    const bound = rtl ? stopRight : boundOfStopAt(destination.positionPt, stopRight, tabEdge);
    return { ...destination, segmentRight: rtl ? right : Math.max(right, bound), bound };
  }
  if (!rtl && destination.alignment !== 'left')
    right = Math.max(segmentRight, Math.min(destination.positionPt, tabEdge));
  else if (!rtl && tabStopPastPen(destination.positionPt, stopRight))
    right = Math.max(segmentRight, pastMargin ? Number.POSITIVE_INFINITY : tabEdge);
  return { ...destination, segmentRight: right };
}

/** What a tab's placement depends on besides the pen: its stops, edges and following text. */
export interface TabContext {
  readonly tabs: ResolvedTabStops;
  readonly stopRight: number;
  readonly tabEdge: number;
  readonly rightEdge: number;
  readonly positional: TabDestination | null;
  readonly pastMargin: boolean | undefined;
  /**
   * A legacy mode: an aligned stop at or past the right indent keeps its place, without a bound.
   * An exclusion zone turns it off for its line.
   */
  readonly alignedTabsPastIndent: boolean;
  readonly rtl: boolean;
  /** Whether the paragraph is justified: a line that wraps there stretches its text. */
  readonly justified: boolean;
  /** Whether an exclusion zone shapes the line: the room after a tab then stays the zone's. */
  readonly zonesActive: boolean;
  /**
   * Where a right positional tab beside a floating object aligns its text: in the passage at the
   * pen (`stopInPassage`) or in a later one (`stopInLaterPassage`).
   */
  readonly passageStop?: number;
  /**
   * The width of the words that end at a `passageStop` in a later passage, when that passage does
   * not hold the whole text (`stopInLaterPassage`).
   */
  readonly passagePrefix?: number;
  /** Whether text past `passageStop` goes on in a later passage of the line (`stopInPassage`). */
  readonly passageContinues?: () => boolean;
  readonly segment: {
    readonly width: number;
    readonly inkWidth: number;
    readonly decimalOffset: number;
    readonly rtlDecimalOffset: number;
    /** Another tab ends the text after this tab (`measureFollowingTabSegment`). */
    readonly endsAtTab: boolean;
    /** That tab is a `w:tab`, not a `w:ptab`. */
    readonly endsAtOrdinaryTab?: boolean;
    /** The end of a picture or other undivided item that opens the text, if one does. */
    readonly leadingWidth?: number;
  };
  /** The part of the text after the tab that a line with `room` after the tab keeps. */
  readonly onLine: (room: number) => TabSegmentOnLine | null;
  /** The unbreakable word after the tab (`measureWordAfterTab`). */
  readonly wordAfter: () => WordAfterTab;
  /**
   * The tab opened the next line (`tabClosesLine`) from a pen past the right indent, after a
   * tab with a bound or a margin (`segmentRight`). See `tabPlacement`.
   */
  readonly reopenedPastIndent: boolean;
}

/**
 * Whether a tab that `tabClosesLine` moves to the next line leaves the pen past the right indent
 * (`originX + rightEdge`) after text aligned at a custom center, right, or decimal stop between
 * that indent and the bound of the line (`segmentRight`, the margin).
 *
 * A pen within `PAST_INDENT_TOLERANCE_PT` of the indent does not count. A stop before the indent,
 * on the margin, past the pen, or with left alignment does not count either: after such stops the
 * tab keeps its ordinary placement on the next line.
 */
export function tabPenPastIndent(
  tabs: ResolvedTabStops,
  penX: number,
  rightEdge: number,
  originX: number,
  segmentRight: number
): boolean {
  const indentX = originX + rightEdge;
  if (segmentRight === 0 || penX <= indentX + PAST_INDENT_TOLERANCE_PT) return false;
  return tabs.stops.some(
    (stop) =>
      !stop.numberingOnly &&
      stop.alignment !== 'left' &&
      stop.positionPt > indentX + PAST_INDENT_TOLERANCE_PT &&
      stop.positionPt < segmentRight - PAST_INDENT_TOLERANCE_PT &&
      stop.positionPt <= penX + PAST_INDENT_TOLERANCE_PT
  );
}

/**
 * Whether a positional tab (`ptab`, `CT_PTab`, ECMA-376 Part 1 §17.3.3.23) on a left-to-right
 * line cannot reach its position because the pen is past it. The tab then advances to that
 * position on the next line, so it closes a line that holds content. A tab at its position
 * takes no advance and stays on its line.
 */
export function tabBehindPen(
  { positionalTab }: { readonly positionalTab?: PositionalTab },
  penX: number,
  indentLeft: number,
  rightEdge: number,
  flow: ParagraphFlowOptions | undefined,
  rtl: boolean
): boolean {
  if (!positionalTab || rtl) return false;
  const stated = positionalTabDestination(positionalTab, indentLeft, rightEdge, flow?.marginExtent);
  return Number.isFinite(stated.positionPt) && stated.positionPt < penX - TAB_PEN_TOLERANCE_PT;
}

/**
 * Whether a tab at `penX` closes its line before it is placed (`tabClosesLine`), and whether
 * it then takes the placement of `tabPenPastIndent` on the next line.
 *
 * A tab that only a custom left stop past the margin moves to the next line (`opensPast`)
 * keeps its ordinary placement there: it reaches its first stop. A tab that a full line
 * closes keeps the placement of `tabPenPastIndent`, with or without such a stop.
 */
export function tabLineClose(
  tabs: ResolvedTabStops,
  penX: number,
  rightEdge: number,
  options: TabCloseOptions & { readonly originX: number; readonly segmentRight: number }
): { readonly reopens: boolean; readonly pastIndent: boolean } {
  const { originX, segmentRight, ...close } = options;
  const reopens = close.behindPen === true || tabClosesLine(tabs, penX, rightEdge, close);
  const byStopAlone =
    reopens &&
    close.opensPast !== undefined &&
    !tabClosesLine(tabs, penX, rightEdge, { ...close, opensPast: undefined });
  const pastIndent =
    close.plain && !byStopAlone && tabPenPastIndent(tabs, penX, rightEdge, originX, segmentRight);
  return { reopens, pastIndent };
}

/** The passage beside the floating objects of a line that holds the pen at a tab. */
export interface PassageAtPen extends PassagesAtTab {
  /** Whether a later passage of the same line holds text. */
  readonly continues: () => boolean;
}

/**
 * The stop of a right-aligned positional tab (`w:ptab`, `CT_PTab`, ECMA-376 Part 1 §17.3.3.23)
 * on a left-to-right line that a floating object narrows. The tab ends its text at its position
 * or at the end of the passage at the pen, whichever comes first, so the text stays on the line.
 * The standard states only the position against the margin or the indents, so the end of the
 * passage is a layout rule. It applies in every compatibility mode. Null keeps the stated
 * position: for other alignments, and for a pen past the last passage.
 *
 * `continues` tells whether the stated position is past that passage and the line has a later
 * one. Text wider than the passage then goes on there (`prefixWidthInPassage`), or starts there
 * when no word fits at the pen (`stopInLaterPassage`).
 */
function stopInPassage(
  positional: TabDestination | null,
  input: {
    readonly rtl: boolean;
    readonly zonesActive: boolean;
    readonly passageEnd?: () => PassageAtPen | undefined;
  }
): (PassageAtPen & { readonly stop: TabDestination }) | null {
  if (positional?.alignment !== 'right' || input.rtl || !input.zonesActive) return null;
  const passage = input.passageEnd?.();
  if (passage === undefined) return null;
  const { end } = passage;
  const { positionPt } = positional;
  return {
    ...passage,
    stop: { ...positional, positionPt: Math.min(positionPt, end) },
    continues: () => positionPt > end + OVERFLOW_TOLERANCE_PT && passage.continues(),
  };
}

/** The context a tab at `boundary` of `pieces[pieceIndex]` is placed in. */
export function tabContextFor(input: {
  readonly pieces: readonly Piece[];
  readonly pieceIndex: number;
  readonly boundary: number;
  readonly measurer: TextMeasurer;
  readonly breaks: TabWordBreaks;
  /** The paragraph's flow options: its margin extent, legacy tab rules, and alignment. */
  readonly flow: ParagraphFlowOptions | undefined;
  readonly pageBreaksIgnored: boolean;
  readonly positionalTab: PositionalTab | undefined;
  readonly tabs: ResolvedTabStops;
  readonly indentLeft: number;
  readonly rightEdge: number;
  readonly stopRight: number;
  readonly zonesActive: boolean;
  /** The float passage at the pen; read only for a right positional tab. */
  readonly passageEnd?: () => PassageAtPen | undefined;
  readonly rtl: boolean;
  /** Cached equation layouter for inline `m:oMath` atoms inside the following segment. */
  readonly equationLayoutOf: (piece: Piece) => EquationSpanRecord | null;
  /** See `TabContext.reopenedPastIndent`. */
  readonly reopenedPastIndent?: boolean;
}): TabContext {
  const { pieces, pieceIndex, boundary, measurer, pageBreaksIgnored, flow } = input;
  const marginExtent = flow?.marginExtent;
  // A left stop places w:tab (CT_Empty, ECMA-376 Part 1 §17.3.3.32) without
  // measuring the following text. A retry can reach a different w:tab stop
  // (CT_TabStop, §17.3.1.37), so measure once on the first aligned placement.
  let segment: TabContext['segment'] | undefined;
  // A `w:ptab` states its own destination and leader, so it does NOT consult the
  // paragraph's tab stops — a table-of-contents line authored with one has none.
  // A positional tab whose destination is behind the pen opens the next line first
  // (`tabBehindPen`). There, and at its position, a left one takes no advance.
  const stated = input.positionalTab
    ? positionalTabDestination(input.positionalTab, input.indentLeft, input.rightEdge, marginExtent)
    : null;
  const bounded = stopInPassage(stated, input);
  // After a single line break, a tab with a later passage keeps its stated position.
  const keepsStated =
    bounded !== null && followsSingleLineBreak(pieces, pieceIndex) && bounded.continues();
  const inPassage = keepsStated ? null : bounded;
  const positional = inPassage?.stop ?? stated;
  // The text at a stop in a passage ends at that stop.
  const stopRight = inPassage?.stop.positionPt ?? input.stopRight;
  // Authored aligned tabs may reach the containing margin beyond the paragraph's
  // right indent. Only their following segment gets that extra room.
  const tabEdge = input.zonesActive
    ? stopRight
    : Math.max(stopRight, marginExtent?.right ?? stopRight);
  const keptByRoom = new Map<number, TabSegmentOnLine | null>();
  const context: TabContext = {
    tabs: input.tabs,
    stopRight,
    tabEdge,
    rightEdge: input.rightEdge,
    positional,
    pastMargin: flow?.leftTabsPastMargin,
    alignedTabsPastIndent: flow?.alignedTabsPastIndent === true,
    rtl: input.rtl,
    justified: flow?.justified === true,
    zonesActive: input.zonesActive,
    passageStop: inPassage?.stop.positionPt,
    passageContinues: inPassage?.continues,
    get segment() {
      return (segment ??= measureFollowingTabSegment(
        pieces,
        pieceIndex,
        boundary,
        measurer,
        pageBreaksIgnored,
        input.equationLayoutOf
      ));
    },
    // A tab can be placed several times (on its line and on a fresh line), so each room is
    // measured once.
    onLine: (room) => {
      if (!keptByRoom.has(room))
        keptByRoom.set(
          room,
          measureTabSegmentOnLine(
            pieces,
            pieceIndex,
            boundary,
            measurer,
            input.breaks,
            room,
            pageBreaksIgnored,
            // Text that goes on in a later passage takes a symbol there with its label.
            inPassage !== null
          )
        );
      return keptByRoom.get(room)!;
    },
    wordAfter: () =>
      measureWordAfterTab(pieces, pieceIndex, boundary, measurer, input.breaks, pageBreaksIgnored),
    reopenedPastIndent: input.reopenedPastIndent === true,
  };
  if (stated === null || inPassage === null) return context;
  const later = stopInLaterPassage(stated.positionPt, inPassage, context);
  if (later === undefined) return context;
  const { positionPt: end, prefixWidth: passagePrefix } = later;
  // A justified line that ends inside the text keeps the plain advance (`prefixWidthInPassage`).
  if (passagePrefix !== undefined && context.justified) return context;
  // The copy reads `segment`, which `stopInLaterPassage` has measured already.
  const edges = { stopRight: end, tabEdge: end, passageStop: end, passagePrefix };
  return { ...context, ...edges, positional: { ...stated, positionPt: end } };
}

/** Where a tab goes and how wide it is (`tabPlacement`). */
export interface TabPlacement {
  readonly destination: ReturnType<typeof tabDestinationForFlow>;
  readonly width: number;
  /**
   * No word of the text after the tab fits on the line at a stop past the margin (see
   * `textAtStopPastMargin`). The tab then keeps a line to itself: on a line with content before
   * it, the tab opens the next line (`tabCarriesItsWord`). On a line without, the tab advances to
   * the stop past the line end, so the text after it wraps to the next line.
   */
  readonly keepsLineAlone?: true;
}

/**
 * The stop a tab reaches from the pen at `currentX` (`stopX` for its stops), and its width.
 *
 * A tab that opened the next line from a pen past the right indent (`reopenedPastIndent`) has
 * no width there, and its text may not run past the right indent: the text starts at the line
 * start and wraps at the indent (`ind`, `CT_Ind`, ECMA-376 Part 1, 17.3.1.12). The standard
 * defines only where a tab advances to (`tab`, `CT_Empty`, 17.3.3.32), so this is a layout rule.
 * An exclusion zone keeps the ordinary placement.
 *
 * At a stop past the margin, text that another tab ends follows `textAtStopPastMargin`.
 */
export function tabPlacement(
  context: TabContext,
  currentX: number,
  stopX: number,
  segmentRight: number
): TabPlacement {
  const { tabs, stopRight, tabEdge, rightEdge, positional, pastMargin, rtl } = context;
  const destination = tabDestinationForFlow(
    tabs,
    stopX,
    stopRight,
    tabEdge,
    currentX,
    rightEdge,
    positional,
    {
      pastMargin,
      rtl,
      segmentRight,
      alignedTabsPastIndent: context.alignedTabsPastIndent && !context.zonesActive,
    }
  );
  if (context.reopenedPastIndent && !context.zonesActive)
    return { destination: { ...destination, segmentRight: 0 }, width: 0 };
  if (destination.alignment === 'left')
    return {
      destination,
      width: tabAdvanceWidth(
        'left',
        positional === null ? stopX : currentX,
        destination.positionPt,
        0,
        0
      ),
    };
  const { segment } = context;
  const atStop = textAtStopPastMargin(context, destination, stopX);
  if (atStop?.kept === null)
    return { destination, width: Math.max(0, atStop.stop - stopX), keepsLineAlone: true };
  const decimalOffset =
    rtl && positional === null ? segment.rtlDecimalOffset : segment.decimalOffset;
  const width =
    alignedTabWidth(context, destination, positional === null ? stopX : currentX, atStop?.kept) ??
    tabAdvanceWidth(
      destination.alignment,
      positional === null ? stopX : currentX,
      destination.positionPt,
      // Beside an exclusion zone the whole text keeps its room, its end spaces included.
      context.zonesActive ? segment.width : segment.inkWidth,
      decimalOffset
    );
  return { destination, width };
}

/**
 * The words that stay on the line after a tab at a center, right, or decimal stop past the
 * margin, and the stop itself. Undefined where the ordinary bound rule (`alignedStopBound`)
 * applies.
 *
 * The rule applies when:
 * - another tab ends the text after the tab (a break or the paragraph end does not), and
 * - that text fits between the pen and its bound, the right indent.
 *
 * Then the text is aligned at the stop itself, and the part past the bound wraps:
 * - `kept`: the words between the start of the text so aligned (never before the pen) and the
 *   bound. They end at the bound (`alignedTabWidth`), also in a justified paragraph.
 * - `kept === null`: no word fits there. The tab keeps a line to itself
 *   (`TabPlacement.keepsLineAlone`).
 *
 * The ordinary rule stays for a legacy mode (these stops have no bound there,
 * `alignedTabsPastIndent`), an exclusion zone, a positional tab, a right-to-left paragraph, and
 * a text that `TabContext.onLine` cannot measure (a picture, an equation, an optional hyphen).
 *
 * The standard states only the alignment at the stop (`tab`, Custom Tab Stop, `CT_TabStop`,
 * ECMA-376 Part 1, 17.3.1.37; `ST_TabJc`, 17.18.84; `jc`, `CT_Jc`, 17.3.1.13) and where a tab
 * advances to (`tab`, `CT_Empty`, 17.3.3.32), so this is a layout rule.
 */
function textAtStopPastMargin(
  context: TabContext,
  destination: ReturnType<typeof tabDestinationForFlow>,
  stopX: number
): { readonly stop: number; readonly kept: TabSegmentOnLine | null } | undefined {
  const { bound, alignment } = destination;
  const { segment, tabs, tabEdge } = context;
  if (bound === undefined || !Number.isFinite(bound) || alignment === 'left') return undefined;
  if (!segment.endsAtTab) return undefined;
  if (context.zonesActive || context.rtl || context.positional !== null) return undefined;
  const stop = nextTabDestination(tabs, stopX, Number.POSITIVE_INFINITY).positionPt;
  if (!tabStopPastPen(stop, tabEdge)) return undefined;
  if (segment.inkWidth > bound - stopX + OVERFLOW_TOLERANCE_PT) return undefined;
  if (context.onLine(Number.POSITIVE_INFINITY) === null) return undefined;
  // A decimal stop aligns its decimal character, or the end of the whole text with its end
  // spaces when it has none (`measureFollowingTabSegment`), as `alignedTabWidth` does.
  const lead =
    alignment === 'center'
      ? segment.inkWidth / 2
      : alignment === 'right'
        ? segment.inkWidth
        : segment.decimalOffset;
  const room = bound - Math.max(stopX, stop - lead);
  return { stop, kept: room > 0 ? context.onLine(room) : null };
}

/**
 * The width of a tab at a center, right, or decimal stop whose text has a bound (`bound`, see
 * `alignedStopBound`), from the pen at `from`. Undefined where the plain advance applies.
 *
 * The text that the stop aligns is the part that stays on the tab's line: when the text after
 * the tab does not fit between the pen and the bound, the line keeps the words that fit there
 * and the stop aligns those. Aligned text that would pass the bound moves back until it ends at
 * the bound, never before the pen: text centered on a stop near the right edge ends flush with
 * the edge instead of wrapping its last word.
 *
 * In a justified paragraph (`jc`, `CT_Jc`, 17.3.1.13) a line that ends inside the text takes its
 * slack as stretch, so the tab has no width there.
 *
 * The aligned text is the text without the spaces that end it (`inkWidth`): a center or right
 * stop (`ST_TabJc`, 17.18.84) aligns the visible text, and the spaces follow it. A decimal stop
 * aligns the decimal character, or the end of a number before it (`measureFollowingTabSegment`),
 * or the end of the whole text when it has neither. When that point wraps away, it aligns the
 * end of the line with the spaces that hang there.
 *
 * An exclusion zone shapes the room on its own, so the plain advance stays there, except for a
 * right positional tab whose text goes on in a later passage (`prefixWidthInPassage`). A decimal
 * stop in a right-to-left paragraph keeps it when the line ends inside the text.
 */
function alignedTabWidth(
  context: TabContext,
  destination: ReturnType<typeof tabDestinationForFlow>,
  from: number,
  keptAtStop?: TabSegmentOnLine
): number | undefined {
  const { bound, alignment, positionPt } = destination;
  if (context.zonesActive) return prefixWidthInPassage(context, destination, from);
  if (bound === undefined || alignment === 'left') return undefined;
  const { segment, rtl } = context;
  // The room is this stop's own bound. The line breaker gives the line up to `segmentRight`, the
  // furthest bound of the line's tabs, so the two differ after an earlier tab with a further
  // bound. A pen past this bound then takes the plain advance to the stop reached.
  const room = bound - from;
  let width = segment.inkWidth;
  let decimalOffset = rtl ? segment.rtlDecimalOffset : segment.decimalOffset;
  if (keptAtStop !== undefined || width > room + OVERFLOW_TOLERANCE_PT) {
    // At a stop past the margin, the words that stay are given (`textAtStopPastMargin`). No room
    // (a pen at or past the bound) or no measure of the words that stay: the plain advance applies.
    const kept = keptAtStop ?? context.onLine(room);
    if (kept === null || (rtl && alignment === 'decimal')) return undefined;
    // The words that stay at a stop past the margin end at the bound, so the line wraps after them.
    if (kept.wraps && context.justified && keptAtStop === undefined) return 0;
    width = kept.width;
    // A decimal character or number end that wraps away leaves the end of the line on the stop:
    // the words that stay and the spaces that hang after them, as a decimal stop keeps the end
    // spaces of a text with neither.
    decimalOffset = Math.min(decimalOffset, kept.advance);
  }
  const lead = alignment === 'center' ? width / 2 : alignment === 'right' ? width : decimalOffset;
  return Math.max(0, Math.min(positionPt - lead, bound - width) - from);
}

/**
 * How far before the end of the passage the words of `prefixWidthInPassage` end. The pen then
 * stays in the passage, so a space in the next run hangs there. A pen at the end is already in
 * the next passage, and takes the space and the word before it along. The distance is more than
 * the tolerance of the passage lookup and less than the tolerance of a full line.
 */
const PASSAGE_END_INSET_PT = 0.000_01;

/**
 * The width of a right positional tab (`w:ptab`, `CT_PTab`, ECMA-376 Part 1 §17.3.3.23) from the
 * pen at `from`, when its text is wider than the passage beside a floating object
 * (`wp:wrapSquare`, `CT_WrapSquare`, §20.4.2.17) and goes on in a later passage of the line. The
 * words that fit in the first passage end at its end, and the other words follow the object. When
 * the first words are in a later passage, their width is known (`TabContext.passagePrefix`): the
 * distance from the pen to that passage's end includes the objects between them. The standard
 * states only the position of the tab, so this is a layout rule.
 *
 * A bullet or box with the East Asian font hint goes on with its label (`measureTabSegmentOnLine`,
 * `keepsLabels`): the words before it fill the passage, so the line breaker moves it too.
 *
 * Undefined keeps the plain advance: for text that fits, for a line without a later passage, and
 * where no word fits or `TabContext.onLine` cannot measure the text. A justified paragraph (`jc`,
 * `CT_Jc`, §17.3.1.13) keeps it too: the tab has no width before text that wraps.
 */
function prefixWidthInPassage(
  context: TabContext,
  destination: ReturnType<typeof tabDestinationForFlow>,
  from: number
): number | undefined {
  const { passageStop, passagePrefix, segment } = context;
  if (passageStop === undefined || context.justified) return undefined;
  // A positional tab at or behind the pen went to an ordinary stop instead.
  if (destination.alignment !== 'right' || destination.positionPt !== passageStop) return undefined;
  const room = passageStop - from;
  if (passagePrefix !== undefined) return Math.max(0, room - passagePrefix - PASSAGE_END_INSET_PT);
  if (segment.inkWidth <= room + OVERFLOW_TOLERANCE_PT) return undefined;
  if (context.passageContinues?.() !== true) return undefined;
  const kept = context.onLine(room);
  return kept?.wraps ? Math.max(0, room - kept.width - PASSAGE_END_INSET_PT) : undefined;
}

/**
 * The breaks the line breaker takes, for measuring the word after a tab: the same candidates and
 * the same line-open decision as line placement.
 */
export function tabWordBreaksFor(cjkBreaks: CjkParagraphBreaks | null): TabWordBreaks {
  return {
    boundaries: (piece) =>
      cjkBreaks?.boundaries(piece) ?? wordBoundaries(piece.text, !isLayoutOwnedPiece(piece)),
    opensAt: (piece, offset, before) =>
      fittedLineOpenDecision(piece, offset, before, piece.text.slice(offset), cjkBreaks) ===
      'opens',
    joinedAt: (piece, offset) => cjkBreaks?.joinedAt(piece, offset) === true,
  };
}

/**
 * Whether the next custom stop past `stopX` is a left stop that keeps its tab on the line: in
 * mode 15 a stop after the right indent and up to the margin, where the text after it runs to
 * the margin; in a legacy document (`pastMargin`) a stop at or past the right indent, where it
 * may run past the margin.
 */
export function leftStopKeepsTab(context: TabContext, stopX: number): boolean {
  const { stopRight, tabEdge } = context;
  const stop = context.tabs.stops.find(
    (candidate) => !candidate.numberingOnly && tabStopPastPen(candidate.positionPt, stopX)
  );
  if (stop?.alignment !== 'left') return false;
  return context.pastMargin
    ? stop.positionPt >= stopRight - TAB_PEN_TOLERANCE_PT
    : tabStopPastPen(stop.positionPt, stopRight) && !tabStopPastPen(stop.positionPt, tabEdge);
}

/**
 * Whether a tab opens the next line with the word after it (`w:tab`, Tab Character, `CT_Empty`,
 * ECMA-376 Part 1, 17.3.3.32). The standard defines only where a tab advances to. A tab and the
 * unbreakable word after it stay together: when the word would overflow the room after the tab
 * placed at `pen`, the tab moves down and reaches its stop on the next line (`fresh`).
 *
 * At a left stop there, the word starts at the stop even when it is too wide for the rest of
 * the line: it is chopped after the stop like a word after leading tabs, and opens the line after
 * it only when no character fits. A floating object on the page does not change that. Where that
 * chop is not available, the tab moves only when the two fit on the fresh line: when the tab turns
 * the chop off (`fresh.chopsWord`), when a piece of the word cannot be chopped, at a left stop that
 * keeps its tab on the line, and at an aligned stop, which aligns the whole word.
 *
 * A custom left stop (w:tab, CT_TabStop, §17.3.1.37) between the indent and margin can
 * keep its tab while the word wraps. In mode 15, if the fresh line offers an earlier
 * stop inside the indent, move the tab with its word. The legacy and wrap limits stay.
 *
 * The room after the tab is the room its text gets once the tab is placed (`roomAfterTab`), on
 * this line and on the fresh line: after a custom stop past the right indent (`ind`, Paragraph
 * Indentation, `CT_Ind`, 17.3.1.12), its text may run past that indent, to the bound of an
 * aligned stop (`alignedStopBound`). A right-aligned page number on such a stop in a table of
 * contents fits, so its tab stays on the line.
 *
 * A tab that keeps a line to itself (`TabPlacement.keepsLineAlone`), here or on the fresh line,
 * always opens the next line.
 */
export function tabCarriesItsWord(
  context: TabContext,
  word: WordAfterTab,
  placed: TabPlacement,
  pen: { readonly x: number; readonly stopX: number; readonly room: number },
  fresh: { readonly x: number; readonly room: number; readonly chopsWord: boolean }
): boolean {
  if (placed.keepsLineAlone) return true;
  const { width } = word;
  const fits = (at: { readonly width: number }, room: number) =>
    at.width + width <= room + OVERFLOW_TOLERANCE_PT;
  if (width <= 0 || fits(placed, roomAfterTab(context, placed, pen))) return false;
  if (
    leftStopKeepsTab(context, pen.stopX) &&
    (context.pastMargin || context.zonesActive || leftStopKeepsTab(context, fresh.x))
  )
    return false;
  const onFreshLine = tabPlacement(context, fresh.x, fresh.x, 0);
  if (onFreshLine.keepsLineAlone) return true;
  // Left-to-right only: the caller passes plain tabs (`plainTab`), which excludes RTL paragraphs.
  const chopsAfterStop =
    fresh.chopsWord &&
    word.choppable &&
    onFreshLine.destination.alignment === 'left' &&
    !leftStopKeepsTab(context, fresh.x);
  return chopsAfterStop || fits(onFreshLine, roomAfterTab(context, onFreshLine, fresh));
}

/**
 * The room ahead of the pen `at.x` once a tab is placed there: the line's own room, or up to the
 * point its text may run to (`segmentRight`), as line placement extends the line after the tab.
 * An exclusion zone keeps the line's own room.
 */
function roomAfterTab(
  context: TabContext,
  placed: TabPlacement,
  at: { readonly x: number; readonly room: number }
): number {
  if (context.zonesActive) return at.room;
  return Math.max(at.room, placed.destination.segmentRight - at.x);
}

/**
 * Whether a tab lets the word after it be chopped after its stop on a fresh line, as a word after
 * leading tabs is: an ordinary tab, not a field result or a note mark.
 */
export function tabAllowsWordChop(tab: FieldAwarePiece): boolean {
  return !isLayoutOwnedPiece(tab) && !tab.noteNav && !tab.fieldAtom;
}

/**
 * The cell scope for replaying a tab past the cell edge before content that follows it: off
 * when the paragraph holds consecutive tabs. A tab whose next stop lies past the edge still
 * opens the next line through `tabClosesLine`'s general rule, whether tabs repeat or not.
 */
export function cellTabReplayScope(
  scope: CellAnchorScope | undefined,
  pieces: readonly { readonly text: string }[]
): CellAnchorScope | undefined {
  if (!scope?.inTableCell) return undefined;
  let previousTab = false;
  for (const piece of pieces) {
    for (let offset = 0; offset < piece.text.length; offset += 1) {
      const tab = piece.text[offset] === '\t';
      if (tab && previousTab) return undefined;
      previousTab = tab;
    }
  }
  return scope;
}
