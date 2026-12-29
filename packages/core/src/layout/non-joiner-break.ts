// Line breaks after U+200C ZERO WIDTH NON-JOINER in run text (`w:t`, CT_Text, ECMA-376 Part 1
// §17.3.3.31), inside `w:hyperlink` (CT_Hyperlink, §17.16.22) too.
//
// ECMA-376 defines no break for the character, so this is a layout rule. Between Latin words,
// numbers, or the parts of a URL it is an optional break, as U+200B is. In Arabic, Persian, and
// Indic text it controls shaping inside a word, so a line never ends there. The text around the
// character decides, and the character itself always stays in the text.

const NON_JOINER = 0x200c;
const NON_JOINER_TEXT = '\u200c';
/** How far past punctuation the rule looks for a letter or digit, in UTF-16 units. */
const CONTEXT = 16;

const isAsciiPunctuation = (unit: number): boolean =>
  (unit >= 0x21 && unit <= 0x2f) ||
  (unit >= 0x3a && unit <= 0x40) ||
  (unit >= 0x5b && unit <= 0x60) ||
  (unit >= 0x7b && unit <= 0x7e);

const isLatinOrDigit = (unit: number): boolean =>
  unit < 0x80
    ? (unit >= 0x30 && unit <= 0x39) || ((unit | 0x20) >= 0x61 && (unit | 0x20) <= 0x7a)
    : // Full-width Latin letters follow the East Asian rules.
      unit < 0xff00 && /\p{Script=Latin}/u.test(String.fromCharCode(unit));

/** Whether the nearest text from `at` on, past ASCII punctuation, is a Latin letter or digit. */
function meetsLatin(text: string, at: number, step: 1 | -1): boolean {
  for (let count = 0; count < CONTEXT; count += 1, at += step) {
    const unit = text.charCodeAt(at);
    if (Number.isNaN(unit)) return false;
    if (unit === NON_JOINER || isAsciiPunctuation(unit)) continue;
    // A combining mark before the non-joiner belongs to the letter it follows.
    if (step < 0 && unit >= 0x300 && /\p{M}/u.test(String.fromCharCode(unit))) continue;
    return isLatinOrDigit(unit);
  }
  return false;
}

/** Whether a line may end at `at`, directly after a zero-width non-joiner in Latin text. */
export function opensAfterNonJoiner(text: string, at: number): boolean {
  if (text.charCodeAt(at - 1) !== NON_JOINER) return false;
  // Several zero-width characters give one break, after the last.
  const next = text.charCodeAt(at);
  if (next === NON_JOINER || next === 0x200b) return false;
  return meetsLatin(text, at - 2, -1) && meetsLatin(text, at, 1);
}

/** Whether a text can hold such a break: a cheap test for one piece. */
export const holdsNonJoiner = (text: string): boolean => text.includes(NON_JOINER_TEXT);

/** Whether any zero-width non-joiner in `text` offers a line break. */
export function hasNonJoinerBreak(text: string): boolean {
  for (let at = text.indexOf(NON_JOINER_TEXT); at >= 0; at = text.indexOf(NON_JOINER_TEXT, at + 1))
    if (opensAfterNonJoiner(text, at + 1)) return true;
  return false;
}

/**
 * {@link opensAfterNonJoiner} at the seam before `pieces[index]`. The non-joiner can stand in a
 * run of its own (`w:r`, CT_R, ECMA-376 Part 1 §17.3.2.25), so nearby pieces add their text.
 */
export function opensAtNonJoinerSeam(
  pieces: readonly { readonly text: string }[],
  index: number
): boolean {
  if (!pieces[index - 1]?.text.endsWith(NON_JOINER_TEXT)) return false;
  let left = '';
  for (let at = index - 1; at >= 0 && at >= index - CONTEXT && left.length <= CONTEXT; at -= 1)
    left = pieces[at]!.text.slice(-CONTEXT - 1) + left;
  let right = '';
  for (
    let at = index;
    at < pieces.length && at < index + CONTEXT && right.length < CONTEXT;
    at += 1
  )
    right += pieces[at]!.text.slice(0, CONTEXT);
  return opensAfterNonJoiner(left + right, left.length);
}
