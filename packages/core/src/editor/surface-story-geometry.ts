// Where a line is on the sheet. Body lines measure from the page's content box; header, footer
// and note lines from their own story's box on that page (w:hdr and w:ftr, CT_HdrFtr, ECMA-376
// Part 1 §17.10.4 and §17.10.3; w:footnote and w:endnote, CT_FtnEdn, §17.11.10 and §17.11.2).
// Shared by the bookmark marks, jumps and reveals, so they agree on where a line is.
//
// The box comes from the placement that chose the line. The page cannot be searched for the
// paragraph instead: joined paragraphs share one fragment, which names only one of them. In
// No Markup, a deleted paragraph mark (w:del, CT_TrackChange, §17.13.5.15) joins two paragraphs.
// So can a paragraph mark in a field code (w:instrText, CT_Text, §17.16.23), before the
// "separate" character (w:fldChar, CT_FldChar, §17.16.18). A field result does not join them.

import type { SemanticPosition, SemanticLayout } from '@docx-editor.dev/core/layout';
import type { CaretStory } from '../layout/semantic-caret-affinity.ts';
import {
  placeCaret,
  type CaretAtOptions,
  type CaretGeometry,
} from '../layout/semantic-interaction.ts';

/** A caret with the box it is measured from. `storyBox` is undefined for a body line. */
export interface StoryCaret extends Readonly<CaretStory> {
  readonly caret: CaretGeometry;
}

/** `caretAt`, for a reader that needs the place on the sheet. */
export function storyCaretAt(
  layout: SemanticLayout,
  position: SemanticPosition,
  options: CaretAtOptions = {}
): StoryCaret | null {
  const story: CaretStory = {};
  const caret = placeCaret(layout, position, options, story);
  return caret && { caret, storyBox: story.storyBox };
}

/** Top of the caret on `page`, the page that `at.caret.pageIndex` names. */
export function storyCaretTop(page: SemanticLayout['pages'][number], at: StoryCaret): number {
  return (at.storyBox ?? page.contentBox).y + at.caret.y;
}
