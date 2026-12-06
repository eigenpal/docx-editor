// The story that holds a paragraph, found from the paragraph's id.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { StoryScope } from '@docx-editor.dev/core/store';
import { resolveNotesPart } from '../store/package/note-references.ts';
import { partOfNodeId } from './surface-scope.ts';

/**
 * The story scope of `paragraphId` in `session`, or `fallback()` when no story claims it.
 *
 * From the id's own PART NAME. Asking each story for its paragraph list instead would resolve
 * every scope in turn, and resolving a scope OPENS a story store: one call opened every header
 * and footer in the document, and the store cap (64) is a permanent ceiling because a store
 * whose part is still in the package is never evicted. On a 40-section document that left 18
 * headers unopenable for the rest of the session — commenting in a footnote broke header
 * editing. A logical id from a collaboration session names no part; the story indexes find it.
 */
export function storyScopeOfParagraphIn(
  session: Pick<
    TreeDocxSessionView,
    'currentPackage' | 'part' | 'storyParts' | 'headerFooterResolutionBySection'
  >,
  paragraphId: string,
  fallback: () => StoryScope
): StoryScope {
  const hash = paragraphId.indexOf('#');
  const partName =
    hash === -1 ? partOfNodeId(session, paragraphId)?.name : paragraphId.slice(0, hash);
  if (partName === undefined) return fallback();
  if (partName.length === 0 || partName === session.part().name) return { kind: 'body' };
  for (const section of session.headerFooterResolutionBySection()) {
    for (const slots of [section.headers, section.footers]) {
      for (const slot of slots.values()) {
        if (slot.partName === partName) return { kind: 'headerFooter', rId: slot.rId };
      }
    }
  }
  for (const noteKind of ['footnote', 'endnote'] as const) {
    if (resolveNotesPart(session.currentPackage(), noteKind)?.name === partName) {
      return { kind: 'notesPart', noteKind };
    }
  }
  // Unknown to every story: fall back to where the reader is, which is what the write
  // would have used anyway, and let the store refuse it.
  return fallback();
}
