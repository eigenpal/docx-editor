// Whether a line may end at the space before an ASCII closing mark in one run of Latin text.
//
// The word, the space, and the mark stay together while `w:kinsoku` (CT_OnOff, ECMA-376 Part 1
// §17.3.1.16) is on and the run's effective `w:lang/@w:eastAsia` (CT_Language, §17.3.2.20) is
// Chinese, Japanese, or Korean, or is absent. Any other language there, or `w:kinsoku` off,
// lets the mark open the next line. `w:lang/@w:val` and the font play no part. ECMA-376 states
// no such rule for Latin text in `w:t` (CT_Text, §17.3.3.31): this is measured layout.
//
// The rule reads one run. A space and a mark in separate runs, several spaces, and a space
// after a no-break space keep the general rules (`cjk-line-break.ts`).

import { CJK_LANGUAGE } from './east-asian-language-tag.ts';
import type { FieldAwarePiece } from './field-pieces.ts';

const CLOSING_MARK = /[,:;.!?)\]%]/;
const SPACE_OR_JOINER = /[\s\u200b\u2060]/;

/**
 * Whether the mark at `at` in the piece may open a line after the single U+0020 before it.
 * Ask only at a seam that the general rules hold: a leader or a decimal already opens there.
 */
export function markOpensAfterSpace(
  { text, style }: Pick<FieldAwarePiece, 'text' | 'style'>,
  at: number,
  kinsoku: boolean
): boolean {
  if (text[at - 1] !== ' ' || !CLOSING_MARK.test(text[at] ?? '')) return false;
  if (at > 1 && SPACE_OR_JOINER.test(text[at - 2]!)) return false;
  if (!kinsoku) return true;
  const language = style.languageEastAsia;
  return language !== undefined && !CJK_LANGUAGE.test(language);
}
