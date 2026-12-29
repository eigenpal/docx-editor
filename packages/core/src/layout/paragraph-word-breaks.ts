// Break analysis for a paragraph without East Asian text whose word boundaries need the
// paragraph text (`paragraph-word-cuts.ts`). This includes a run that opens with a dash,
// a split leader or decimal number, a space that joins a no-break space, a symbol with the
// East Asian font hint beside its label, or a zero-width non-joiner between runs of Latin text.
//
// It is the ordinary per-piece analysis with those boundaries. Seams keep
// `lineOpenDecisionAt`, so fields, pictures, punctuation, no-break spaces, and combining
// marks keep the rules every other paragraph uses. A seam that a no-break space closes
// continues the word, inside a run and at a run's end or start: the space beside it still
// ends its candidate, but no line opens there.

import { cjkChopCutAllowedAt, lineOpenDecisionAt, wordBoundaries } from './cjk-line-break.ts';
import type { CjkParagraphBreaks } from './cjk-paragraph-breaks.ts';
import { markOpensAfterSpace } from './closing-mark-language.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import type { ParagraphWordCuts } from './paragraph-word-cuts.ts';

export function paragraphWordBreaks(
  cuts: ParagraphWordCuts,
  spaceHoldsMarks = true,
  kinsoku = true
): CjkParagraphBreaks {
  return {
    boundaries: (piece) => cuts.boundaries(piece),
    decision(piece, offset, lastEmitted, candidate) {
      // A mark alone in its candidate can have its leader or digits in the next run.
      const opensText = candidate.length === 1 && cuts.leaderOrDecimalAt(piece, offset);
      let decision = lineOpenDecisionAt(
        lastEmitted,
        candidate,
        offset > 0 || cuts.labelAt(piece, offset),
        spaceHoldsMarks && !opensText
      );
      // Inside a piece only a held mark continues here (`closing-mark-language.ts`).
      if (decision === 'continues' && offset > 0 && markOpensAfterSpace(piece, offset, kinsoku))
        decision = 'opens';
      // Only an opportunity closes: a seam that no cut may take stays `forbidden`.
      return decision === 'opens' && cuts.joined(piece, offset) ? 'continues' : decision;
    },
    joinedAt: (piece, offset) => cuts.joined(piece, offset),
    spacesBeforeMark: () => undefined,
    cutAllowed(piece, candidateStart, index) {
      // The chop asks about one candidate: from its start to the next boundary.
      const end = cuts.boundaries(piece).find((boundary) => boundary > candidateStart);
      return cjkChopCutAllowedAt(piece.text.slice(candidateStart, end), index);
    },
  };
}

/**
 * The ordinary per-piece cuts of a paragraph where a space before `:` or `,` may end a line:
 * under the compatibility rule `spaceBreaksBeforeClosingMark`, or with `w:kinsoku` off.
 */
export function looseMarkWordCuts(): ParagraphWordCuts {
  return {
    boundaries: (piece) => wordBoundaries(piece.text, !isLayoutOwnedPiece(piece)),
    joined: () => false,
    leaderOrDecimalAt: () => false,
    labelAt: () => false,
  };
}
