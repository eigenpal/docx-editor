// When a press on the pages becomes a drag: moving selected text, moving an inline picture, and
// moving or resizing a drawing through its selection frame all read the same rule.

/** How far the pointer moves, in CSS pixels, before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 4;

/**
 * Whether the pointer moved far enough from `start` for the press to be a drag. A smaller movement
 * is a click with an unsteady hand. The caller remembers a drag that started, because the pointer
 * may come back.
 *
 * @public
 */
export function pointerDragStarted(
  start: { readonly x: number; readonly y: number },
  event: { readonly clientX: number; readonly clientY: number }
): boolean {
  return Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG_THRESHOLD_PX;
}
