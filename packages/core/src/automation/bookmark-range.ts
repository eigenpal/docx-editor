import { bookmarkCells } from '../store/package/bookmark-columns.ts';
import { bookmarkColumnRange, type BookmarkRecord } from '../store/package/bookmark-list.ts';
import type { AutomationStoryReads } from './reads.ts';
import type { ResolvedRange } from './spans.ts';

/** Use the same marker pair and grid as the editor, including block-level markers. */
export function resolveBookmark(
  story: AutomationStoryReads,
  pair: BookmarkRecord
): ResolvedRange | null {
  const columns = bookmarkColumnRange(story.part, pair);
  const cells = columns && bookmarkCells(columns);
  if (cells === null || (cells && !cells.paragraphIds.every((id) => story.has(id)))) return null;
  const point = (at: BookmarkRecord['start']) => ({
    story: story.story,
    paragraphId: at.paragraphId,
    index: story.indexOf(at.paragraphId),
    offset: at.offset,
  });
  return {
    start: point(cells?.start ?? pair.start),
    end: point(cells?.end ?? pair.end),
    ...(cells
      ? { columnBookmark: { markers: [pair.startNodeId, pair.endNodeId] as const, cells } }
      : {}),
  };
}
