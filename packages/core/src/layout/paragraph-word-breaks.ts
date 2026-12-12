// Break analysis for a paragraph without East Asian text whose word boundaries need the
// paragraph text (`paragraph-word-cuts.ts`): a run that opens with a dash, or a space that
// joins a no-break space.
//
// It is the ordinary per-piece analysis with those boundaries. Seams keep
// `lineOpenDecisionAt`, so fields, pictures, punctuation, no-break spaces, and combining
// marks keep the rules every other paragraph uses. A seam that a no-break space closes
// continues the word, inside a run and at a run's end or start: the space beside it still
// ends its candidate, but no line opens there.

import { cjkChopCutAllowedAt, lineOpenDecisionAt } from './cjk-line-break.ts';
import type { CjkParagraphBreaks } from './cjk-paragraph-breaks.ts';
import type { ParagraphWordCuts } from './paragraph-word-cuts.ts';

export function paragraphWordBreaks(cuts: ParagraphWordCuts): CjkParagraphBreaks {
  return {
    boundaries: (piece) => cuts.boundaries(piece),
    decision(piece, offset, lastEmitted, candidate) {
      const decision = lineOpenDecisionAt(lastEmitted, candidate, offset > 0);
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
