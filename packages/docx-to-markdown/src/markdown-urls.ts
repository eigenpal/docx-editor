// URL checks consume strings only. The exporter never resolves a relationship or opens a URL.
import { sanitizeHref } from '@docx-editor.dev/core/store';

export function tableSafeDestination(url: string): string {
  return url.replace(/&/g, '&amp;').replace(/\|/g, '%7C');
}

// Only http and https produce links. The address ends before whitespace, a control character,
// or a character that could open raw HTML or a code span or is literal in an autolink.
const PLAIN_URL_SCHEME = /https?:\/\//gi;
const PLAIN_URL_STOP = /[\s\p{Cc}<>\\`]/u;
// GFM links no address right after an ASCII letter, so that text needs no autolink.
const PLAIN_URL_GLUED = /[a-z]/i;
// Some renderers decode character references inside autolinks.
const PLAIN_URL_ENTITY = /&#?[a-z\d]{1,32};/iy;
const PLAIN_URL_TRAILING = new Set('.,;:!?"\'‘’“”。、，；：！？');

const OPENING_BRACKET = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['）', '（'],
  ['】', '【'],
  ['」', '「'],
  ['』', '『'],
]);
const BRACKETS = new Set([...OPENING_BRACKET.keys(), ...OPENING_BRACKET.values()]);

/**
 * Find http(s) addresses written as plain text, as half-open ranges. Sentence punctuation
 * and a closing bracket without its opening bracket stay outside the address. Each character is
 * read a bounded number of times, so the scan is linear in the text length.
 */
export function* plainUrlRanges(value: string) {
  const scheme = new RegExp(PLAIN_URL_SCHEME);
  let match: RegExpExecArray | null;
  while ((match = scheme.exec(value)) !== null) {
    const start = match.index;
    if (start > 0 && PLAIN_URL_GLUED.test(value[start - 1]!)) continue;
    const bodyStart = start + match[0].length;
    const counts = new Map<string, number>();
    let end = bodyStart;
    while (end < value.length && !PLAIN_URL_STOP.test(value[end]!)) {
      const character = value[end]!;
      if (character === '&') {
        PLAIN_URL_ENTITY.lastIndex = end;
        if (PLAIN_URL_ENTITY.test(value)) break;
      }
      if (BRACKETS.has(character)) counts.set(character, (counts.get(character) ?? 0) + 1);
      end += 1;
    }
    scheme.lastIndex = end;
    // A matched pair can surround an address. An unpaired underscore or tilde can end a path.
    let left = start;
    while (end > bodyStart) {
      const last = value[end - 1]!;
      const opening = OPENING_BRACKET.get(last);
      if (opening !== undefined && (counts.get(last) ?? 0) > (counts.get(opening) ?? 0)) {
        counts.set(last, counts.get(last)! - 1);
      } else if (last === value[left - 1] && '*_~'.includes(last)) {
        left -= 1;
      } else if (!PLAIN_URL_TRAILING.has(last)) {
        break;
      }
      end -= 1;
    }
    if (end <= bodyStart) continue;
    const address = value.slice(start, end);
    // Check the authority without normalizing the displayed address or fetching it.
    if (sanitizeHref(address).ok) yield { start, end, atEnd: scheme.lastIndex === value.length };
  }
}
