// Boundaries between words, read over paragraph text and mapped back to the pieces that hold
// it, shared by line breaking (`paragraph-word-breaks.ts`) and table AutoFit minimums.
//
// Per-piece `wordBoundaries` cannot see the text before a piece, so a dash that opens a run
// never broke after itself ("ALPHA" | "-PRIME"), though the same text in one run did. The
// space, zero-width-space, dash, and tab rules here read the paragraph text instead. A
// layout-owned piece (a field result, picture, equation, or positional tab) is a barrier in
// that text, as in the East Asian analysis, and keeps its own boundaries.
//
// Nor can it see that a space in one run touches a no-break space in the next. With
// `noBreakSpaceJoinsSpaces`, a space beside U+00A0 offers no cut (`no-break-space-joins.ts`).

import {
  BREAK_AFTER_DASH,
  STARTS_WITH_BREAKING_SPACE,
  spaceHoldsToMark,
  startsDecimal,
  wordBoundaries,
} from './cjk-line-break.ts';
import type { CjkParagraphTypography } from './cjk-typography.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { NO_BREAK_SPACE, pieceJoins } from './no-break-space-joins.ts';

/**
 * Whether a piece is text that maps one-to-one to model offsets. Every other piece is a
 * barrier in paragraph-wide break analysis.
 */
export const isParagraphText = (piece: FieldAwarePiece): boolean =>
  !piece.projected &&
  !piece.positionalTab &&
  !piece.inlineDrawing &&
  !piece.equation &&
  piece.end - piece.start === piece.text.length;

/**
 * Paragraph text for break analysis, and where each piece starts in it. Plain text joins as
 * itself, every other non-empty piece as one U+FFFC, and a skipped piece adds nothing.
 */
export function paragraphBreakText(
  pieces: readonly FieldAwarePiece[],
  skip: (piece: FieldAwarePiece) => boolean = () => false
): { readonly text: string; readonly starts: ReadonlyMap<FieldAwarePiece, number> } {
  const starts = new Map<FieldAwarePiece, number>();
  const strings: string[] = [];
  let total = 0;
  for (const piece of pieces) {
    starts.set(piece, total);
    const text = skip(piece)
      ? ''
      : isParagraphText(piece)
        ? piece.text
        : '￼'.repeat(Math.min(piece.text.length, 1));
    strings.push(text);
    total += text.length;
  }
  return { text: strings.join(''), starts };
}

/** Boundaries between words per piece, read over the paragraph text. */
export interface ParagraphWordCuts {
  /**
   * The piece's break boundaries, ending at `text.length`: the space, zero-width-space, dash,
   * and tab rules of `wordBoundaries` over the paragraph text for plain text, and over the
   * piece's own text for a layout-owned piece.
   */
  boundaries(piece: FieldAwarePiece): readonly number[];
  /**
   * Whether a no-break space closes the seam at `offset` in the piece, from 0 to its text
   * length: a space on one side of the seam belongs to a run of spaces that touches U+00A0
   * (`no-break-space-joins.ts`). The text on both sides is one word, across a run seam and
   * across the edge of a field result too.
   * The seam after a joined space stays a boundary, so the space still closes its span and
   * a justified line stretches or shrinks it; only the line-break opportunity goes.
   */
  joined(piece: FieldAwarePiece, offset: number): boolean;
  /** The period and its first digit may be in separate w:r runs (CT_R, ECMA-376 Part 1 §17.3.2.25). */
  decimalAt(piece: FieldAwarePiece, offset: number): boolean;
}

/**
 * Each piece's boundaries over the paragraph text, or null when per-piece `wordBoundaries`
 * already give every cut. A dash at a run start, a split decimal, or joined spaces
 * need the neighboring text. `skip` drops pieces that add no text, such as hidden runs, as they
 * add no width. Pass the same compatibility settings for line wrapping and AutoFit.
 */
export function paragraphWordCuts(
  pieces: readonly FieldAwarePiece[],
  skip: (piece: FieldAwarePiece) => boolean = () => false,
  settings?: Pick<
    NonNullable<CjkParagraphTypography['settings']>,
    'noBreakSpaceJoinsSpaces' | 'breakAfterInitialHyphen'
  >
): ParagraphWordCuts | null {
  const breakAfterInitialHyphen = settings?.breakAfterInitialHyphen === true;
  let previous: string | undefined;
  const needsNeighbors = pieces.some((piece, index) => {
    if (skip(piece) || !piece.text) return false;
    if (!isParagraphText(piece)) {
      previous = undefined;
      return false;
    }
    // Check the next letter even when a w:r boundary (CT_R, ECMA-376 Part 1
    // §17.3.2.25) separates it from the hyphen. A leading dash already
    // selects paragraph-wide analysis at a run boundary.
    if (breakAfterInitialHyphen && piece.text.includes(' -')) return true;
    const first = piece.text[0]!;
    if (index && (BREAK_AFTER_DASH.has(first) || startsDecimal(previous, first))) return true;
    previous = piece.text.at(-1);
    return false;
  });
  // A no-break space is rare, so most paragraphs skip the paragraph text here.
  const mayJoin =
    settings?.noBreakSpaceJoinsSpaces &&
    pieces.some((piece) => !skip(piece) && piece.text.includes(NO_BREAK_SPACE));
  if (!needsNeighbors && !mayJoin) return null;
  const { text, starts } = paragraphBreakText(pieces, skip);
  const joins = mayJoin ? pieceJoins(pieces, skip) : null;
  if (!needsNeighbors && !joins) return null;
  let paragraphCuts: readonly number[] | undefined;
  const boundaries = new Map<FieldAwarePiece, readonly number[]>();
  const boundariesOf = (piece: FieldAwarePiece): readonly number[] => {
    if (!isParagraphText(piece) || skip(piece)) return wordBoundaries(piece.text, false);
    // No ideographic pass: a paragraph with East Asian text takes the East Asian analysis.
    paragraphCuts ??= wordBoundaries(text, false, breakAfterInitialHyphen);
    const start = starts.get(piece)!;
    const end = start + piece.text.length;
    // The first paragraph cut inside the piece.
    let low = 0;
    let high = paragraphCuts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (paragraphCuts[mid]! <= start) low = mid + 1;
      else high = mid;
    }
    const base: number[] = [];
    for (let at = low; at < paragraphCuts.length && paragraphCuts[at]! < end; at++)
      base.push(paragraphCuts[at]! - start);
    base.push(piece.text.length);
    return base;
  };
  return {
    boundaries(piece) {
      let found = boundaries.get(piece);
      if (!found) boundaries.set(piece, (found = boundariesOf(piece)));
      return found;
    },
    joined: (piece, offset) => joins?.at(piece, offset) === true,
    decimalAt(piece, offset) {
      if (!isParagraphText(piece)) return false;
      const at = starts.get(piece)! + offset;
      return startsDecimal(text[at], text[at + 1]);
    },
  };
}

/**
 * A joined space or one held to a closing mark counts toward the minimum width
 * under w:tblLayout (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52). Look through a
 * run boundary before treating a period as a closing mark.
 */
export function holdsSpace(
  cuts: ParagraphWordCuts | null,
  pieces: readonly FieldAwarePiece[],
  index: number,
  candidate: string,
  at: number,
  typography: CjkParagraphTypography
): boolean {
  const piece = pieces[index]!;
  if (cuts?.joined(piece, at)) return true;
  if (typography.settings?.spaceBreaksBeforeClosingMark) return false;
  const held =
    at < piece.text.length
      ? spaceHoldsToMark(candidate, piece.text, at)
      : spaceHoldsToMark(candidate, pieces[index + 1]?.text ?? '', 0);
  return held && !cuts?.decimalAt(piece, at);
}

/**
 * `paragraphWordCuts` for a table AutoFit minimum: hidden runs add no text, and the
 * paragraph's compatibility rules decide whether spaces join no-break spaces.
 */
export const visibleWordCuts = (
  pieces: readonly FieldAwarePiece[],
  typography: CjkParagraphTypography
): ParagraphWordCuts | null =>
  paragraphWordCuts(pieces, (piece) => piece.style.hidden === true, typography.settings);

/**
 * Whether a run opens with a breaking space that a line may break before. A space that
 * joins a no-break space before it continues the word instead.
 */
export const opensWithBreakingSpace = (
  cuts: ParagraphWordCuts | null,
  piece: FieldAwarePiece
): boolean => STARTS_WITH_BREAKING_SPACE.test(piece.text) && cuts?.joined(piece, 0) !== true;
