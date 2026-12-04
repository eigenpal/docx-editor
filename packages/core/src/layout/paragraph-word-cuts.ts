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
// `joinNoBreakSpaces`, a space beside U+00A0 offers no cut (`no-break-space-joins.ts`).

import { BREAK_AFTER_DASH, STARTS_WITH_BREAKING_SPACE, wordBoundaries } from './cjk-line-break.ts';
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
}

/**
 * Each piece's boundaries over the paragraph text, or null when per-piece `wordBoundaries`
 * already give every cut: no plain-text run after the first opens with a dash, and no space
 * joins a no-break space. `skip` drops pieces that add no text, such as hidden runs, as they
 * add no width. `joinNoBreakSpaces` is the compatibility rule `noBreakSpaceJoinsSpaces`.
 */
export function paragraphWordCuts(
  pieces: readonly FieldAwarePiece[],
  skip: (piece: FieldAwarePiece) => boolean = () => false,
  joinNoBreakSpaces = false
): ParagraphWordCuts | null {
  const runOpensWithDash = pieces.some(
    (piece, index) =>
      index > 0 && !skip(piece) && isParagraphText(piece) && BREAK_AFTER_DASH.has(piece.text[0]!)
  );
  // A no-break space is rare, so most paragraphs skip the paragraph text here.
  const mayJoin =
    joinNoBreakSpaces &&
    pieces.some((piece) => !skip(piece) && piece.text.includes(NO_BREAK_SPACE));
  if (!runOpensWithDash && !mayJoin) return null;
  const { text, starts } = paragraphBreakText(pieces, skip);
  const joins = mayJoin ? pieceJoins(pieces, skip) : null;
  if (!runOpensWithDash && !joins) return null;
  let paragraphCuts: readonly number[] | undefined;
  const boundaries = new Map<FieldAwarePiece, readonly number[]>();
  const boundariesOf = (piece: FieldAwarePiece): readonly number[] => {
    if (!isParagraphText(piece) || skip(piece)) return wordBoundaries(piece.text, false);
    // No ideographic pass: a paragraph with East Asian text takes the East Asian analysis.
    paragraphCuts ??= wordBoundaries(text, false);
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
  };
}

/**
 * `paragraphWordCuts` for a table AutoFit minimum: hidden runs add no text, and the
 * paragraph's compatibility rules decide whether spaces join no-break spaces.
 */
export const visibleWordCuts = (
  pieces: readonly FieldAwarePiece[],
  typography: CjkParagraphTypography
): ParagraphWordCuts | null =>
  paragraphWordCuts(
    pieces,
    (piece) => piece.style.hidden === true,
    typography.settings?.noBreakSpaceJoinsSpaces === true
  );

/**
 * Whether a run opens with a breaking space that a line may break before. A space that
 * joins a no-break space before it continues the word instead.
 */
export const opensWithBreakingSpace = (
  cuts: ParagraphWordCuts | null,
  piece: FieldAwarePiece
): boolean => STARTS_WITH_BREAKING_SPACE.test(piece.text) && cuts?.joined(piece, 0) !== true;
