/**
 * Whether a document pointer event started in this editor surface: the pages, or the controls
 * laid over them. A dialog, menu, or toolbar over the page gets the event at the same
 * coordinates, so coordinates alone would show table controls under it.
 */
export function pointerOnSurface(pagesLayer: HTMLElement, event: Event): boolean {
  return event.composedPath().includes(pagesLayer.parentElement ?? pagesLayer);
}
