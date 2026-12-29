// Minimum cuts can differ from the contextual segments used for unwrapped text.
import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import { wordBoundaries } from './cjk-line-break.ts';
import { cjkParagraphBreaks, hasCjkText, hasLegacyHyphenText } from './cjk-paragraph-breaks.ts';
import {
  eastAsianLanguage,
  resolveCjkTypography,
  type CjkTypographySettings,
  type CjkParagraphTypography,
} from './cjk-typography.ts';
import { compressCjkPieces } from './cjk-spacing.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { continuesPlaceholderUnit, isFormFieldPlaceholder } from './fixed-width-spaces.ts';
import {
  tabAdvanceWidth,
  withDefaultTabInterval,
  type ResolvedTabStops,
  type TabStop,
} from './paragraph-tabs.ts';
import { measureDisplayText, type ResolvedRunStyle } from './run-style.ts';
import {
  automaticTextGap,
  automaticTextSpacingAdvance,
  piecesMayTakeAutomaticSpacing,
} from './cjk-automatic-spacing.ts';
import { fieldResultMayCut, followsInSource } from './field-result-text.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { TextMeasurer } from './semantic-records.ts';
import { withoutLineEndWhitespace } from './trailing-spaces.ts';

/** CJK minimums use paragraph analysis; other scripts retain ordinary word cuts. */
export function cjkAutofitBreaks(
  pieces: readonly FieldAwarePiece[],
  {
    props,
    markRunProperties,
  }: {
    readonly props: readonly OoxmlProperty[];
    readonly markRunProperties?: readonly OoxmlProperty[];
  },
  measurer: TextMeasurer,
  styleCascade?: { readonly typography?: CjkTypographySettings }
) {
  const policy = resolveCjkTypography(props, styleCascade?.typography, markRunProperties);
  const visible = pieces.filter((piece) => !piece.style.hidden);
  if (
    !policy.characterWrap &&
    !hasLegacyHyphenText(visible, policy) &&
    !visible.some((piece) => hasCjkText(piece.text) || eastAsianLanguage(piece.props))
  )
    return null;
  // This qualification selects the East Asian analysis, whose decisions ignore text context.
  // Ordinary cross-run dash cuts remain the caller's paragraphWordCuts, for both min and max.
  const breaks = cjkParagraphBreaks(visible, policy)!;
  const seams = punctuationSeams(visible, compressCjkPieces(visible, policy, measurer), measurer);
  // A seam whose mark ends the candidate waits for the next candidate in the same segment.
  let pending = 0;
  return {
    /**
     * The width a candidate gives back to compressed punctuation seams whose two marks both
     * fall in the open segment, as they share a line there. `continues` says that the
     * candidate extends a segment that already holds text.
     */
    shared(piece: FieldAwarePiece, from: number, to: number, continues: boolean): number {
      let saved = continues ? pending : 0;
      pending = 0;
      if (seams.size === 0) return saved;
      for (let at = from; at < to; at++) {
        const seam = seams.get(piece.start + at);
        if (!seam) continue;
        if (!seam.right) {
          if (at > from || continues) saved += seam.amount;
        } else if (at + seam.length < to) saved += seam.amount;
        else pending = seam.amount;
      }
      return saved;
    },
    /**
     * Adds the unwrapped line's punctuation seams to `extra`. Every seam shares the unwrapped
     * line with its neighbour, so each gives back its whole amount, as line layout draws it.
     */
    unwrappedAdvance(
      piece: FieldAwarePiece,
      extra: (from: number, to: number) => number
    ): (from: number, to: number) => number {
      if (seams.size === 0) return extra;
      return (from, to) => {
        let advance = extra(from, to);
        for (let at = from; at < to; at++) advance -= seams.get(piece.start + at)?.amount ?? 0;
        return advance;
      };
    },
    // No line ends beside the placeholder of an empty text form field (`fixed-width-spaces.ts`).
    opens: (piece: FieldAwarePiece) =>
      !continuesPlaceholderUnit(piece) && breaks.decision(piece, 0, '', piece.text) === 'opens',
    boundaries: (piece: FieldAwarePiece) =>
      breaks
        .boundaries(piece)
        .filter(
          (to) =>
            to === piece.text.length ||
            (!isFormFieldPlaceholder(piece) &&
              breaks.decision(piece, to, piece.text.slice(0, to), piece.text.slice(to)) === 'opens')
        ),
  };
}

interface PunctuationSeam {
  /** The width the mark gives up when its neighbour shares its line. */
  readonly amount: number;
  /** The mark gives up its right side to the next mark, not its left side to the previous one. */
  readonly right: boolean;
  readonly length: number;
}

/**
 * Adjacent full-width punctuation shares one half-em in line layout. Each compressed slice of
 * `compressed` maps, by source offset, to the width its mark gives up there.
 */
function punctuationSeams(
  visible: readonly FieldAwarePiece[],
  compressed: readonly FieldAwarePiece[],
  measurer: TextMeasurer
): ReadonlyMap<number, PunctuationSeam> {
  const seams = new Map<number, PunctuationSeam>();
  if (compressed === visible) return seams;
  // Compression keeps piece order: an unchanged piece passes through, a changed one is sliced.
  let index = 0;
  for (const slice of compressed) {
    const original = visible[index]!;
    if (slice === original || slice.end >= original.end) index++;
    if (slice.style === original.style) continue;
    const amount =
      measureDisplayText(
        slice.text,
        styleForFontSlot(original.style, original.fontSlot),
        measurer
      ) - measureDisplayText(slice.text, styleForFontSlot(slice.style, slice.fontSlot), measurer);
    if (amount > 0)
      seams.set(slice.start, {
        amount,
        right: slice.glyphOffsetPt === 0,
        length: slice.text.length,
      });
  }
  return seams;
}

type AutofitTabStop = Pick<TabStop, 'positionPt' | 'alignment'>;

/** The next unwrapped stop, excluding stops reserved for the numbering marker. */
function autofitTabStop(tabs: ResolvedTabStops, at: number): AutofitTabStop {
  for (const stop of tabs.stops)
    if (!stop.numberingOnly && stop.positionPt > at + 1e-6) return stop;
  const interval = tabs.defaultIntervalPt;
  // A zero w:defaultTabStop (CT_TwipsMeasure, ECMA-376 Part 1 §17.15.1.25)
  // leaves no automatic advance after the last custom stop.
  const positionPt = interval === 0 ? at : (Math.floor(at / interval + 1e-6) + 1) * interval;
  return { positionPt, alignment: 'left' };
}

/** The position of the next unwrapped stop. */
export function nextAutofitTabStop(tabs: ResolvedTabStops, at: number): number {
  return autofitTabStop(tabs, at).positionPt;
}

/**
 * The tabs of a paragraph's unwrapped lines, in pen positions from the content origin.
 *
 * A right or center stop (w:tab, CT_TabStop, ECMA-376 Part 1 §17.3.1.37; ST_TabJc, §17.18.84)
 * places the text after the tab (w:tab, CT_Empty, §17.3.3.32) by the width of that text. Such a
 * tab adds nothing until its text ends, at the next tab or at the line end. The text then ends at
 * a right stop, or half its width past a center stop, unless it is too wide for the room before
 * the stop. Then it starts where the tab stands.
 *
 * In measured layouts the text at the line end includes the room of its hinted bullets
 * (`autofitBulletRoom`), so a right stop absorbs that room and a center stop absorbs half of it.
 * The standard does not state how a stop sizes an AutoFit column.
 *
 * Decimal stops, and all stops of a right-to-left paragraph, place text as a left stop does.
 *
 * A positional tab (w:ptab, CT_PTab, §17.3.3.23) states its own position. Custom stops and the
 * default interval (w:defaultTabStop, §17.15.1.25) do not affect it. Its position depends on the
 * width of the column, so it adds nothing to the content that sizes the column. The standard does
 * not state that last rule. Measured layouts show it for each alignment (ST_PTabAlignment,
 * §17.18.71).
 */
export function unwrappedAutofitTabs(
  stops: ResolvedTabStops,
  defaultIntervalPt: number | undefined,
  rtl: boolean
) {
  const tabs = withDefaultTabInterval(stops, defaultIntervalPt);
  // The open right or center stop, and the pen position of its tab.
  let open: { readonly from: number; readonly stop: AutofitTabStop } | undefined;
  /** What the open tab adds before `width` points of text. */
  const lead = (width: number): number =>
    open ? tabAdvanceWidth(open.stop.alignment, open.from, open.stop.positionPt, width, 0) : 0;
  return {
    /** Where a tab at `pen` moves the pen. This includes what the open tab adds. */
    next(pen: number): number {
      const from = open ? pen + lead(pen - open.from) : pen;
      const stop = autofitTabStop(tabs, from);
      const aligned = !rtl && (stop.alignment === 'right' || stop.alignment === 'center');
      open = aligned ? { from, stop } : undefined;
      return aligned ? from : stop.positionPt;
    },
    /**
     * Where a positional tab at `pen` moves the pen: only by what the open tab adds. The text of
     * the open tab ends here, as it does at a line end, so the stop absorbs the room of its
     * bullets. The rest of that room stays in `bullets`, apart from the pen.
     */
    position(pen: number, bullets: { end(): number; keep(room: number): void }): number {
      if (!open) return pen;
      const width = pen - open.from;
      const added = lead(width);
      const room = bullets.end();
      bullets.keep(Math.max(0, room + lead(width + room) - added));
      open = undefined;
      return pen + added;
    },
    /**
     * End the line at `pen`, and return what it adds to the line without its `hung` spaces: the
     * `room` of its bullets, and what the open tab adds. Spaces before that tab do not hang.
     */
    end(pen: number, hung: number, room: number): number {
      if (!open) return room;
      const held = Math.min(hung, pen - open.from);
      const added = hung - held + room + lead(pen - held - open.from + room);
      open = undefined;
      return added;
    },
  };
}

/** Preserve upstream contextual word cuts, including paragraph-wide dash boundaries. */
export function measureUnwrappedAutofitText(
  text: string,
  boundaries: readonly number[] | undefined,
  measure: (text: string) => number,
  start: number,
  nextTabStop: (at: number) => number,
  extraAdvance?: (from: number, to: number) => number
): { width: number; trailing: number } {
  let width = 0;
  let trailing = 0;
  let from = 0;
  for (const to of boundaries ?? wordBoundaries(text, false)) {
    const startOffset = from;
    const candidate = text.slice(from, to);
    from = to;
    if (candidate.length === 0) continue;
    let advance: number;
    let spaces = 0;
    if (candidate === '\t') {
      advance = Math.max(0, nextTabStop(start + width) - (start + width));
    } else {
      const ink = withoutLineEndWhitespace(candidate);
      const natural = measure(candidate);
      advance = natural + (extraAdvance?.(startOffset, to) ?? 0);
      if (ink.length < candidate.length) spaces = natural - (ink ? measure(ink) : 0);
    }
    width += advance;
    trailing = spaces < advance ? spaces : trailing + spaces;
  }
  return { width, trailing };
}

interface AutomaticAutofitTextSpacing {
  readonly previousText: Parameters<typeof automaticTextSpacingAdvance>[0];
  minimum(at: number, continues: boolean): number;
  extraAdvance(from: number, to: number): number;
}

type AutomaticAutofitSpacingPricer = (
  piece: FieldAwarePiece,
  boundaries: readonly number[],
  style: ResolvedRunStyle,
  previous: Parameters<typeof automaticTextSpacingAdvance>[0]
) => AutomaticAutofitTextSpacing;

/** Price automatic gaps once, without losing a kept token's internal advances at a minimum cut. */
export function automaticAutofitSpacing(
  typography: CjkParagraphTypography,
  measurer: TextMeasurer
): AutomaticAutofitSpacingPricer {
  return (piece, boundaries, style, previous) => {
    // A slice of an atomic field result keeps the whole atom range.
    const sliceOf = (from: number, to: number, text: string) =>
      piece.projected
        ? { ...piece, text, style }
        : { ...piece, start: piece.start + from, end: piece.start + to, text, style };
    // w:autoSpaceDE and w:autoSpaceDN (CT_OnOff, ECMA-376 Part 1 §§17.3.1.2 and 17.3.1.3).
    // Include the previous word. A gap can cross a run or follow a combining mark.
    if (!piecesMayTakeAutomaticSpacing(previous ? [previous, piece] : [piece], typography))
      return withoutAutomaticGaps(piece.text, boundaries, previous, sliceOf);
    const gaps = new Map<number, { before: number; internal: number }>();
    let previousText = previous;
    let from = 0;
    for (const to of boundaries) {
      const text = piece.text.slice(from, to);
      if (text === '\t') previousText = undefined;
      else if (text.length > 0) {
        const current = sliceOf(from, to, text);
        // Line layout keeps a page number whole, so it prices no gap inside one piece of it.
        const whole = !fieldResultMayCut(piece);
        const internal = whole
          ? 0
          : automaticTextSpacingAdvance(undefined, current, typography, measurer);
        const before =
          previousText && !(whole && from > 0) && followsInSource(previousText, current)
            ? automaticTextGap(previousText, current, typography, measurer)
            : 0;
        if (before > 0 || internal > 0) gaps.set(from, { before, internal });
        previousText = current;
      }
      from = to;
    }
    const entries = [...gaps];
    let index = 0;
    return {
      previousText,
      minimum(at: number, continues: boolean): number {
        const gap = gaps.get(at);
        return gap ? gap.internal + (continues ? gap.before : 0) : 0;
      },
      extraAdvance(from: number, to: number): number {
        let advance = 0;
        while (index < entries.length && entries[index]![0] < to) {
          const [at, gap] = entries[index++]!;
          if (at >= from) advance += gap.before + gap.internal;
        }
        return advance;
      },
    };
  };
}

const NO_AUTOMATIC_GAP = (): number => 0;

/** The pricing result of a piece with no automatic gap: only its last word continues. */
function withoutAutomaticGaps(
  text: string,
  boundaries: readonly number[],
  previous: Parameters<typeof automaticTextSpacingAdvance>[0],
  sliceOf: (from: number, to: number, text: string) => NonNullable<typeof previous>
): AutomaticAutofitTextSpacing {
  let start = 0;
  let end = 0;
  for (const to of boundaries) {
    if (to <= end) continue;
    start = end;
    end = to;
  }
  let previousText = previous;
  if (end > 0) {
    const word = text.slice(start, end);
    previousText = word === '\t' ? undefined : sliceOf(start, end, word);
  }
  return { previousText, minimum: NO_AUTOMATIC_GAP, extraAdvance: NO_AUTOMATIC_GAP };
}
