import { paragraphIndexIn } from '../layout/document-order.ts';
import {
  paragraphTextFromLayout,
  type SemanticLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';

/**
 * The model text length of a paragraph that exists in the story but is outside `ids`, the
 * laid-out order, as a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) after the laid-out prefix of a
 * large opening. Null for any other id. A caller passes it only while the opening is pending.
 */
export type UnplacedParagraphLength = (paragraphId: string) => number | null;

/** A selection guaranteed to address content that exists at the current revision. */
export function clampedToDocument(
  layout: SemanticLayout,
  ids: readonly string[],
  next: SemanticSelection,
  unplaced?: UnplacedParagraphLength
): SemanticSelection {
  const fallback = ids[0];
  const clampPosition = (position: SemanticPosition): SemanticPosition => {
    const known = paragraphIndexIn(ids, position.paragraphId) >= 0;
    // A paragraph the opening has not laid out yet keeps its place, clamped to its text.
    const outside = known ? null : (unplaced?.(position.paragraphId) ?? null);
    if (outside !== null) {
      return {
        paragraphId: position.paragraphId,
        offset: Math.max(0, Math.min(position.offset, outside)),
      };
    }
    const paragraphId = known ? position.paragraphId : (fallback ?? position.paragraphId);
    // A SUBSTITUTED paragraph does not keep the old one's OFFSET. The offset was counted in a
    // paragraph this one has nothing to do with — a header's, on an undo taken from the body —
    // so carrying it over put the caret some arbitrary way into the first paragraph of the
    // document, for no reason the reader can see. Its start is the honest answer, and it is
    // where a fallback means to put them.
    const offset = known ? position.offset : 0;
    const length = paragraphTextFromLayout(layout, paragraphId).length;
    return { paragraphId, offset: Math.max(0, Math.min(offset, length)) };
  };
  return { anchor: clampPosition(next.anchor), head: clampPosition(next.head) };
}
