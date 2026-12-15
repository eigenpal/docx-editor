// View settings of the demo that are not editor state: whether the rulers show. The choice is
// saved in this browser, and the React and Vue examples share it. Also the zoom both use.
import type { ZoomMode } from '@docx-editor.dev/core';

/**
 * The demo's zoom: the page fits the width of its column, never past 100% and down to 25%, as
 * on the site. The default (`'auto'`) stops at 50%, so a phone would scroll the page sideways.
 */
export const DEMO_ZOOM_MODE: ZoomMode = {
  type: 'fit',
  fit: 'pageWidth',
  minZoom: 0.25,
  maxZoom: 1,
};

const RULERS_KEY = 'docx-editor-demo.rulers';

/** Whether the rulers show. They are off until the reader turns them on. */
export function storedRulers(): boolean {
  try {
    return globalThis.localStorage?.getItem(RULERS_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Save whether the rulers show. Off is the default, so it removes the saved value. */
export function saveRulers(show: boolean): void {
  try {
    if (show) globalThis.localStorage?.setItem(RULERS_KEY, 'on');
    else globalThis.localStorage?.removeItem(RULERS_KEY);
  } catch {
    // Storage can be blocked; the choice then lasts for this page only.
  }
}

/** Move zoom only when the add-comment button reaches its corner. Observe the
 * original corner, so moving zoom cannot trigger another collision. */
export function watchZoomCorner(pane: HTMLElement | null) {
  if (!pane) return;
  const viewport = pane.querySelector<HTMLElement>('.demo-viewport');
  const zoom = pane.querySelector<HTMLElement>('.demo-zoombar');
  if (!viewport || !zoom) return;
  let corner: IntersectionObserver | undefined;
  let button: Element | null = null;
  const measure = () => {
    corner?.disconnect();
    corner = undefined;
    if (!button) return;
    const top = zoom.offsetTop;
    const left = zoom.offsetLeft;
    const right = pane.clientWidth - left - zoom.offsetWidth;
    const bottom = pane.clientHeight - top - zoom.offsetHeight;
    corner = new IntersectionObserver(
      ([entry], observer) => {
        if (observer === corner) zoom.toggleAttribute('data-overlap', entry.isIntersecting);
      },
      { root: pane, rootMargin: `${-top}px ${-right}px ${-bottom}px ${-left}px` }
    );
    corner.observe(button);
  };
  // Watch only the viewport and the rail, never the pages that repaint on every edit.
  const children = new MutationObserver(() => sync());
  const sync = () => {
    children.disconnect();
    children.observe(viewport, { childList: true });
    const rail = viewport.querySelector(':scope > .docx-review');
    if (rail) children.observe(rail, { childList: true });
    const next = rail?.querySelector(':scope > .docx-review__add') ?? null;
    if (next === button) return;
    button = next;
    zoom.removeAttribute('data-overlap');
    measure();
  };
  const size = new ResizeObserver(measure);
  size.observe(pane);
  size.observe(zoom);
  sync();
  return () => {
    children.disconnect();
    size.disconnect();
    corner?.disconnect();
    corner = undefined;
    zoom.removeAttribute('data-overlap');
  };
}
