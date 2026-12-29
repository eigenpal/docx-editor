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
//
// Nor can it see the run's font hint: a symbol under `w:hint="eastAsia"` offers a cut before
// its label, and one between two labels a cut before itself, in one run or across runs
// (`east-asia-symbol-hint.ts`).
//
// Nor can it see the second character of a leader or a decimal in the next run: `.` before `…`
// or a digit opens a line after a space, though a single `.` stays with the word before it.
//
// Nor can it see the text around a zero-width non-joiner (U+200C) at a run edge or in a run of
// its own. The letters on both sides decide whether a line may end after it
// (`non-joiner-break.ts`).

import {
  BREAK_AFTER_DASH,
  STARTS_WITH_BREAKING_SPACE,
  isBreakingSpaceUnit,
  opensLeaderOrDecimal,
  spaceHoldsToMark,
  wordBoundaries,
} from './cjk-line-break.ts';
import type { CjkParagraphTypography } from './cjk-typography.ts';
import { markOpensAfterSpace } from './closing-mark-language.ts';
import {
  holdsHintedLabelMark,
  labelMarkMeetsLabel,
  labelMarkParts,
} from './east-asia-symbol-hint.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { NO_BREAK_SPACE, pieceJoins } from './no-break-space-joins.ts';
import { hasNonJoinerBreak, holdsNonJoiner, opensAfterNonJoiner } from './non-joiner-break.ts';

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
  /**
   * Whether the mark at `offset` and the next character open a leader or a decimal, also when
   * they are in separate w:r runs (CT_R, ECMA-376 Part 1 §17.3.2.25).
   */
  leaderOrDecimalAt(piece: FieldAwarePiece, offset: number): boolean;
  /**
   * Whether a line may start at `offset` even at a run start: directly after a hinted symbol or
   * a zero-width non-joiner in Latin text, or directly before a hinted symbol between labels.
   */
  labelAt(piece: FieldAwarePiece, offset: number): boolean;
}

/** Paragraph offsets beside a hinted symbol where a line may start, in ascending order. */
function hintedLabelCuts(
  pieces: readonly FieldAwarePiece[],
  skip: (piece: FieldAwarePiece) => boolean,
  { text, starts }: ReturnType<typeof paragraphBreakText>
): ReadonlySet<number> {
  const cuts = new Set<number>();
  for (const piece of pieces) {
    if (skip(piece) || !isParagraphText(piece) || !holdsHintedLabelMark(piece)) continue;
    const start = starts.get(piece)!;
    // `at` is directly after the mark. The label can be in the next run.
    for (let at = start + 1; at <= start + piece.text.length; at++) {
      if (labelMarkParts(text, at - 1)) cuts.add(at - 1);
      if (labelMarkMeetsLabel(text, at)) cuts.add(at);
    }
  }
  return cuts;
}

/**
 * Each piece's boundaries over the paragraph text, or null when per-piece `wordBoundaries`
 * already give every cut. A dash at a run start, a split leader or decimal, joined spaces, a hinted
 * symbol, or a zero-width non-joiner between runs need the neighboring text. `skip` drops
 * pieces that add no text, such as hidden runs, as they add no width. Pass the same
 * compatibility settings for line wrapping and AutoFit.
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
  // The last two characters before the piece. A layout-owned piece leaves only its final space.
  let previous: string | undefined;
  let beforePrevious: string | undefined;
  const needsNeighbors = pieces.some((piece, index) => {
    if (skip(piece) || !piece.text) return false;
    if (!isParagraphText(piece)) {
      const last = piece.text.at(-1)!;
      previous = isBreakingSpaceUnit(last.charCodeAt(0)) ? last : undefined;
      beforePrevious = undefined;
      return false;
    }
    // Check the next letter even when a w:r boundary (CT_R, ECMA-376 Part 1
    // §17.3.2.25) separates it from the hyphen. A leading dash already
    // selects paragraph-wide analysis at a run boundary.
    if (breakAfterInitialHyphen && piece.text.includes(' -')) return true;
    if (holdsHintedLabelMark(piece)) return true;
    const first = piece.text[0]!;
    if (index && BREAK_AFTER_DASH.has(first)) return true;
    // Only a mark after a space needs its next character: every other mark continues its word.
    if (
      beforePrevious !== undefined &&
      isBreakingSpaceUnit(beforePrevious.charCodeAt(0)) &&
      opensLeaderOrDecimal(previous, first)
    )
      return true;
    beforePrevious = piece.text.length > 1 ? piece.text.at(-2) : previous;
    previous = piece.text.at(-1);
    return false;
  });
  // A no-break space is rare, so most paragraphs skip the paragraph text here.
  const mayJoin =
    settings?.noBreakSpaceJoinsSpaces &&
    pieces.some((piece) => !skip(piece) && piece.text.includes(NO_BREAK_SPACE));
  const mayOpen =
    pieces.length > 1 && pieces.some((piece) => !skip(piece) && holdsNonJoiner(piece.text));
  if (!needsNeighbors && !mayJoin && !mayOpen) return null;
  const paragraph = paragraphBreakText(pieces, skip);
  const { text, starts } = paragraph;
  const joins = mayJoin ? pieceJoins(pieces, skip) : null;
  if (!needsNeighbors && !joins && !(mayOpen && hasNonJoinerBreak(text))) return null;
  const labels = hintedLabelCuts(pieces, skip, paragraph);
  let paragraphCuts: readonly number[] | undefined;
  const boundaries = new Map<FieldAwarePiece, readonly number[]>();
  const boundariesOf = (piece: FieldAwarePiece): readonly number[] => {
    if (!isParagraphText(piece) || skip(piece)) return wordBoundaries(piece.text, false);
    // No ideographic pass: a paragraph with East Asian text takes the East Asian analysis.
    if (!paragraphCuts) {
      paragraphCuts = wordBoundaries(text, false, breakAfterInitialHyphen);
      // No word boundary stands between a symbol and label text, so the lists share no cut.
      if (labels.size > 0) paragraphCuts = [...paragraphCuts, ...labels].sort((a, b) => a - b);
    }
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
    leaderOrDecimalAt(piece, offset) {
      if (!isParagraphText(piece)) return false;
      const at = starts.get(piece)! + offset;
      return opensLeaderOrDecimal(text[at], text[at + 1]);
    },
    labelAt: (piece, offset) =>
      (labels.size > 0 || mayOpen) &&
      isParagraphText(piece) &&
      (labels.has(starts.get(piece)! + offset) ||
        opensAfterNonJoiner(text, starts.get(piece)! + offset)),
  };
}

/**
 * A joined space or one held to a closing mark counts toward the minimum width
 * under w:tblLayout (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52). Look through a
 * run boundary before treating a mark as a closing mark.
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
  // The mark is in this piece, or it opens the next one.
  const inside = at < piece.text.length;
  const marked = inside ? piece : pieces[index + 1];
  const offset = inside ? at : 0;
  return (
    marked !== undefined &&
    spaceHoldsToMark(candidate, marked.text, offset) &&
    !cuts?.leaderOrDecimalAt(marked, offset) &&
    !(inside && markOpensAfterSpace(marked, offset, typography.kinsoku))
  );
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
 * Whether a line may break before a run: it opens with a breaking space, with the label of a
 * hinted symbol in the run before it, with a hinted symbol between two labels, or after a
 * zero-width non-joiner in Latin text. A space that joins a no-break space before it continues
 * the word instead.
 */
export const opensAtRunStart = (cuts: ParagraphWordCuts | null, piece: FieldAwarePiece): boolean =>
  (STARTS_WITH_BREAKING_SPACE.test(piece.text) && cuts?.joined(piece, 0) !== true) ||
  cuts?.labelAt(piece, 0) === true;
