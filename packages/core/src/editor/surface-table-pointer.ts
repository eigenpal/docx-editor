/** A node's root when it is a shadow root (`nodeType` 11 with a host), else null. */
function shadowRootOf(node: Node): ShadowRoot | null {
  const root = node.getRootNode();
  return root.nodeType === 11 && 'host' in root ? (root as ShadowRoot) : null;
}

/**
 * Whether a document pointer event started in this editor surface: the pages, or the controls
 * laid over them. A dialog, menu, or toolbar over the page gets the event at the same
 * coordinates, so coordinates alone would show table controls under it.
 *
 * A closed shadow root hides its nodes from a document listener, which gets the host as the
 * start of the path. The root itself can still name the element under the pointer.
 */
export function pointerOnSurface(
  pagesLayer: HTMLElement,
  event: Pick<PointerEvent, 'composedPath' | 'clientX' | 'clientY'>
): boolean {
  const surface = pagesLayer.parentElement ?? pagesLayer;
  const path = event.composedPath();
  if (path.includes(surface)) return true;
  const inner = shadowRootOf(surface);
  for (let root = inner; root; root = shadowRootOf(root.host)) {
    if (root.mode !== 'closed' || path[0] !== root.host) continue;
    return surface.contains(inner!.elementFromPoint(event.clientX, event.clientY));
  }
  return false;
}
