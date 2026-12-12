import { splitPunctuationSpaces } from './span-parts.ts';
import { OVERFLOW_TOLERANCE_PT, SLACK_RESIDUE_PT } from './paragraph-alignment-tolerance.ts';
import { lineHangingPunctuationAdvance } from './line-hanging-punctuation.ts';
import type { PendingLine } from './pending-line.ts';
import { shrinkJustifiedSpans } from './paragraph-space-shrink.ts';
import { insideFitTextGroup } from './fit-text-groups.ts';
import { PAGE_BREAK_CHAR, type OoxmlProperty } from '@docx-editor.dev/core/store';
import { paragraphIsRtl, reorderBidiSpans, splitBidiTrailingWhitespace } from './rtl-paragraph.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import { measureDisplayText } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import { stretchBalancedSpaces } from './balanced-space-stretch.ts';
import { justifyCjkSpans } from './cjk-justify.ts';
import { distributeLineCharacters, spacesAbsorbSlack } from './distributed-character-spacing.ts';
import type { DistributedSpacing } from './distributed-spacing.ts';
import type { SpaceShrinkFloor } from './space-shrink-rule.ts';
import {
  endsWithSpaceSlot,
  withoutLineEndWhitespace,
  withoutTrailingSpaces,
  withoutTrailingZeroWidthSpaces,
  endsWithJustificationSlot,
} from './trailing-spaces.ts';
import { clipJustifiedSpaces } from './line-end-whitespace.ts';
import { closingRunBorderPad } from './run-border-advance.ts';
import { hangTrailingFixedWidthSpaces, isFixedWidthSpaceRun } from './fixed-width-spaces.ts';
import { alignBidiTrailingSpaces, bidiTrailingSpaces } from './bidi-trailing-spaces.ts';
import {
  alignCharacterBreakLine,
  justifyBeforeEndSpaces,
  lineSpacesAreContent,
  spreadLineWithEndSpaces,
} from './character-break-alignment.ts';
import {
  alignBidiPassageSpans,
  alignPassageSpans,
  isMirroredPassageList,
  partUsedWidth,
  type LinePassage,
  type MirroredLinePassage,
} from './passage-alignment.ts';

/** Horizontal alignment of a paragraph (`w:jc`, ECMA-376 §17.3.1.13). */
export type Alignment = 'left' | 'center' | 'right' | 'both';

/**
 * The PHYSICAL alignment of a paragraph.
 *
 * In a bidi paragraph layout reads `left` and `right` as the leading and trailing edges, the
 * same as `start` and `end`: `<w:bidi/><w:jc w:val="left"/>` sits at the right margin
 * (verified against expected PDF output). The kashida and Thai variants justify.
 */
export function paragraphAlignment(props: readonly OoxmlProperty[]): Alignment {
  const rtl = paragraphIsRtl(props);
  const leading: Alignment = rtl ? 'right' : 'left';
  const trailing: Alignment = rtl ? 'left' : 'right';
  let alignment: Alignment = leading;
  for (const property of props) {
    if (property.localName !== 'jc') continue;
    switch (property.attributes?.val) {
      case 'center':
        alignment = 'center';
        break;
      case 'right':
      case 'end':
        alignment = trailing;
        break;
      case 'both':
      case 'distribute':
      case 'lowKashida':
      case 'mediumKashida':
      case 'highKashida':
      case 'thaiDistribute':
        alignment = 'both';
        break;
      default:
        alignment = leading;
    }
  }
  return alignment;
}

/**
 * The `w:jc` value that puts a paragraph at a PHYSICAL edge, the inverse of
 * {@link paragraphAlignment}: a bidi paragraph reaches its right margin with `left`.
 */
export function jcValueForAlignment(
  alignment: 'left' | 'center' | 'right' | 'justify' | 'both',
  rtl: boolean
): string {
  if (alignment === 'center') return 'center';
  if (alignment === 'justify' || alignment === 'both') return 'both';
  if (!rtl) return alignment;
  return alignment === 'left' ? 'right' : 'left';
}

/**
 * A table cell ignores its page breaks, so a line that wrapped right after one aligns as the
 * same line without it: otherwise the break span would end the content, and the space before
 * it would count as text. The breaks then follow the aligned text. Null when the line does
 * not end with such a break, or holds nothing else.
 */
function alignBeforeIgnoredBreaks(
  spans: readonly StyleSpanRecord[],
  align: (content: readonly StyleSpanRecord[]) => readonly StyleSpanRecord[]
): readonly StyleSpanRecord[] | null {
  let end = spans.length;
  while (end > 0 && spans[end - 1]!.text === PAGE_BREAK_CHAR && spans[end - 1]!.box.width === 0) {
    end -= 1;
  }
  if (end === 0 || end === spans.length) return null;
  const aligned = align(spans.slice(0, end));
  const before = spans[end - 1]!;
  const after = aligned[aligned.length - 1]!;
  const shift = after.box.x + after.box.width - (before.box.x + before.box.width);
  return [
    ...aligned,
    ...spans.slice(end).map((span) => ({ ...span, box: { ...span.box, x: span.box.x + shift } })),
  ];
}

/**
 * Align logical spans before bidi reordering. Layout publishes the shared geometry.
 * Justification expands inter-word spaces, matching paint's CSS word-spacing.
 * Empty lines stay unchanged; callers publish their aligned origin as contentX.
 */
function alignLogicalSpans(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  indentLeft: number,
  available: number,
  alignment: Alignment,
  isLastLine: boolean,
  lineUsedWidth: number | undefined,
  paragraphRtl: boolean,
  pageBreaksIgnored: boolean,
  lastLineShrinks: boolean,
  distributed: DistributedSpacing | undefined,
  eastAsianSpacing: boolean,
  hangingPunctuationAdvance: number,
  floor?: SpaceShrinkFloor,
  keepsBalancedSpaces = false,
  closedByBreak = endsInBreak(spans),
  spacesAreContent = false,
  noBreakSpacesStretch = false
): readonly StyleSpanRecord[] {
  if (spans.length === 0) return spans;
  // An unbounded line (a measuring pass) has no far edge to align or justify against.
  if (alignment === 'left' || !Number.isFinite(available)) return spans;
  // Lines that break at characters count the spaces that end them (`spacesAreContent`).
  if (spacesAreContent && alignment !== 'both')
    return alignCharacterBreakLine(spans, alignment, indentLeft, available, lineUsedWidth);
  if (spacesAreContent && alignment === 'both') {
    const spread =
      isLastLine && hangingPunctuationAdvance === 0
        ? null
        : spreadLineWithEndSpaces(spans, measurer, indentLeft, available, distributed);
    if (spread) return spread;
    return justifyBeforeEndSpaces(spans, available, (content, measure) =>
      alignLogicalSpans(
        content,
        measurer,
        indentLeft,
        measure,
        alignment,
        isLastLine,
        lineUsedWidth,
        paragraphRtl,
        pageBreaksIgnored,
        lastLineShrinks,
        distributed,
        eastAsianSpacing,
        hangingPunctuationAdvance,
        floor,
        keepsBalancedSpaces,
        closedByBreak,
        false,
        noBreakSpacesStretch
      )
    );
  }
  if (pageBreaksIgnored) {
    const aligned = alignBeforeIgnoredBreaks(spans, (content) =>
      alignLogicalSpans(
        content,
        measurer,
        indentLeft,
        available,
        alignment,
        isLastLine,
        lineUsedWidth,
        paragraphRtl,
        false,
        lastLineShrinks,
        distributed,
        eastAsianSpacing,
        hangingPunctuationAdvance,
        floor,
        keepsBalancedSpaces,
        endsInBreak(content),
        false,
        noBreakSpacesStretch
      )
    );
    if (aligned) return aligned;
  }

  let trailingEnd = spans.length;
  while (
    trailingEnd > 0 &&
    spans[trailingEnd - 1]!.box.width === 0 &&
    (spans[trailingEnd - 1]!.text === '\n' || spans[trailingEnd - 1]!.text === PAGE_BREAK_CHAR)
  ) {
    trailingEnd -= 1;
  }
  let trailingStart = trailingEnd;
  while (trailingStart > 0 && spans[trailingStart - 1]!.lineEndWhitespace) {
    trailingStart -= 1;
  }
  const lastContentSpan = spans[trailingEnd - 1];
  // Clipped whitespace runs hang past the content: with two of them the last one is a
  // zero-width span AT the measure, so last-span arithmetic reports no slack at all. The
  // content ends where the first hanging span starts, whatever hangs after it.
  // Breaks alone do not hang: the content then ends where its own whitespace starts.
  const hangingStart =
    trailingStart < trailingEnd ? spans[trailingStart]!.box.x - indentLeft : undefined;
  const spansReachLineEnd =
    lineUsedWidth !== undefined &&
    lastContentSpan !== undefined &&
    Math.abs(lastContentSpan.box.x + lastContentSpan.box.width - indentLeft - lineUsedWidth) <=
      OVERFLOW_TOLERANCE_PT;
  const visible = visibleTextEnd(spans, trailingEnd, indentLeft, lineUsedWidth, measurer);
  if (
    trailingStart < trailingEnd &&
    spansReachLineEnd &&
    (alignment === 'center' || alignment === 'right')
  ) {
    const slack =
      available -
      (paragraphRtl || visible === undefined ? hangingStart! : Math.min(hangingStart!, visible));
    if (slack <= 0) return spans;
    const offset = alignment === 'center' ? slack / 2 : slack;
    const clipsAtMargin = (lineUsedWidth ?? 0) >= available - OVERFLOW_TOLERANCE_PT;
    let fillX = spans[trailingStart]!.box.x + offset;
    return spans.map((span, index) => {
      if (index < trailingStart) return { ...span, box: { ...span.box, x: span.box.x + offset } };
      if (!clipsAtMargin) return { ...span, box: { ...span.box, x: span.box.x + offset } };
      const width = Math.min(span.box.width, Math.max(0, indentLeft + available - fillX));
      const aligned = { ...span, box: { ...span.box, x: fillX, width } };
      fillX += width;
      return aligned;
    });
  }

  // Trailing whitespace hangs into the margin rather than pushing the text off-centre, which
  // is the expected behavior and what stops a line ending in a space from looking misaligned.
  const last = spans[spans.length - 1]!;
  // `box.width` was reserved from the DRAWN text, so the visible part has to be measured the
  // same way: the difference is what the trailing whitespace measures, and mixing a drawn
  // total with a source-measured visible part reports nearly the whole span as whitespace.
  // Centre and right pass `lineUsedWidth` and never read this; the path that does is a
  // JUSTIFIED non-last line, where an over-reported `trailing` inflates `slack` and
  // over-stretches the line. Measured only on that path.
  // Only U+0020 hangs. A tab or no-break space remains content after bidi alignment
  // separates the zero-width break that follows it.
  const trailingWhitespaceOf = (
    span: StyleSpanRecord,
    visible = withoutTrailingSpaces(span.text)
  ): number =>
    visible === span.text
      ? 0
      : span.box.width -
        measureDisplayText(visible, styleForFontSlot(span.style, span.fontSlot), measurer);
  // The content ends at the last span holding more than U+0020 spaces. A break closing the
  // line, and spaces in spans of their own, are not content: they hang. Before a break only
  // U+0020 hangs; a tab or a no-break space there is content.
  let contentLast = trailingEnd - 1;
  while (contentLast > 0 && withoutTrailingSpaces(spans[contentLast]!.text) === '') {
    contentLast -= 1;
  }
  const contentEnd = spans[contentLast] ?? last;
  const contentEndWithoutTrailingWhitespace = (): number => {
    const end = contentEnd.box.x - indentLeft + contentEnd.box.width;
    const used =
      end -
      trailingWhitespaceOf(
        contentEnd,
        contentEnd === last ? undefined : withoutTrailingSpaces(contentEnd.text)
      );
    // A space before a zero-width space is content while it fits; it hangs when it overflows.
    if (used <= available + OVERFLOW_TOLERANCE_PT) return used;
    return end - trailingWhitespaceOf(contentEnd, withoutLineEndWhitespace(contentEnd.text));
  };
  // Justification uses the last visible word. The spaces that fit before the
  // first clipped one also hang. A tab or no-break space remains content.
  const hangsAfterOwnSpace =
    alignment === 'both' &&
    !paragraphRtl &&
    lineUsedWidth === undefined &&
    trailingStart > 0 &&
    trailingStart < trailingEnd;
  let used =
    lineUsedWidth ??
    (hangsAfterOwnSpace ? visible : undefined) ??
    hangingStart ??
    contentEndWithoutTrailingWhitespace();
  // A justified line keeps the closing side of the border it ends in inside the measure.
  if (lineUsedWidth === undefined && !paragraphRtl) used += closingRunBorderPad(contentEnd);
  let rtlTrailingAdvance = 0;
  // A space retained at a natural wrap still owns its model/caret advance, but layout
  // centers/right-aligns the visible text. Do not subtract from drawing-owned width,
  // tabs or nonbreaking spaces: only a text span reaching the measured line end qualifies.
  // A space before a zero-width space is content while it fits, and hangs when it overflows.
  // The span's box can be priced to the room left, so the text decides the overflow.
  const overflowingSlot =
    lastContentSpan !== undefined &&
    !lastContentSpan.text.endsWith(' ') &&
    endsWithSpaceSlot(lastContentSpan.text) &&
    lastContentSpan.box.x -
      indentLeft +
      measureDisplayText(
        lastContentSpan.text,
        styleForFontSlot(lastContentSpan.style, lastContentSpan.fontSlot),
        measurer
      ) >
      available + OVERFLOW_TOLERANCE_PT;
  if (
    (alignment === 'center' || alignment === 'right') &&
    spansReachLineEnd &&
    (lastContentSpan?.text.endsWith(' ') || overflowingSlot) &&
    !lastContentSpan.lineEndWhitespace
  ) {
    const visible = overflowingSlot
      ? withoutLineEndWhitespace(lastContentSpan.text)
      : withoutTrailingSpaces(lastContentSpan.text);
    const width = measureDisplayText(
      visible,
      styleForFontSlot(lastContentSpan.style, lastContentSpan.fontSlot),
      measurer
    );
    const trailing = Math.max(0, lastContentSpan.box.width - width);
    used -= trailing;
    // Bidi puts these spaces before the visible text. Move the full line back by
    // their advance, so right/center alignment still anchors the visible glyphs.
    if (paragraphRtl) rtlTrailingAdvance = trailing;
  }
  // Every trailing U+0020 hangs past a centred or right-aligned line, also the spaces that
  // still fit before the measure and the one that closes the last word's span.
  // A border that closes before those spaces keeps its closing side with the visible text.
  if ((alignment === 'center' || alignment === 'right') && !paragraphRtl && visible !== undefined) {
    const hangsPastBorder = spans.some((span) => span.borderEndTrimPt !== undefined);
    used = hangsPastBorder ? visible + closingRunBorderPad(contentEnd) : Math.min(used, visible);
  }
  // The hanging mark keeps its advance outside the measure; only its prefix fills the line.
  if (alignment === 'both') used -= hangingPunctuationAdvance;
  const slack = available - used;
  // A last line compresses only when the flow kept the paragraph's last word by borrowing
  // inter-word space. Hanging punctuation also overflows a line, and keeps its spacing.
  if (slack < -0.001 && alignment === 'both' && (!isLastLine || lastLineShrinks))
    return shrinkJustifiedSpans(
      spans,
      -slack,
      measurer,
      hangsAfterOwnSpace ? trailingStart - 1 : Math.max(0, contentLast),
      floor,
      paragraphRtl,
      keepsBalancedSpaces
    );
  // A line that fills its measure can leave a rounding residue, which must not become spacing.
  if (slack <= SLACK_RESIDUE_PT) return spans;

  // The last line of a justified paragraph is set flush left, never stretched.
  if (alignment === 'both') {
    if (isLastLine && hangingPunctuationAdvance === 0) return spans;
    // Zero-width spaces closing the line take no room, so the boundary before them is no slot.
    let slotEnd = Math.min(trailingStart, contentLast + 1);
    while (
      slotEnd > 1 &&
      spans[slotEnd - 1]!.text.length > 0 &&
      withoutTrailingZeroWidthSpaces(spans[slotEnd - 1]!.text) === ''
    )
      slotEnd -= 1;
    const centered = (): readonly StyleSpanRecord[] =>
      spans.map((span) => ({ ...span, box: { ...span.box, x: span.box.x + slack / 2 } }));
    // The start edge is the right one in a right-to-left paragraph.
    const atStartEdge = (): readonly StyleSpanRecord[] => {
      if (!paragraphRtl) return spans;
      const start = slack - rtlTrailingAdvance;
      return spans.map((span) => ({ ...span, box: { ...span.box, x: span.box.x + start } }));
    };
    const finish = (stretched: readonly StyleSpanRecord[]) =>
      hangsAfterOwnSpace &&
      visible !== undefined &&
      !distributed &&
      spans[trailingStart]!.text.startsWith(' ')
        ? clipJustifiedSpaces(stretched, spans.length - contentLast - 1, indentLeft + available)
        : stretched;
    // Float advances hold their reserved positions, so a line with one never moves.
    const floatReserved = spans.some((span) => (span.wrapAdvanceBefore ?? 0) > 0.001);
    // A line with a tab stretches only the text after its last tab (`w:tab`, CT_Empty,
    // ECMA-376 §17.3.3.32): the tab holds its stop, so the text before it keeps its natural
    // spacing. Text that a center, right or decimal stop (ST_TabJc, §17.18.84) places does
    // not stretch either: the stop decides where it sits. Float advances hold their reserved
    // positions, and a right-to-left distributed line keeps its own rules.
    const tabIndex =
      !floatReserved && (distributed === undefined || !paragraphRtl)
        ? lastTabBefore(spans, slotEnd)
        : -1;
    if (tabIndex >= 0) {
      const from = tabIndex + 1;
      const stretched =
        from < slotEnd && !tabPlacesText(spans[tabIndex]!, distributed !== undefined, closedByBreak)
          ? stretchJustifiedLine(
              spans.slice(from),
              measurer,
              slack,
              slotEnd - from,
              distributed,
              distributed !== undefined,
              spans[tabIndex]!.box.x + spans[tabIndex]!.box.width,
              paragraphRtl,
              eastAsianSpacing,
              noBreakSpacesStretch
            )
          : null;
      if (stretched) return finish([...spans.slice(0, from), ...stretched]);
      // Nothing stretches: a distributed line centers with its tab positions, and a justified
      // line (`w:jc`, CT_Jc, §17.3.1.13) stays at its start edge.
      if (distributed !== undefined) return centered();
      return atStartEdge();
    }
    // A distributed line with nothing to stretch, such as a single word or character, centers.
    const centers =
      distributed !== undefined &&
      !floatReserved &&
      !spans.some((span) => span.text.includes('\t'));
    const stretched = stretchJustifiedLine(
      spans,
      measurer,
      slack,
      slotEnd,
      distributed,
      centers,
      indentLeft,
      paragraphRtl,
      eastAsianSpacing,
      noBreakSpacesStretch
    );
    if (stretched) return finish(stretched);
    // Nothing to stretch, such as one word before a manual line break: a distributed line
    // centers; any other line stays at its start edge, the right one in a right-to-left paragraph.
    return centers ? centered() : atStartEdge();
  }

  const offset = (alignment === 'center' ? slack / 2 : slack) - rtlTrailingAdvance;
  return spans.map((span) => ({ ...span, box: { ...span.box, x: span.box.x + offset } }));
}

/**
 * Whether the stop a tab span reached places the text after it, so that this text cannot
 * stretch. A left stop never does. A center, right or decimal stop does on a line that a
 * break closes (`closedByBreak`), while the tab keeps some width. On a line that wraps, the
 * text runs on past such a stop to the line end, and stretches as plain text. On a
 * `distributed` line every such stop places its text.
 */
function tabPlacesText(
  tab: StyleSpanRecord,
  distributed: boolean,
  closedByBreak: boolean
): boolean {
  if (tab.tabAlignment === undefined) return false;
  if (distributed) return true;
  return closedByBreak && tab.box.width > OVERFLOW_TOLERANCE_PT;
}

/**
 * Whether a zero-width line or page break span closes the line. A table cell ignores its
 * page breaks (`pageBreaksIgnored`), so there only a line break does.
 */
function endsInBreak(spans: readonly StyleSpanRecord[], pageBreaksIgnored = false): boolean {
  let end = spans.length;
  if (pageBreaksIgnored)
    while (end > 0 && spans[end - 1]!.text === PAGE_BREAK_CHAR && spans[end - 1]!.box.width === 0)
      end -= 1;
  const last = spans[end - 1];
  return (
    last !== undefined &&
    last.box.width === 0 &&
    (last.text === '\n' || last.text === PAGE_BREAK_CHAR)
  );
}

/** The index of the last tab span before `end`, or -1. */
function lastTabBefore(spans: readonly StyleSpanRecord[], end: number): number {
  for (let index = Math.min(end, spans.length) - 1; index >= 0; index -= 1) {
    if (spans[index]!.text.includes('\t')) return index;
  }
  return -1;
}

/**
 * Stretch a justified or distributed line, or the part of one after its last tab, by `slack`
 * over `spans[0, slotEnd)`. `distributed` is the spacing of a distributed line, undefined for
 * an ordinary justified line. `spreads` says whether the line may spread its characters or
 * center: a distributed line with no reserved position. `origin` is the x where the text to
 * stretch starts: the line start, or the end of the last tab. Returns null when nothing can
 * stretch, so the caller decides where the line sits.
 */
function stretchJustifiedLine(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  slack: number,
  slotEnd: number,
  distributed: DistributedSpacing | undefined,
  spreads: boolean,
  origin: number,
  paragraphRtl = false,
  eastAsianSpacing = true,
  noBreakSpacesStretch = false
): readonly StyleSpanRecord[] | null {
  // Spaces before the first character of a justified line's stretched text keep their
  // advance, whichever rule below stretches the rest. A space after an inline object is not
  // such a space: its span starts past `origin`, or past the space before it. A distributed
  // line keeps them in the space rule only.
  let lead = 0;
  let leadEnd = origin;
  while (
    distributed === undefined &&
    lead < slotEnd - 1 &&
    withoutTrailingSpaces(spans[lead]!.text) === '' &&
    Math.abs(spans[lead]!.box.x - leadEnd) <= OVERFLOW_TOLERANCE_PT
  ) {
    leadEnd = spans[lead]!.box.x + spans[lead]!.box.width;
    lead += 1;
  }
  if (lead > 0) {
    const rest = stretchJustifiedLine(
      spans.slice(lead),
      measurer,
      slack,
      slotEnd - lead,
      distributed,
      spreads,
      origin,
      paragraphRtl,
      eastAsianSpacing,
      noBreakSpacesStretch
    );
    return rest ? [...spans.slice(0, lead), ...rest] : null;
  }
  // Character distribution, unless the spaces can take all the slack: the line then sets
  // as a justified line, and only its spaces stretch.
  let spacesOnly = false;
  if (spreads && distributed !== undefined && distributed !== 'spaces' && !paragraphRtl) {
    spacesOnly = spacesAbsorbSlack(spans, measurer, slack, slotEnd, distributed);
    if (!spacesOnly) return distributeLineCharacters(spans, measurer, slack, slotEnd, distributed);
  }
  // Spaces at the balanced width set the common width that every space stretches to. Bidi
  // places a right-to-left line again from its widths, so it keeps the rules below.
  const balanced = paragraphRtl
    ? null
    : stretchBalancedSpaces(spans, measurer, slack, slotEnd, distributed !== undefined);
  if (balanced) return balanced;
  // Document defaults can turn East Asian justification off; a justified line then
  // stretches only its spaces. Distributed lines keep their own rules.
  const eastAsian = eastAsianSpacing || distributed !== undefined;
  const justified =
    spacesOnly || !eastAsian ? null : justifyCjkSpans(spans, measurer, slack, distributed);
  if (justified) return justified === spans && spreads ? null : justified;
  // Only boundaries after an expandable space receive slack — the same slots paint stretches
  // with `word-spacing`. A uniform step across every span pair invented gaps before tabs and
  // run splits and drifted every later caret by N×step. Hanging whitespace runs are not
  // slots either: a boundary between two of them took a share of the slack from the words.
  if (noBreakSpacesStretch && !paragraphRtl && distributed === undefined) {
    const split = splitPunctuationSpaces(spans, slotEnd, measurer);
    slotEnd += split.length - spans.length;
    spans = split;
  }
  const gapBefore: number[] = [];
  // Spaces before a distributed line's first character keep their advance.
  let slotStart = 1;
  if (distributed !== undefined) {
    while (slotStart < slotEnd && withoutTrailingSpaces(spans[slotStart - 1]!.text) === '')
      slotStart += 1;
  }
  for (let index = slotStart; index < slotEnd; index += 1) {
    // A space inside a fitted group is not a slot: the group keeps its stated width.
    if (insideFitTextGroup(spans[index - 1]!, spans[index]!)) continue;
    if (endsWithJustificationSlot(spans[index - 1]!.text, noBreakSpacesStretch))
      gapBefore.push(index);
  }
  if (gapBefore.length === 0) return null;
  const step = slack / gapBefore.length;
  const gapSet = new Set(gapBefore);
  let shift = 0;
  return spans.map((span, index) => {
    if (gapSet.has(index)) shift += step;
    return shift === 0 ? span : { ...span, box: { ...span.box, x: span.box.x + shift } };
  });
}

/**
 * Whether a line aligns as its paragraph's last line: it is that line, or a page or column
 * break closes it. Under the `pageBreakLinesStretch` compatibility rule, a page or column
 * break does not; under `unstretchedManualBreakLines`, a manual line break does. A distributed
 * paragraph (`w:jc w:val="distribute"`) stretches a line before such a break as it does any
 * other.
 */
export function setsLikeLastLine(
  props: readonly OoxmlProperty[],
  line: {
    readonly pageBreakAfter?: boolean;
    readonly columnBreakAfter?: boolean;
    readonly manualBreakAfter?: true;
  },
  isLastLine: boolean,
  compatibility?: {
    readonly unstretchedManualBreakLines?: true;
    readonly pageBreakLinesStretch?: true;
  }
): boolean {
  const pageBreakSetsLast =
    (line.pageBreakAfter === true || line.columnBreakAfter === true) &&
    compatibility?.pageBreakLinesStretch !== true;
  const manualBreakSetsLast =
    line.manualBreakAfter === true && compatibility?.unstretchedManualBreakLines === true;
  if (!isLastLine && !pageBreakSetsLast && !manualBreakSetsLast) return false;
  // Distributed paragraphs stretch their final line and every passage beside a float.
  return !isDistributedAlignment(props);
}

/** Whether the paragraph is distributed (`w:jc w:val="distribute"`); the last `w:jc` wins. */
export function isDistributedAlignment(props: readonly OoxmlProperty[]): boolean {
  let distributed = false;
  for (const property of props) {
    if (property.localName === 'jc') distributed = property.attributes?.val === 'distribute';
  }
  return distributed;
}

/**
 * The {@link DistributedSpacing} of a paragraph's lines, or undefined when it is not
 * distributed. `document` is the style cascade, which carries the document's choice.
 */
export function paragraphDistributedSpacing(
  props: readonly OoxmlProperty[],
  document: { readonly distributedSpacing?: DistributedSpacing } | undefined
): DistributedSpacing | undefined {
  if (!isDistributedAlignment(props)) return undefined;
  return document?.distributedSpacing ?? 'spaces';
}

/**
 * {@link setsLikeLastLine} for a line laid out in a box: a table cell, a header or footer, a
 * note, or a text box. A table cell ignores page breaks, so there only a manual line break
 * can close a line. In the other stories a page break still closes its line. Column breaks
 * do not change how a line in a box aligns.
 */
export function boxLineSetsLikeLastLine(
  props: readonly OoxmlProperty[],
  line: { readonly pageBreakAfter?: boolean; readonly manualBreakAfter?: true },
  isLastLine: boolean,
  compatibility?: Parameters<typeof setsLikeLastLine>[3]
): boolean {
  if (isLastLine) return setsLikeLastLine(props, line, true, compatibility);
  // A line that no break closes aligns as an inner line.
  if (line.pageBreakAfter !== true && line.manualBreakAfter !== true) return false;
  const closing = {
    ...(line.pageBreakAfter === true ? { pageBreakAfter: true } : {}),
    ...(line.manualBreakAfter === true ? { manualBreakAfter: true as const } : {}),
  };
  return setsLikeLastLine(props, closing, false, compatibility);
}

/**
 * Align one line. `lastLineShrinks` is the line's `PendingLine.spaceShrink`: without
 * it, a justified last line that overflows keeps its natural spacing. `passages` are the float
 * passages of a line that steps over a float; each part of the line aligns inside its own.
 * `eastAsianSpacing` false (see `CjkTypographySettings.eastAsianSpacing`) keeps justified East
 * Asian text from spreading between its characters. `keepsBalancedSpaces`
 * (`CjkTypographySettings.balancedSpaceShrink`) keeps a space at the balanced width when the
 * line shrinks its spaces.
 */
export function alignSpans(
  lineSpans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  indentLeft: number,
  available: number,
  alignment: Alignment,
  isLastLine: boolean,
  lineUsedWidth?: number,
  paragraphRtl = lineSpans.some((span) => span.style.shaping?.baseLevel === 1),
  pageBreaksIgnored = false,
  lastLineShrinks = false,
  passages?: readonly LinePassage[],
  distributed?: DistributedSpacing,
  eastAsianSpacing = true,
  pendingLine?: PendingLine,
  keepsBalancedSpaces = false,
  // The bidi-passage call passes the value of its whole line.
  spacesAreContent = lineSpacesAreContent(pendingLine, alignment, isLastLine, distributed),
  // The `noBreakSpacesStretch` compatibility rule: a span-final U+00A0 is a justification slot.
  noBreakSpacesStretch = false
): readonly StyleSpanRecord[] {
  const hangingPunctuationAdvance = pendingLine ? lineHangingPunctuationAdvance(pendingLine) : 0;
  // A right-to-left last line aligns to the right, unless the flow kept its last word by
  // borrowing inter-word space: then it compresses as justified text does.
  // A line whose final mark hangs fills the measure before the mark at every alignment. Only
  // legacy compatibility modes hang marks outside justified paragraphs, and only they compress
  // the spaces of a line at every alignment.
  const effective =
    hangingPunctuationAdvance > 0 || pendingLine?.compressesSpaces !== undefined
      ? 'both'
      : alignment === 'both' && isLastLine && paragraphRtl && !lastLineShrinks
        ? 'right'
        : alignment;
  // Fixed-width spaces that end the line hang as U+0020 does, also where they fit.
  const spans =
    (effective === 'left' && !paragraphRtl) || spacesAreContent
      ? lineSpans
      : hangTrailingFixedWidthSpaces(lineSpans);
  const split = splitBidiTrailingWhitespace(spans, measurer);
  const bidiLine = paragraphRtl || split.some(isRightToLeft);
  if (passages && passages.length > 1 && !bidiLine) {
    const aligned = alignPassageSpans(split, passages, (part, passage, isLastPart) =>
      alignLogicalSpans(
        part,
        measurer,
        passage.start,
        Math.max(1, passage.end - passage.start),
        effective,
        isLastLine && isLastPart,
        effective === 'center' || effective === 'right' ? partUsedWidth(part, passage) : undefined,
        false,
        pageBreaksIgnored,
        lastLineShrinks,
        distributed,
        eastAsianSpacing,
        isLastPart ? hangingPunctuationAdvance : 0,
        pendingLine?.compressesSpaces,
        keepsBalancedSpaces,
        undefined,
        spacesAreContent,
        noBreakSpacesStretch
      )
    );
    if (aligned) return reorderBidiSpans(aligned, false, pageBreaksIgnored);
  } else if (passages && (isMirroredPassageList(passages) || passages.length > 1)) {
    // Each part aligns, and bidi reorders it, as a line of its own inside its passage.
    const aligned = alignBidiPassageSpans(spans, passages, (part, passage, isLastPart) =>
      alignSpans(
        part,
        measurer,
        passage.start,
        Math.max(1, passage.end - passage.start),
        alignment,
        isLastLine && isLastPart,
        alignment === 'center' || alignment === 'right' ? partUsedWidth(part, passage) : undefined,
        paragraphRtl,
        pageBreaksIgnored,
        lastLineShrinks,
        // The part keeps only `spacesAreContent` of its whole line. Passages, distributed and
        // East Asian spacing, the pending line, and balanced spaces take their defaults.
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        spacesAreContent,
        noBreakSpacesStretch
      )
    );
    if (aligned) return aligned;
  }
  const align = (
    line: readonly StyleSpanRecord[],
    measure: number,
    usedWidth: number | undefined
  ): readonly StyleSpanRecord[] =>
    alignLogicalSpans(
      line,
      measurer,
      indentLeft,
      measure,
      effective,
      isLastLine,
      usedWidth,
      paragraphRtl,
      pageBreaksIgnored,
      lastLineShrinks,
      distributed,
      eastAsianSpacing,
      hangingPunctuationAdvance,
      pendingLine?.compressesSpaces,
      keepsBalancedSpaces,
      // Bidi alignment passes the content without the break that closes the line.
      endsInBreak(split, pageBreaksIgnored),
      spacesAreContent,
      noBreakSpacesStretch
    );
  const trailing = spacesAreContent
    ? undefined
    : bidiTrailingSpaces(split, paragraphRtl, isLastLine, pageBreaksIgnored);
  if (trailing) {
    return alignBidiTrailingSpaces(
      split,
      trailing,
      align,
      indentLeft,
      available,
      lineUsedWidth,
      paragraphRtl,
      pageBreaksIgnored
    );
  }
  return reorderBidiSpans(align(split, available, lineUsedWidth), paragraphRtl, pageBreaksIgnored);
}

function isRightToLeft(span: StyleSpanRecord): boolean {
  return span.style.shaping?.direction === 'rtl';
}

/**
 * {@link alignSpans} for a body line inside its {@link lineAlignmentMeasure}. The paragraph's
 * `props` decide whether the line sets like a last line and whether it is distributed.
 */
export function alignBodyLineSpans(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  measure: ReturnType<typeof lineAlignmentMeasure>,
  alignment: Alignment,
  props: readonly OoxmlProperty[],
  line: Parameters<typeof setsLikeLastLine>[1] & { readonly spaceShrink?: boolean },
  isLastLine: boolean,
  compatibility:
    | (NonNullable<Parameters<typeof setsLikeLastLine>[3]> & {
        readonly distributedSpacing?: DistributedSpacing;
        readonly noBreakSpacesStretch?: true;
        readonly typography?: {
          readonly eastAsianSpacing?: false;
          readonly balancedSpaceShrink?: true;
        };
      })
    | undefined,
  rtl: boolean
): readonly StyleSpanRecord[] {
  return alignSpans(
    spans,
    measurer,
    measure.indent,
    measure.available,
    alignment,
    setsLikeLastLine(props, line, isLastLine, compatibility),
    alignment === 'center' || alignment === 'right' ? measure.used : undefined,
    rtl,
    false,
    line.spaceShrink === true,
    measure.passages,
    paragraphDistributedSpacing(props, compatibility),
    compatibility?.typography?.eastAsianSpacing !== false,
    line as PendingLine,
    compatibility?.typography?.balancedSpaceShrink === true,
    undefined,
    compatibility?.noBreakSpacesStretch === true
  );
}

/**
 * How far alignment moved a line. A line with no spans still aligns: an empty centred
 * paragraph puts its (zero width) content, and so the caret, at the middle of the measure.
 */
export function lineAlignOffset(
  placedSpans: readonly StyleSpanRecord[],
  alignedSpans: readonly StyleSpanRecord[],
  alignment: Alignment,
  available: number,
  used: number
): number {
  if (placedSpans.length > 0 && alignedSpans.length > 0) {
    return alignedSpans[0]!.box.x - placedSpans[0]!.box.x;
  }
  if (alignment === 'left' || alignment === 'both') return 0;
  const slack = available - used;
  if (slack <= 0 || !Number.isFinite(slack)) return 0;
  return alignment === 'center' ? slack / 2 : slack;
}

/**
 * The horizontal box a line aligns inside: the passage a float left it, or the paragraph's
 * own measure when no float shortens the line.
 *
 * `used` is the line's content extent measured from that box's left edge, so the snap advance
 * a float forced before the first glyph is not mistaken for content and does not push a
 * centred line off toward the far margin. A line that steps over a float also returns its
 * `passages` in the spans' x space, for {@link alignSpans} to align each part inside its own.
 *
 * `penX` is the offset placement adds to the line's pen x: the column's left edge, less the
 * first-line indent of a right-to-left line. A right-to-left line breaks in mirrored x
 * (`PendingLine.wrapMirrored`). Its passages come back physical, in the order the line fills
 * them (rightmost first), each with the pen x it began at.
 */
export function lineAlignmentMeasure(
  line: {
    readonly width: number;
    readonly wrapSegment?: {
      readonly start: number;
      readonly end: number;
      readonly contentEnd?: number;
    };
    readonly wrapPassages?: readonly LinePassage[];
    readonly wrapMirrored?: true;
  },
  penX: number,
  lineIndent: number,
  lineAvailableWidth: number
): {
  readonly indent: number;
  readonly available: number;
  readonly used: number;
  readonly passages?: readonly LinePassage[];
} {
  const segment = line.wrapSegment;
  if (line.wrapMirrored) {
    // The line broke in x mirrored about its measure, which runs from `lineIndent` for
    // `lineAvailableWidth`. Each passage maps back to its physical place, in break order.
    const axis = 2 * lineIndent + lineAvailableWidth;
    const broken = line.wrapPassages ?? (segment ? [segment] : []);
    return {
      indent: lineIndent,
      available: lineAvailableWidth,
      used: line.width,
      passages: broken.map((passage): MirroredLinePassage => ({
        start: axis - (passage.end + penX),
        end: axis - (passage.start + penX),
        mirrored: true,
        breakStart: passage.start + penX,
      })),
    };
  }
  if (!segment) {
    const passages = line.wrapPassages?.map((passage) => ({
      start: penX + passage.start,
      end: penX + passage.end,
    }));
    return {
      indent: lineIndent,
      available: lineAvailableWidth,
      used: line.width,
      ...(passages ? { passages } : {}),
    };
  }
  return {
    indent: penX + segment.start,
    available: Math.max(1, segment.end - segment.start),
    used:
      segment.contentEnd !== undefined
        ? segment.contentEnd - segment.start
        : lineIndent - penX + line.width - segment.start,
  };
}

/**
 * Where a line's visible text ends, relative to `indentLeft`: the last span holding more than
 * U+0020 spaces, without its own trailing spaces. On a line where fixed-width spaces hang
 * (`fixed-width-spaces.ts`), no hanging span is visible text. Undefined when the line holds no
 * such span, or when something past the text spans (an inline picture) reaches further than
 * they do.
 */
function visibleTextEnd(
  spans: readonly StyleSpanRecord[],
  trailingEnd: number,
  indentLeft: number,
  lineUsedWidth: number | undefined,
  measurer: TextMeasurer
): number | undefined {
  let spansEnd = -Infinity;
  for (let index = 0; index < trailingEnd; index += 1) {
    const span = spans[index]!;
    spansEnd = Math.max(spansEnd, span.box.x + span.box.width);
  }
  if (lineUsedWidth !== undefined && lineUsedWidth > spansEnd - indentLeft + OVERFLOW_TOLERANCE_PT)
    return undefined;
  // Where fixed-width spaces hang, all the white space that hangs with them is not visible text.
  const hangsFixedWidth = spans.some(
    (span) => span.lineEndWhitespace && isFixedWidthSpaceRun(span.text)
  );
  for (let index = trailingEnd - 1; index >= 0; index -= 1) {
    const span = spans[index]!;
    if (hangsFixedWidth && span.lineEndWhitespace) continue;
    const visible = withoutTrailingSpaces(span.text);
    if (visible === '') continue;
    if (visible === span.text) return span.box.x - indentLeft + span.box.width;
    const style = styleForFontSlot(span.style, span.fontSlot);
    return span.box.x - indentLeft + measureDisplayText(visible, style, measurer);
  }
  return undefined;
}
