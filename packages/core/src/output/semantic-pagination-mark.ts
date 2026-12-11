// The pagination mark: a small square beside the first line of a paragraph that a pagination
// property can move to another page.
//
// `w:pageBreakBefore` (§17.3.1.23) starts the paragraph on a new page, `w:keepNext` (§17.3.1.15)
// keeps it on the page of the next paragraph, and `w:keepLines` (§17.3.1.14) keeps all its lines
// on one page. Each one can leave part of a page blank with no visible cause. With formatting marks
// shown, the square tells the user that the paragraph has one of these properties. Its accessible
// name lists them.
//
// Furniture: no model range, not editable, and no pointer target, so it is never selected, copied,
// or counted as text, and a press beside it reaches the caret as before.

import type { ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { paragraphKeeps } from '../layout/pagination-keeps.ts';
import { paragraphBreaksBefore } from '../layout/paragraph-style.ts';
import { paragraphIsRtl } from '../layout/rtl-paragraph.ts';
import type { BreakMarkStrings } from './semantic-break-marks.ts';

export const PAGINATION_MARK_CLASS = 'docx-pagination-mark';

/** The square's side, in points. */
const MARK_SIZE_PT = 4;
/** The space between the square and the line's column edge, in points. */
const MARK_GAP_PT = 6;

/** Whether the paragraph has a pagination property, so its first fragment paints the mark. */
export function hasPaginationMark(props: ParagraphFragmentRecord['props']): boolean {
  const keeps = paragraphKeeps(props);
  return keeps.keepNext || keeps.keepLines || paragraphBreaksBefore(props);
}

/** The names of the pagination properties that the paragraph has, in a fixed order. */
export function paginationMarkNames(
  fragment: Pick<ParagraphFragmentRecord, 'props'>,
  strings: BreakMarkStrings
): readonly string[] {
  const names: string[] = [];
  if (paragraphBreaksBefore(fragment.props))
    names.push(strings.pageBreakBefore ?? 'Page break before');
  const keeps = paragraphKeeps(fragment.props);
  if (keeps.keepNext) names.push(strings.keepWithNext ?? 'Keep with next');
  if (keeps.keepLines) names.push(strings.keepLinesTogether ?? 'Keep lines together');
  return names;
}

/**
 * Paint the pagination mark on the first line of the paragraph's first fragment, or nothing when
 * the paragraph has no pagination property. A continuation fragment paints no mark.
 */
export function paintPaginationMark(
  document: Document,
  fragment: ParagraphFragmentRecord,
  firstLineElement: HTMLElement | undefined,
  strings: BreakMarkStrings,
  scale: number
): void {
  const line = fragment.lines[0];
  if (fragment.fragmentIndex !== 0 || !line || !firstLineElement) return;
  const names = paginationMarkNames(fragment, strings);
  if (names.length === 0) return;
  const mark = document.createElement('span');
  mark.className = PAGINATION_MARK_CLASS;
  mark.dataset.docxMarker = '';
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', names.join(', '));
  mark.setAttribute('contenteditable', 'false');
  const size = MARK_SIZE_PT * scale;
  mark.style.position = 'absolute';
  mark.style.width = `${size}px`;
  mark.style.height = `${size}px`;
  // Centred on the first line's text: half the square above the middle of the ascent.
  mark.style.top = `${Math.max(0, (line.baseline / 2 - MARK_SIZE_PT / 2) * scale)}px`;
  // Outside the line's indented column edge on the leading side, whatever the alignment. The
  // line element starts at the aligned origin `contentX`, so the position is relative to it.
  const leadingX = paragraphIsRtl(fragment.props)
    ? line.box.x + line.box.width + MARK_GAP_PT
    : line.box.x - MARK_GAP_PT - MARK_SIZE_PT;
  mark.style.left = `${(leadingX - line.contentX) * scale}px`;
  mark.style.background = 'var(--doc-revision-format)';
  mark.style.pointerEvents = 'none';
  mark.style.userSelect = 'none';
  firstLineElement.append(mark);
}
