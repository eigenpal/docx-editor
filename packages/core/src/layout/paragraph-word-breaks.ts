// Break analysis for a paragraph without East Asian text whose word boundaries need the
// paragraph text (`paragraph-word-cuts.ts`). This includes a run that opens with a dash,
// a split decimal number, or a space that joins a no-break space.
//
// It is the ordinary per-piece analysis with those boundaries. Seams keep
// `lineOpenDecisionAt`, so fields, pictures, punctuation, no-break spaces, and combining
// marks keep the rules every other paragraph uses. A seam that a no-break space closes
// continues the word, inside a run and at a run's end or start: the space beside it still
// ends its candidate, but no line opens there.

import { cjkChopCutAllowedAt, lineOpenDecisionAt, wordBoundaries } from './cjk-line-break.ts';
import type { CjkParagraphBreaks } from './cjk-paragraph-breaks.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import type { ParagraphWordCuts } from './paragraph-word-cuts.ts';

export function paragraphWordBreaks(
  cuts: ParagraphWordCuts,
  spaceHoldsMarks = true
): CjkParagraphBreaks {
  return {
    boundaries: (piece) => cuts.boundaries(piece),
    decision(piece, offset, lastEmitted, candidate) {
      const splitDecimal = candidate === '.' && cuts.decimalAt(piece, offset);
      const decision = lineOpenDecisionAt(
        lastEmitted,
        candidate,
        offset > 0,
        spaceHoldsMarks && !splitDecimal
      );
      // Only an opportunity closes: a seam that no cut may take stays `forbidden`.
      return decision === 'opens' && cuts.joined(piece, offset) ? 'continues' : decision;
    },
    joinedAt: (piece, offset) => cuts.joined(piece, offset),
    cutAllowed(piece, candidateStart, index) {
      // The chop asks about one candidate: from its start to the next boundary.
      const end = cuts.boundaries(piece).find((boundary) => boundary > candidateStart);
      return cjkChopCutAllowedAt(piece.text.slice(candidateStart, end), index);
    },
  };
}

/**
 * The ordinary per-piece cuts of a paragraph whose spaces hold no closing mark: under the
 * compatibility rule `spaceBreaksBeforeClosingMark` a space before `:` or `,` may end a line.
 */
export function looseMarkWordCuts(): ParagraphWordCuts {
  return {
    boundaries: (piece) => wordBoundaries(piece.text, !isLayoutOwnedPiece(piece)),
    joined: () => false,
    decimalAt: () => false,
  };
}
