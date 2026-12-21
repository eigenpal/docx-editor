import type { NoteMarkContext } from './note-projection.ts';
import type { NoteStoryLayoutCache } from './note-layout.ts';
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import type { NoteKind } from '../store/package/note-nodes.ts';
import {
  layoutNoteSeparator,
  type LayoutNoteStoryOptions,
  type NoteSeparatorLayout,
} from './note-layout.ts';
import type { NotePaginationFallbackReason } from './note-pagination.ts';
import type { NoteSeparatorCache } from './note-footnote-area-options.ts';

/**
 * Pass-local cache for separator / continuationSeparator layouts.
 * Tall authored separators are expensive to re-measure on every drain page.
 */

export function createNoteSeparatorCache(): NoteSeparatorCache {
  const map = new Map<string, NoteSeparatorLayout>();
  return {
    get(part, kind, contentWidth, noteKind, maxFlowHeightPt, opts, reasons) {
      const partKey = part?.name ?? 'none';
      const key = `${partKey}\0${noteKind}\0${kind}\0${contentWidth}\0${maxFlowHeightPt}`;
      const cached = map.get(key);
      if (cached) return cached;
      const laid = layoutNoteSeparator(part, kind, contentWidth, opts, noteKind, maxFlowHeightPt);
      map.set(key, laid);
      if (laid.fallbackReason) reasons.push(laid.fallbackReason);
      return laid;
    },
  };
}

/** Fetch a separator and retain any bounded layout refusal. */
export function separatorLayoutOf(
  cache: NoteSeparatorCache | undefined,
  part: OoxmlPart | null | undefined,
  kind: 'separator' | 'continuationSeparator',
  contentWidth: number,
  noteKind: NoteKind,
  maxFlowHeightPt: number,
  opts: LayoutNoteStoryOptions,
  reasons: NotePaginationFallbackReason[]
): NoteSeparatorLayout {
  if (cache) return cache.get(part, kind, contentWidth, noteKind, maxFlowHeightPt, opts, reasons);
  const laid = layoutNoteSeparator(part, kind, contentWidth, opts, noteKind, maxFlowHeightPt);
  if (laid.fallbackReason) reasons.push(laid.fallbackReason);
  return laid;
}

/**
 * Each search reuses one mark context across its rounds. Final contexts
 * have separate maps. One can read the search map while its memo is valid.
 */
const noteStoryCachesByMarks = new WeakMap<NoteMarkContext, NoteStoryLayoutCache>();

export function noteStoryCacheFor(
  marks: NoteMarkContext,
  provisional?: NoteMarkContext
): NoteStoryLayoutCache {
  let cache = noteStoryCachesByMarks.get(marks);
  if (!cache) {
    // Only the validated notes memo can supply a reserve from the same
    // input. Keep final layouts separate. They may use different numbers.
    const prior = provisional && noteStoryCachesByMarks.get(provisional);
    cache = new Map();
    // Attachment follows reservation. An empty map has no stories for
    // this pass. If a later pass fills it, this context still works alone.
    if (provisional && prior?.size && marks.reservedMarkText === provisional.reservedMarkText) {
      cache.reserve = { marks: provisional.marks, layouts: prior };
    }
    noteStoryCachesByMarks.set(marks, cache);
  }
  return cache;
}
