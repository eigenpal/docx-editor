// Focus for the pages layer, the one editable element that is as tall as the document.

/**
 * Focus the pages layer and keep the scroll position.
 *
 * `preventScroll` stops the scroll that reveals the focused element. The pages layer is the
 * whole document tall, so that scroll goes to its top: page 1. WebKit also restores the
 * selection that the pages layer held when focus left, and reveals that selection. A reader
 * who scrolled away from the caret was thrown back to it on the next press. With no range in
 * the pages layer at focus time, WebKit has no selection to reveal.
 *
 * Returns true when it dropped a range. The caller then owes the DOM a selection, because
 * the model still holds one.
 */
export function focusPagesLayerInPlace(pagesLayer: HTMLElement): boolean {
  const hostDocument = pagesLayer.ownerDocument;
  let dropped = false;
  if (hostDocument.activeElement !== pagesLayer) {
    const native = hostDocument.getSelection();
    if (native && native.rangeCount > 0) {
      native.removeAllRanges();
      dropped = true;
    }
  }
  pagesLayer.focus({ preventScroll: true });
  return dropped;
}

/**
 * `focus()` of the editing surface: focus the pages layer without a scroll, and write the
 * model selection back into the DOM through `mirrorClaimed`.
 *
 * The pages layer is the whole document tall, so a focus that scrolls goes to page 1. The
 * caret is positioned from layout, so nothing needs the browser's scroll. Returning from a
 * toolbar input can place the browser caret at the start of the document, so the saved model
 * range is restored before `selectionchange` adopts that caret and follows it into view.
 *
 * An already-focused surface with a selection in the pages may have a newer native selection
 * or an active IME composition, and a redundant request must not overwrite either. A focused
 * surface with the selection outside the pages gets the model range: a closing modal dialog
 * gives the pages focus back with the selection elsewhere, and typing then goes nowhere.
 */
export function focusSurfaceInPlace(pagesLayer: HTMLElement, mirrorClaimed: () => void): void {
  const hostDocument = pagesLayer.ownerDocument;
  if (hostDocument.activeElement === pagesLayer) {
    const anchor = hostDocument.getSelection()?.anchorNode;
    if (anchor && pagesLayer.contains(anchor)) return;
  } else focusPagesLayerInPlace(pagesLayer);
  mirrorClaimed();
}
