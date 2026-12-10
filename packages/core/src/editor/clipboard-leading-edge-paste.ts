// A multi-line plain-text paste at the leading edge of an inline content control (editor seam).
//
// An inline `w:sdt` (CT_SdtRun, ECMA-376 Part 1, §17.5.2.31) holds runs, never a paragraph
// mark, so a paragraph break inside it would leave two controls with one `w:id` (§17.5.2.18),
// and the store refuses it (`indivisible-content`). The plain lane writes the joined lines with
// one insert and then splits at each line end. At the leading edge of a text control the
// insert joins the control, as a keystroke there does, so the first split lands inside the
// control and the whole paste is refused. A caret at a control's trailing edge has no such
// problem: the insert lands after the control.
//
// The fragment lane places whole paragraphs before the control, as it does for a copied
// paragraph. So a plain multi-line paste at a leading edge pastes its lines as plain
// paragraphs through that lane. Each line is escaped, so the clipboard text never becomes markup,
// and the clipboard sanitizer reads the HTML as it reads any other paste.

import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import {
  insertionDestination,
  isParagraph,
  paragraphOffsetIndex,
} from '../store/store/tree-op-segments.ts';
import { PARAGRAPH_BREAK_IN_TEXT } from './clipboard-plain-text.ts';

/** The caret of a collapsed selection, as the clipboard lane reads it. */
interface Caret {
  readonly paragraphId: string;
  readonly offset: number;
}

/**
 * Whether plain `text` with a paragraph break, pasted at `caret`, would write into an inline
 * content control that starts at the caret. Then the plain lane cannot split it into
 * paragraphs.
 */
export function pastesIntoLeadingControl(part: OoxmlPart, caret: Caret, text: string): boolean {
  if (!PARAGRAPH_BREAK_IN_TEXT.test(text)) return false;
  const paragraph = findNode(part, caret.paragraphId) ?? null;
  if (!isParagraph(paragraph)) return false;
  const offsets = paragraphOffsetIndex(paragraph);
  const { path } = insertionDestination(paragraph, caret.offset, null);
  for (const id of path) {
    const node = findNode(part, id);
    if (node?.kind === 'contentControl' && offsets.spanOf(node)?.start === caret.offset) {
      return true;
    }
  }
  return false;
}

/**
 * Plain `text` as one HTML paragraph per line, for the fragment lane. Each line is escaped, so
 * the clipboard text never becomes markup.
 */
export function plainParagraphsHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/[\n\f]/)
    .map((line) => `<p>${escapeHtmlText(line)}</p>`)
    .join('');
}

function escapeHtmlText(line: string): string {
  return line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
