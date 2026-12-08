// The surface's layout reads (part of `PaginatedSurface`).
//
// Two kinds of read. A read that finishes pending work first (`layout()`, `currentPage()`)
// describes the current revision, for a caller that is about to act on geometry. A read from the
// last finished layout (`publishedLayout()`, and any read inside `readPublished`) leaves a
// pending pass to its own task, for a caller that only shows state, such as the editor snapshot.

import type { SemanticLayout } from '@docx-editor.dev/core/layout';

/** The layout reads of `PaginatedSurface`. */
export interface SurfaceLayoutReads {
  /** The layout of the current revision. Finishes buffered typing and any pending pass first. */
  layout(): SemanticLayout;
  /** One-based page at the caret, or at the centre of the mounted viewport. */
  currentPage(mode?: 'viewport' | 'caret'): number;
  /**
   * The layout as last PUBLISHED, without forcing pending work.
   *
   * `layout()` flushes first, which is right for a caller that is about to act on geometry
   * and wrong for one that merely decorates it. The review rail read through `layout()` and
   * so forced a synchronous full pass on every keystroke — eleven seconds per read on a
   * 2432-block document. A card whose anchor is one frame stale is invisible; the paint that
   * follows the flush republishes it.
   */
  publishedLayout(): SemanticLayout;
  /**
   * Whether the body paragraph `paragraphId` has a fragment on a laid-out page. Answers from
   * the block lists layout paginates while a pass is pending or later pages still lay out, and
   * finishes the layout only for a paragraph those lists cannot place. @internal
   */
  paragraphPlaced(paragraphId: string): boolean;
  /**
   * Run `read`, a read that only shows state, such as the editor snapshot or a toolbar's active
   * state. Inside `read`, the reads that would run a pending layout pass (`layout()`,
   * `currentPage()`, and the selection reads built on them) answer from the last finished
   * layout instead, and the pass runs in its own task. Buffered typing lands only when `read`
   * reads the layout, so a read that needs no layout (such as a caret's `can()`) writes
   * nothing. While a peer's commit waits for its layout pass, buffered typing does not land
   * inside `read`: the caret moves across the peer's text only in that pass, so the typing
   * lands in its own task after the pass. Never commit inside `read`.
   * An internal probe can request a notification only if it calls `layout()`. Host reads always
   * request one when a layout pass is pending.
   * @internal
   */
  readPublished<T>(read: () => T, notify?: 'always' | 'onLayoutRead'): T;
  /**
   * True once after the pass that a `readPublished` read found pending has published. A
   * background pass for the pages after the screen, or an unfinished opening, counts as
   * pending. The publish signal then notifies hosts, so a value read from the older layout is
   * read again.
   * @internal
   */
  takeSettledPublishedRead(): boolean;
}
