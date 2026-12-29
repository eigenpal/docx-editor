// The room a hinted bullet reserves while lines break.
//
// A bullet U+2022 in a run with `w:rFonts` `w:hint="eastAsia"` (CT_Fonts, ECMA-376 Part 1
// §17.3.2.26; ST_Hint, §17.18.41) counts as one em when a line is filled, also at the line end.
// Its glyph keeps the measured advance, so the text after it on the line, the selection and paint
// do not move. A full-width bullet already takes the em. Without the hint, and for every other
// mark, only the measured advance counts. The standard defines the hint for font slots only, so
// this is an observed layout rule.
//
// The reservation lowers the capacity of the line, never a width: no published box can hold it.
//
// Text that a tab aligns at its stop reserves nothing. A center, right, or decimal `w:tab`
// (CT_TabStop, §17.3.1.37; ST_TabJc, §17.18.84) or `w:ptab` (CT_PTab, §17.3.3.23) places that
// text by its measured advances, so the same advances decide whether it fits. This is an observed
// layout rule too.

import { honorsEastAsiaHint } from './east-asia-symbol-hint.ts';
import { isCollapsibleLineEndWhitespace } from './line-end-whitespace.ts';
import type { PendingLine } from './pending-line.ts';
import { glyphSizeFactorOf, measureDisplayText, type ResolvedRunStyle } from './run-style.ts';
import { styleForFontSlot, type FontSlot } from './script-itemization.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';

const BULLET = '\u2022';

type BulletRun = Parameters<typeof honorsEastAsiaHint>[0];
type BulletPiece = BulletRun & {
  readonly text: string;
  readonly style: ResolvedRunStyle;
  readonly fontSlot?: FontSlot;
};

/**
 * What the bullets of `text`, a part of `run`, reserve past their measured advance, in points.
 * The text test rejects ordinary text. `face` is the style the text measures in.
 */
export function hintedBulletSurplus(
  run: BulletRun,
  text: string,
  face: ResolvedRunStyle,
  measurer: TextMeasurer
): number {
  let at = text.indexOf(BULLET);
  if (at < 0 || !honorsEastAsiaHint(run)) return 0;
  const em =
    (face.fontSizePt * glyphSizeFactorOf(face) * face.horizontalScalePercent) / 100 +
    face.characterSpacingPt;
  const each = em - measureDisplayText(BULLET, face, measurer);
  if (each <= 0.001) return 0;
  let count = 0;
  for (; at >= 0; at = text.indexOf(BULLET, at + 1)) count += 1;
  return count * each;
}

/** The bullet room of one paragraph while its lines break. */
export interface HintedBulletReserve {
  /** What the candidate being placed reserves. */
  readonly pending: number;
  /**
   * Start a candidate. Spaces and tabs fit the room that is there: spaces hang at the line end
   * and a tab goes to its stop, so neither moves for a reservation.
   */
  readonly hold: (piece: BulletPiece, candidate: string, face: ResolvedRunStyle) => void;
  /**
   * The capacity that is left of `capacity`: all of it for text that a tab aligns at its stop.
   * Zero stays zero: the line has no passage.
   */
  readonly fit: (capacity: number) => number;
  /**
   * Hand the candidate to the oversized-word cut, which prices each part of it by this. The first
   * call prices the whole word, for every line it takes. A part in an aligned field costs nothing.
   */
  readonly cut: (piece: BulletPiece, face: ResolvedRunStyle) => (text: string) => number;
  /**
   * The line is chosen: until `placed`, `fit` gives the whole capacity, so spaces after a word
   * hang in the room that is there. False when the candidate was fitted against it already.
   */
  readonly paint: () => boolean;
  readonly placed: () => void;
}

/**
 * The bullet room of a paragraph with these pieces, or undefined when no bullet reserves any.
 * `passageStart` is the start of the passage at a pen position beside a float, undefined on a
 * line without one: a bullet reserves room only in its own passage.
 */
export function hintedBulletReserve(
  pieces: readonly BulletPiece[],
  line: () => Pick<PendingLine, 'spans' | 'width'>,
  measurer: TextMeasurer,
  lineOrigin: () => number,
  passageStart: (penX: number) => number | undefined
): HintedBulletReserve | undefined {
  // Text without a bullet is read once and resolves no face.
  const surplusOf = (run: BulletPiece): number =>
    run.text.includes(BULLET)
      ? hintedBulletSurplus(run, run.text, styleForFontSlot(run.style, run.fontSlot), measurer)
      : 0;
  if (!pieces.some((piece) => surplusOf(piece) > 0)) return undefined;

  let pending = 0;
  let fitting = true;
  // The bullets on the line, read once per span. A word that moves replaces its spans, so the
  // last span read tells whether the count still describes the line.
  let spansRead: readonly StyleSpanRecord[] | undefined;
  let count = 0;
  let last: StyleSpanRecord | undefined;
  let marks: { readonly x: number; readonly surplus: number }[] = [];
  let total = 0;
  // The part of `total` in the passage read last. Another passage start sums the marks again.
  let passage: number | undefined;
  let inPassage = 0;
  // Where the text starts that the line's last tab aligns at its stop, or undefined.
  let field: number | undefined;
  const startsIn = (x: number, from: number): boolean => x >= from - 0.001;
  const clear = (): void => {
    marks = [];
    total = 0;
    inPassage = 0;
  };
  const readLine = (): void => {
    const { spans } = line();
    if (spans !== spansRead || spans[count - 1] !== last) {
      spansRead = spans;
      count = 0;
      field = undefined;
      clear();
    }
    for (; count < spans.length; count += 1) {
      const span = spans[count]!;
      if (span.text === '\t') {
        // The text after a tab starts at its stop, wherever the text before it ends. A tab
        // without width aligns nothing: its text starts at the pen.
        clear();
        const { x, width } = span.box;
        field = span.tabAlignment !== undefined && width > 0.001 ? x + width : undefined;
      }
      const surplus = surplusOf(span);
      if (surplus === 0) continue;
      marks.push({ x: span.box.x, surplus });
      total += surplus;
      if (passage !== undefined && startsIn(span.box.x, passage)) inPassage += surplus;
    }
    last = spans[count - 1];
  };
  const passageAtPen = (): number | undefined => passageStart(lineOrigin() + line().width);
  // Whether the text at the pen is still in the aligned field. Text that goes on in a later
  // passage beside a float is not. A right-to-left line beside a float has no finite start.
  const aligned = (from: number | undefined): boolean =>
    field !== undefined && (from === undefined || !Number.isFinite(from) || startsIn(field, from));
  const onLine = (from: number | undefined): number => {
    if (total === 0) return 0;
    if (from === undefined) return total;
    if (from !== passage) {
      passage = from;
      inPassage = 0;
      for (const mark of marks) if (startsIn(mark.x, from)) inPassage += mark.surplus;
    }
    return inPassage;
  };

  return {
    get pending() {
      return pending;
    },
    hold: (piece, candidate, face) => {
      fitting = candidate !== '\t' && !isCollapsibleLineEndWhitespace(candidate);
      pending = hintedBulletSurplus(piece, candidate, face, measurer);
    },
    fit: (capacity) => {
      if (!fitting || capacity <= 0) return capacity;
      readLine();
      if (pending + total <= 0) return capacity;
      const from = total > 0 || field !== undefined ? passageAtPen() : undefined;
      if (aligned(from)) return capacity;
      const reserved = pending + onLine(from);
      return reserved > 0 ? Math.min(capacity, Math.max(1, capacity - reserved)) : capacity;
    },
    cut: (piece, face) => {
      pending = 0;
      let wholeWord = true;
      return (text) => {
        const surplus = hintedBulletSurplus(piece, text, face, measurer);
        if (wholeWord || surplus === 0) {
          wholeWord = false;
          return surplus;
        }
        readLine();
        return field !== undefined && aligned(passageAtPen()) ? 0 : surplus;
      };
    },
    paint: () => {
      const reserved = fitting;
      fitting = false;
      return reserved;
    },
    placed: () => {
      pending = 0;
      fitting = true;
    },
  };
}
