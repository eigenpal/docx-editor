// Drag selected text to move it, or copy it with the copy modifier.
//
// Pointer events, not native drag and drop. The engine paints its own selection and caret and
// prevents the browser's own handling of a press, so a native drag of the painted text would
// carry the browser's idea of the selection, not the model's. The pointer lane hands a press
// on the glyphs of a text selection in the main document text to this controller. A press at
// the selection's edge, beside the text, or on a placeholder prompt keeps its ordinary meaning.
// A release before the pointer moves past `DRAG_THRESHOLD_PX` places the caret, as any other
// press does. A longer movement shows the
// drop caret through the shared drop preview, which also scrolls near the viewport edge, and
// the release moves the text (`surface-text-move.ts`). The drop caret paints where the text
// lands, and a point where the drop refuses shows the refusal and a not-allowed cursor instead. Escape, a lost pointer, and a window
// blur cancel the drag and change nothing.

import { isApplePlatform } from '@docx-editor.dev/i18n';
import type { SemanticHit } from '../layout/semantic-hit-test.ts';
import { paragraphIndexIn } from '../layout/document-order.ts';
import {
  caretAt,
  type SemanticPosition,
  type SemanticSelection,
} from '../layout/semantic-interaction.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { CopyFlavours } from './clipboard-copy-payload.ts';
import { placeholderAtHit } from './surface-point.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { clearSurfaceDrop, previewSurfaceDrop } from './surface-drop.ts';
import type { SurfacePointHit } from './surface-pointer.ts';
import type { DropRejectionReason } from './surface-drop-feedback.ts';
import {
  moveSelectedText,
  previewTextDrop,
  TEXT_DRAG_BODY_ONLY_REASON,
  TEXT_DRAG_OTHER_STORY_REASON,
} from './surface-text-move.ts';

/** How far the pointer moves before a press inside the selection becomes a drag. */
export const DRAG_THRESHOLD_PX = 4;

/** What the controller reads from the surface it belongs to. */
export interface TextDragHost {
  readonly surface: PaginatedSurface;
  readonly pagesLayer: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  /** Paragraph ids of the active story, in document order. */
  paragraphOrder(): readonly string[];
  /** The selection's clipboard flavours, with the whole fragment or no HTML at all. */
  copy(): CopyFlavours;
  /** Whether the document takes edits now. */
  writable(): boolean;
  /** Place a caret where a press without a drag landed. */
  placeCaret(hit: SemanticHit): void;
  /** Tell the reader why a drop changed nothing. */
  refused(reason: string): void;
}

/** Whether `event` asks for a copy: Option on Apple platforms, Alt or Control elsewhere. */
export function isCopyDrag(
  event: Pick<PointerEvent, 'altKey' | 'ctrlKey'>,
  apple = isApplePlatform()
): boolean {
  return event.altKey || (!apple && event.ctrlKey);
}

/**
 * True when `position` is strictly between the ends of `selection`, in either direction.
 * An end or a position whose w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) is not in `order` is
 * outside. A collapsed selection cannot start a drag. A press on a selection in one
 * paragraph checks its membership only if the offsets put it inside.
 */
export function strictlyInsideSelection(
  order: () => readonly string[],
  selection: Pick<SemanticSelection, 'anchor' | 'head'>,
  position: SemanticPosition
): boolean {
  const { anchor, head } = selection;
  if (anchor.paragraphId === head.paragraphId) {
    if (anchor.offset === head.offset || position.paragraphId !== anchor.paragraphId) return false;
    return (
      position.offset > Math.min(anchor.offset, head.offset) &&
      position.offset < Math.max(anchor.offset, head.offset) &&
      paragraphIndexIn(order(), anchor.paragraphId) >= 0
    );
  }
  const ids = order();
  const start = paragraphIndexIn(ids, anchor.paragraphId);
  const end = paragraphIndexIn(ids, head.paragraphId);
  const at = paragraphIndexIn(ids, position.paragraphId);
  if (start < 0 || end < 0 || at < 0) return false;
  const fromAnchor = at - start || position.offset - anchor.offset;
  const fromHead = at - end || position.offset - head.offset;
  return start < end ? fromAnchor > 0 && fromHead < 0 : fromHead > 0 && fromAnchor < 0;
}

export function createTextDrag(host: TextDragHost) {
  const { surface, pagesLayer } = host;
  let cleanup: (() => void) | null = null;

  function cancel(): void {
    const stop = cleanup;
    cleanup = null;
    stop?.();
    clearSurfaceDrop(surface);
  }

  /** True when `position` is strictly inside a text selection of the main document text. */
  function insideSelection(position: SemanticPosition): boolean {
    const state = surface.state();
    if (state.cellSelection || surface.drawingSelectionIntent().kind === 'pointer') return false;
    if (surface.activeScope().kind !== 'body' || surface.storyScope().kind !== 'body') return false;
    return strictlyInsideSelection(host.paragraphOrder, state.selection, position);
  }

  /**
   * Take a primary press, when it lands inside a text selection of a writable document. The
   * caller has prevented the press's default and focused the pages.
   */
  function begin(
    event: PointerEvent,
    hit: SemanticHit,
    layout?: ReturnType<PaginatedSurface['layout']>
  ): boolean {
    if (event.button !== 0 || event.pointerType === 'touch' || event.shiftKey) return false;
    if (!host.writable() || surface.state().formatPainter.mode !== 'off') return false;
    if (!hit.onGlyphs || !insideSelection(hit.position)) return false;
    // Test the same painted layout that supplied the hit. A new read can
    // finish an unrelated format before this press becomes a drag.
    if (placeholderAtHit(layout ?? surface.layout(), hit)) return false;
    cancel();
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    let dragging = false;
    let copying = false;
    let last = { x: startX, y: startY };
    // The copy modifier changes where whole paragraphs land, so a change repaints the preview.
    const remark = (copy: boolean) => {
      copying = copy;
      previewSurfaceDrop(surface, last.x, last.y, adjust);
    };
    const adjust = (
      point: SurfacePointHit | null
    ): SurfacePointHit | DropRejectionReason | null => {
      // Generated TOC entries (§17.16.5.68) and headers (w:hdr, CT_HdrFtr, ECMA-376
      // Part 1 §17.10.4) can have visible text without an editable body drop position.
      if (!point) {
        pagesLayer.dataset.docxTextDrag = 'refused';
        return null;
      }
      const preview = previewTextDrop(
        { surface, paragraphOrder: host.paragraphOrder },
        point.hit.position,
        copying
      );
      pagesLayer.dataset.docxTextDrag = preview.reason ? 'refused' : copying ? 'copy' : 'move';
      if (preview.reason) return rejection(preview.reason);
      return landingPoint(point, preview.drop);
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      move.preventDefault();
      if (!dragging && Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD_PX)
        return;
      if (!host.writable()) return cancel();
      dragging = true;
      last = { x: move.clientX, y: move.clientY };
      remark(isCopyDrag(move));
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      const moved = dragging;
      cancel();
      if (up.type !== 'pointerup') return;
      up.preventDefault();
      // The release point, read now: a collaborator's edit can move text during the hold.
      const point = surface.pointAt(up.clientX, up.clientY);
      if (!moved) {
        // A click inside the selection places the caret, as a press outside it does.
        if (point) host.placeCaret(point.hit);
        return;
      }
      if (!host.writable()) return;
      if (!point) {
        host.refused('the drop target is not editable');
        return;
      }
      const result = moveSelectedText(
        { surface, paragraphOrder: host.paragraphOrder, copy: host.copy },
        point.hit.position,
        isCopyDrag(up)
      );
      if (!result.ok) host.refused(result.reason);
    };
    const onKey = (key: KeyboardEvent) => {
      if (key.key === 'Escape') {
        key.preventDefault();
        key.stopPropagation();
        cancel();
      } else if (dragging && (key.key === 'Alt' || key.key === 'Control')) {
        // A lone Alt would otherwise focus the browser menu on some platforms.
        key.preventDefault();
        remark(isCopyDrag(key));
      }
    };
    const onKeyUp = (key: KeyboardEvent) => {
      if (dragging && (key.key === 'Alt' || key.key === 'Control')) remark(isCopyDrag(key));
    };
    const stop = [
      host.listeners.onDocument('pointermove', onMove, { capture: true }),
      host.listeners.onDocument('pointerup', onUp, { capture: true }),
      host.listeners.onDocument('pointercancel', onUp, { capture: true }),
      host.listeners.onDocument('keydown', onKey, { capture: true }),
      host.listeners.onDocument('keyup', onKeyUp, { capture: true }),
      host.listeners.onWindow('blur', cancel),
    ];
    pagesLayer.addEventListener('lostpointercapture', cancel);
    try {
      pagesLayer.setPointerCapture(pointerId);
    } catch {
      // Synthetic events and detached hosts have no active pointer to capture.
    }
    cleanup = () => {
      for (const remove of stop) remove();
      pagesLayer.removeEventListener('lostpointercapture', cancel);
      delete pagesLayer.dataset.docxTextDrag;
      if (pagesLayer.hasPointerCapture?.(pointerId)) pagesLayer.releasePointerCapture(pointerId);
    };
    return true;
  }

  /** The drop caret for `drop`, which is the point read or a paragraph start after it. */
  function landingPoint(point: SurfacePointHit, drop: SemanticPosition): SurfacePointHit {
    const { position } = point.hit;
    if (drop.paragraphId === position.paragraphId && drop.offset === position.offset) return point;
    const layout = surface.layout();
    const caret = caretAt(layout, drop);
    const from = layout.pages[point.hit.caret.pageIndex];
    const to = caret ? layout.pages[caret.pageIndex] : undefined;
    if (!caret || !from || !to) return point;
    // The caret is relative to its page's content box; the point read gives the sheet origin.
    const x = point.x - point.hit.caret.x - from.contentBox.x + to.contentBox.x + caret.x;
    const y = point.y - point.hit.caret.y - from.contentBox.y + to.contentBox.y + caret.y;
    return { hit: { ...point.hit, position: drop, caret }, x, y };
  }

  return {
    begin,
    cancel,
    /** True while a press inside the selection is held. */
    active: () => cleanup !== null,
    destroy: cancel,
  };
}

/** The drop preview's rejection for a refusal of the drop. */
function rejection(reason: string): DropRejectionReason {
  return reason === TEXT_DRAG_OTHER_STORY_REASON || reason === TEXT_DRAG_BODY_ONLY_REASON
    ? 'otherStory'
    : 'locked';
}
