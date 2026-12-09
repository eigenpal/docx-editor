// The `insertText` command: text typed at the selection.
//
// Run text (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31) holds no paragraph mark. A paragraph
// is its own `w:p` (CT_P, §17.3.1.22). `type()` wrote its text into one run, so a `\n` from a
// host reached `w:t` as a raw line feed, and a `\r` as `&#xD;`. `type()` now takes text with a
// paragraph break through the plain-text lane, the lane of `replaceText` and of a plain-text
// paste: one commit that starts a paragraph at each `\n`, `\r`, `\r\n`, or form feed, with the
// right-to-left direction that typed letters take.
//
// The store writes `\v` as a manual line break (`w:br`, CT_Br, §17.3.3.1), and U+001E and
// U+001F as the two hyphen elements. The plain-text lane drops those characters, so text that
// holds one of them and a paragraph break is refused, not changed. A character that XML 1.0
// does not allow, such as another control character or a lone surrogate, is refused too: it
// cannot be stored in a document, and the call says so instead of reporting no change.

import type { ExecResult } from '../contracts/types.ts';
import type { CommandSupport } from './docx-editor-support.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import {
  areInsertableTexts,
  holdsHyphenCharacter,
  MAX_INSERTED_HYPHENS,
} from '../store/store/tree-op-inline-elements.ts';
import { isValidXmlText } from '../store/package/sinks.ts';
import { PARAGRAPH_BREAK_IN_TEXT } from './clipboard-plain-text.ts';
import { STORE_REJECTION_REASONS } from './command-protection.ts';
import { FIELD_CODE_INPUT_REFUSAL } from './surface-field-code-input.ts';
import { STALE_CARET_REFUSAL } from './surface-committed-caret.ts';
import { TOC_READ_ONLY_REFUSAL } from './surface-toc-ranges.ts';

const PARAGRAPH_BREAKS = /[\r\n\f]/g;
/** The characters the store writes as elements: `\v`, U+001E, and U+001F. */
const ELEMENT_CHARACTERS = /[\v\u001e\u001f]/g;

export const INSERT_TEXT_REQUIRES_TEXT = 'insertText requires text';
export const INSERT_TEXT_CHARACTER_REFUSAL =
  'insertText text holds a character that XML 1.0 does not allow, such as a control character or a lone surrogate';
export const INSERT_TEXT_ELEMENT_LIMIT_REFUSAL = `insertText text holds more than ${MAX_INSERTED_HYPHENS} line breaks (\\v) and hyphen characters (U+001E, U+001F)`;
export const INSERT_TEXT_MIXED_BREAKS_REFUSAL =
  'insertText cannot write a line break (\\v) or a hyphen character (U+001E, U+001F) in text with paragraph breaks; insert them with separate commands';

/** The argument checks of `insertText`, shared by `can` and `exec`. Null when the text is valid. */
export function insertTextArgumentRefusal(text: unknown): CommandSupport | null {
  const invalid = (reason: string): CommandSupport => ({
    supported: false,
    code: 'invalidArgs',
    reason,
  });
  if (typeof text !== 'string') return invalid(INSERT_TEXT_REQUIRES_TEXT);
  const breaks = PARAGRAPH_BREAK_IN_TEXT.test(text);
  // Each line on its own: a break between two halves of a surrogate pair leaves each alone. A
  // form feed is not an XML character either; as a paragraph break, it is never stored.
  const lines = breaks ? text.split(PARAGRAPH_BREAKS) : [text];
  if (!areInsertableTexts(lines)) {
    // Each element character counts as a letter here, so a surrogate it splits stays alone.
    const characters = lines.every((line) => isValidXmlText(line.replace(ELEMENT_CHARACTERS, 'x')));
    return invalid(characters ? INSERT_TEXT_ELEMENT_LIMIT_REFUSAL : INSERT_TEXT_CHARACTER_REFUSAL);
  }
  if (breaks && holdsHyphenCharacter(text)) return invalid(INSERT_TEXT_MIXED_BREAKS_REFUSAL);
  return null;
}

/**
 * Insert `text` at the selection. Returns a refusal, or null when the caller derives the
 * result from the revision. Text with a paragraph break lands where a plain-text paste lands:
 * at the trailing edge of an inline content control, after the control. Another refusal that
 * the surface publishes, such as a missing suggesting author, stays `ok` with no change, as it
 * does for a keystroke; the facade's gate refuses locked content before this runs.
 */
export function execInsertText(mounted: PaginatedSurface, text: string): ExecResult | null {
  const revision = mounted.session.packageRevision();
  // `type()` takes text with a paragraph break through the plain-text lane.
  mounted.type(text);
  if (mounted.session.packageRevision() !== revision) return null;
  const rejection = mounted.state().lastRejection;
  // `type()` names a caret whose paragraph is gone; the plain-text lane reports the store code.
  if (
    rejection === STALE_CARET_REFUSAL ||
    rejection === STORE_REJECTION_REASONS['unknown-paragraph']
  ) {
    return { ok: false, code: 'notFound', reason: STALE_CARET_REFUSAL };
  }
  if (rejection === TOC_READ_ONLY_REFUSAL || rejection === FIELD_CODE_INPUT_REFUSAL) {
    return { ok: false, code: 'invalidArgs', reason: rejection };
  }
  return null;
}
