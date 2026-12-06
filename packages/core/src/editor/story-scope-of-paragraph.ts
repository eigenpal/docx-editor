// The story that holds a paragraph, found from the paragraph's id, and the story the reader
// has open.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { StoryScope } from '@docx-editor.dev/core/store';
import { parseNoteScopeId } from '../store/package/note-nodes.ts';
import { resolveNotesPart } from '../store/package/note-references.ts';
import type { PaginatedSurface } from './paginated-surface.ts';
import { paragraphOrderOf } from './layout-paragraph-indexes.ts';
import { partOfNodeId } from './surface-scope.ts';

/** The story the reader has open in `surface`, in the vocabulary the store's writes take. */
export function openStoryScopeOf(surface: PaginatedSurface | null): StoryScope {
  const scope = surface?.activeScope();
  if (scope?.kind === 'headerFooter') return { kind: 'headerFooter', rId: scope.rId };
  if (scope?.kind === 'note') {
    const parsed = parseNoteScopeId(scope.id);
    if (parsed) return { kind: 'notesPart', noteKind: parsed.noteKind };
  }
  return { kind: 'body' };
}

/** Paragraph order of the body in `surface`'s published layout, empty before one exists. */
export function bodyParagraphOrderOf(
  surface: PaginatedSurface | null
): ReadonlyMap<string, number> {
  const layout = surface?.publishedLayout();
  return layout ? paragraphOrderOf(layout) : new Map();
}

/** Paragraph order of the story the reader has open in `surface`, empty for the body. */
export function openStoryParagraphOrderOf(
  surface: PaginatedSurface | null
): ReadonlyMap<string, number> {
  const story = openStoryScopeOf(surface);
  if (!surface || story.kind === 'body') return new Map();
  const index = new Map<string, number>();
  for (const [position, id] of surface.session.paragraphIdsIn(story).entries()) {
    index.set(id, position);
  }
  return index;
}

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

/**
 * The story a PARAGRAPH lives in, which is what a write about that paragraph must target.
 *
 * The open scope is a near-enough proxy most of the time and wrong exactly when it
 * matters: nothing binds the selection to it, so a host that sets a body selection while
 * a header is open got an affordance offering to comment and a write that was then
 * refused. Paragraph ids are part-qualified, so the range answers this by itself.
 */
export function storyScopeOfParagraphOf(
  surface: PaginatedSurface | null,
  paragraphId: string
): StoryScope {
  if (!surface) return { kind: 'body' };
  return storyScopeOfParagraphIn(surface.session, paragraphId, () => openStoryScopeOf(surface));
}
