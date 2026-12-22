// What paragraph-wide break analysis (`cjk-paragraph-breaks.ts`) reads of one grapheme
// cluster: a set of flags in place of a pattern match for each question.
//
// The analysis asks each cluster of a paragraph the same questions, and a text repeats its
// characters. So the flags of a cluster of one UTF-16 code unit come from a table that fills on
// first use. The table has one entry per code unit, so file-derived text cannot make it grow. A
// longer cluster, such as a decomposed accent or an emoji, gets its flags again at each use. The
// flags depend on the cluster alone, never on a language, a setting, or the grapheme boundary.
//
// The readers apply these settings to `w:t` text (CT_Text, ECMA-376 Part 1, 17.3.3.31):
//
// - `w:kinsoku` and `w:wordWrap` (both CT_OnOff, ECMA-376 Part 1, 17.3.1.16 and 17.3.1.45).
// - `w:lang` (CT_Language, ECMA-376 Part 1, 17.3.2.20), which selects the character sets.
// - `w:noLineBreaksAfter` and `w:noLineBreaksBefore`, the custom character sets (both
//   CT_Kinsoku, ECMA-376 Part 1, 17.15.1.58 and 17.15.1.59).

import {
  isCombiningMark,
  isIdeographicForLineBreak,
  NO_BREAK_CHARACTER,
} from './cjk-line-break.ts';

/** The first code point is Hangul. */
export const HANGUL = 1 << 0;
/** The first code point takes ideographic line breaking or is Hangul. */
export const EAST_ASIAN = 1 << 1;
/** Punctuation and symbols only (general categories P and S). */
export const PUNCTUATION = 1 << 2;
/** Punctuation, symbols, and combining marks only (P, S, and M). */
export const MARKED_PUNCTUATION = 1 << 3;
/** The cluster starts with white space (JavaScript `\s`). */
export const SPACE_START = 1 << 4;
/** The cluster ends with white space. */
export const SPACE_END = 1 << 5;
/** White space only, with no tab, line break, or page break. */
export const INLINE_SPACE = 1 << 6;
/** The cluster holds a tab, a line break, a page break, or an inline object (U+FFFC). */
export const BARRIER = 1 << 7;
/** The cluster holds a character that joins adjacent text (`NO_BREAK_CHARACTER`). */
export const GLUE = 1 << 8;
/** The first code point is a combining mark (`isCombiningMark`). */
export const COMBINING = 1 << 9;
/** Marks a filled table entry, as a character may have no other flag. */
const CLASSIFIED = 1 << 10;

export function isHangul(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7ff)
  );
}

function classify(cluster: string): number {
  const cp = cluster.codePointAt(0)!;
  const hangul = isHangul(cp);
  return (
    CLASSIFIED |
    (hangul ? HANGUL : 0) |
    (hangul || isIdeographicForLineBreak(cp) ? EAST_ASIAN : 0) |
    (/^[\p{P}\p{S}]+$/u.test(cluster) ? PUNCTUATION : 0) |
    (/^[\p{P}\p{S}\p{M}]+$/u.test(cluster) ? MARKED_PUNCTUATION : 0) |
    (/^\s/u.test(cluster) ? SPACE_START : 0) |
    (/\s$/u.test(cluster) ? SPACE_END : 0) |
    (/^[^\S\t\n\f]+$/u.test(cluster) ? INLINE_SPACE : 0) |
    (/[\t\n\f\ufffc]/u.test(cluster) ? BARRIER : 0) |
    (NO_BREAK_CHARACTER.test(cluster) ? GLUE : 0) |
    (isCombiningMark(cp) ? COMBINING : 0)
  );
}

let unitClasses: Uint16Array | undefined;

/** The flags of one non-empty grapheme cluster. */
export function lineBreakClass(cluster: string): number {
  if (cluster.length !== 1) return classify(cluster);
  unitClasses ??= new Uint16Array(0x10000);
  const unit = cluster.charCodeAt(0);
  return (unitClasses[unit] ||= classify(cluster));
}
