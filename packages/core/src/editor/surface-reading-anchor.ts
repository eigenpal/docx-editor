// Keep the reader's place when another participant changes the document.
//
// A peer's edit above the viewport moves every line below it, and a peer's deletion can make the
// document shorter than the scroll offset. Without help the viewport stays at the same offset: the
// text the reader was looking at slides away, or the view shows the empty end of the last page.
// Before a remote change is laid out, the surface notes the lines in view (paragraph, source
// offset, and distance from the viewport top). After the new layout is painted, it scrolls so the
// first of those lines that still exists is at the same distance again, clamped to the scroll
// range. Geometry comes from the
// layout, never from the DOM, so a line on a page that is not materialized still resolves.

import {
  caretAt,
  paragraphFragmentsOf,
  type SemanticLayout,
  type SemanticPosition,
} from '@docx-editor.dev/core/layout';
import { surfaceScroller, viewportInLayout } from './surface-pages.ts';

/** One line in view, and where it was in the viewport. */
interface AnchorLine {
  readonly position: SemanticPosition;
  /** Layout points from the viewport top to the line top; negative when the line starts above. */
  readonly gap: number;
}

/** The lines the reader was looking at, first in view first. */
export interface ReadingAnchor {
  /** One line per paragraph in view, at most {@link MAX_ANCHOR_LINES}: the change can remove some. */
  readonly lines: readonly AnchorLine[];
  /** The scroll offset when the anchor was taken, to tell a user scroll from a clamp. */
  readonly scrollTop: number;
}

/** Enough lines to survive a deletion of the first few paragraphs in view, and a bounded walk. */
const MAX_ANCHOR_LINES = 8;

/** The top of the line that holds `position`, in layout points from the first page top. */
function lineTop(layout: SemanticLayout, position: SemanticPosition): number | null {
  const caret = caretAt(layout, position);
  const page = caret ? layout.pages[caret.pageIndex] : undefined;
  return caret && page ? page.box.y + caret.y : null;
}

/**
 * The first body line in view, or null when there is nothing to keep: no scroller, a viewport at
 * the document start (a reader there stays at the start), or no line in view.
 */
export function captureReadingAnchor(
  container: HTMLElement,
  layout: SemanticLayout,
  scale: number
): ReadingAnchor | null {
  const scroller = surfaceScroller(container);
  if (!scroller || scroller.clientHeight <= 0 || scroller.scrollTop <= 0 || !(scale > 0)) {
    return null;
  }
  const viewport = viewportInLayout(container, scroller, scale);
  const bottom = viewport.top + viewport.height;
  const lines: AnchorLine[] = [];
  const paragraphs = new Set<string>();
  for (const page of layout.pages) {
    if (page.box.y + page.box.height <= viewport.top) continue;
    if (page.box.y >= bottom || lines.length >= MAX_ANCHOR_LINES) break;
    for (const fragment of paragraphFragmentsOf(page)) {
      if (fragment.outOfFlow || paragraphs.has(fragment.paragraphId)) continue;
      const line = fragment.lines.find((candidate) => {
        const top = page.box.y + candidate.box.y;
        return top + candidate.box.height > viewport.top && top < bottom;
      });
      if (!line) continue;
      const position = { paragraphId: fragment.paragraphId, offset: line.range.start };
      const resolved = lineTop(layout, position);
      if (resolved === null) continue;
      paragraphs.add(fragment.paragraphId);
      lines.push({ position, gap: resolved - viewport.top });
      if (lines.length >= MAX_ANCHOR_LINES) break;
    }
  }
  return lines.length > 0 ? { lines, scrollTop: scroller.scrollTop } : null;
}

/**
 * Scroll so the first anchored line that still exists is back at its distance from the viewport
 * top, clamped to the scroll range. Does nothing when the reader scrolled since the anchor was
 * taken. When every line is gone, the browser's own clamp stands. Returns whether it scrolled.
 */
export function restoreReadingAnchor(
  container: HTMLElement,
  layout: SemanticLayout,
  scale: number,
  anchor: ReadingAnchor
): boolean {
  const scroller = surfaceScroller(container);
  if (!scroller || scroller.clientHeight <= 0 || !(scale > 0)) return false;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  // A shorter document clamps the offset to its new end; any other change is the reader's.
  const clamped = Math.abs(scroller.scrollTop - Math.min(anchor.scrollTop, max)) <= 1;
  if (!clamped) return false;
  let target: number | null = null;
  for (const line of anchor.lines) {
    const top = lineTop(layout, line.position);
    if (top === null) continue;
    const viewport = viewportInLayout(container, scroller, scale);
    target = scroller.scrollTop + (top - line.gap - viewport.top) * scale;
    break;
  }
  if (target === null) return false;
  const next = Math.min(Math.max(0, target), max);
  if (Math.abs(next - scroller.scrollTop) < 0.5) return false;
  scroller.scrollTop = next;
  return true;
}

/** The surface's hold on the reader's line: taken at a peer's change, spent by the next paint. */
export interface ReadingAnchorKeeper {
  /** A change committed: a peer's change takes the anchor; this reader's own edit drops it. */
  note(remote: boolean): void;
  /**
   * The surface has its new size: put the anchored line back in place. Returns whether every
   * change since the last paint was a peer's. Such a paint must not scroll to this reader's
   * caret: the reader did not move it, and may have scrolled away from it on purpose.
   */
  restore(layout: SemanticLayout, scale: number): boolean;
}

export function createReadingAnchorKeeper(
  container: HTMLElement,
  painted: () => SemanticLayout,
  scale: () => number
): ReadingAnchorKeeper {
  let anchor: ReadingAnchor | null = null;
  // The changes since the last paint: a peer's, and this reader's own.
  let peerChanged = false;
  let ownChanged = false;
  return {
    note(remote) {
      if (remote) peerChanged = true;
      else ownChanged = true;
      // The first change since the last paint decides: the reader still sees that layout. An
      // anchor from before the reader's own scroll is stale, so a new one replaces it.
      if (!remote) anchor = null;
      else if (!anchor || surfaceScroller(container)?.scrollTop !== anchor.scrollTop)
        anchor = captureReadingAnchor(container, painted(), scale());
    },
    restore(layout, currentScale) {
      const taken = anchor;
      const peerOnly = peerChanged && !ownChanged;
      anchor = null;
      peerChanged = false;
      ownChanged = false;
      if (taken) restoreReadingAnchor(container, layout, currentScale, taken);
      return peerOnly;
    },
  };
}
