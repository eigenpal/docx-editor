// The facade's note reads, split from `docx-editor.ts`: the properties of the caret section,
// the hover preview, the displayed mark of one note, and the open note for the snapshot. Each
// read returns its empty value while no surface is mounted.

import type { ActiveNoteScope, Editor } from '../contracts/editor.ts';
import type { PaginatedSurface } from './paginated-surface.ts';
import { openNoteMarkOf } from './surface-publish-signal.ts';
import { firstReviewRange, type ReviewItem } from '../layout/index.ts';
import { noteScopeIndexOf } from './layout-paragraph-indexes.ts';

type NoteFacadeMembers = Pick<
  Editor,
  'getNotePropertiesState' | 'getNotePreviewText' | 'getNoteDisplayMark'
>;

export function noteFacadeMembers(surface: () => PaginatedSurface | null): NoteFacadeMembers {
  return {
    getNotePropertiesState: () => surface()?.notePropertiesState?.() ?? null,
    getNotePreviewText: (scopeId) => surface()?.notePreviewText?.(scopeId) ?? null,
    getNoteDisplayMark: (scopeId) => surface()?.noteDisplayMark?.(scopeId) ?? null,
  };
}

/**
 * The snapshot's `activeNote`: the open note and its mark in the published layout.
 *
 * It never flushes, unlike `getNoteDisplayMark`: hosts derive the snapshot in a render, and the
 * publish signal fires `selectionChange` when a relayout moves the mark. The result keeps its
 * reference while the note and its mark stay the same, because the snapshot compares it by
 * reference.
 */
export function createActiveNoteRead(
  surface: () => PaginatedSurface | null
): () => ActiveNoteScope | null {
  let last: ActiveNoteScope | null = null;
  return () => {
    const mounted = surface();
    const scope = mounted?.activeScope?.();
    if (!mounted || scope?.kind !== 'note') return (last = null);
    const displayMark = openNoteMarkOf(mounted);
    if (last?.id !== scope.id || last.displayMark !== displayMark) {
      last = Object.freeze({ kind: 'note', id: scope.id, displayMark });
    }
    return last;
  };
}

/**
 * The note a card's range sits in, as the scope id `enterNote` takes.
 *
 * A note is a story like a header, but it is addressed by the NOTE rather than by the
 * part: one `footnotes.xml` holds every footnote, and entering it means entering one of
 * them. So the walk is part → note → its paragraphs, and the answer is the note whose
 * subtree holds the card's paragraph.
 */
export function noteHomeOfItem(surface: PaginatedSurface | null, item: ReviewItem): string | null {
  const range = firstReviewRange(item);
  const layout = surface?.publishedLayout();
  if (!range || !layout) return null;
  return noteScopeIndexOf(layout).get(range.start.paragraphId) ?? null;
}
