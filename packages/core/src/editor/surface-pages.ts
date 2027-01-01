import { scrollBandIntoView, type ContentScrollOptions } from './surface-content-scroll.ts';
// Browser-only page viewport helpers. DOM-free document assembly lives in layout.

import {
  caretAt,
  createDocumentFurnitureSource,
  createDocumentNotesInput,
  createDocumentStyleDependencies,
  pagesToMaterialize,
  type CreateDocumentFurnitureSourceOptions,
  type CreateDocumentNotesInputOptions,
  type LayoutSession,
  type SemanticLayout,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import type { HeadlessDocumentView, OoxmlPart } from '@docx-editor.dev/core/store';
import type { RevisionAuthorFilter } from '../layout/revision-projection.ts';
import { retainedPaints, type RetainedPage } from '../output/semantic-paint-retained.ts';
import { hostWindowOf } from './host-realm.ts';

/** A separate layout pass can show the live page view, or use the printed pages for a save. */
export interface LayoutDocumentContext {
  readonly authorFilter?: RevisionAuthorFilter;
  readonly layoutSession: LayoutSession;
  readonly furnitureSource: ReturnType<typeof createFurnitureSource>;
  readonly body?: OoxmlPart;
  readonly live?: boolean;
}

export const createSurfaceStyleDeps = createDocumentStyleDependencies;

export function createFurnitureSource(
  options: Omit<CreateDocumentFurnitureSourceOptions, 'view'> & {
    readonly session: HeadlessDocumentView;
  }
) {
  const { session, ...rest } = options;
  return createDocumentFurnitureSource({ view: session, ...rest });
}

export function createNotesLayoutInput(
  options: Omit<CreateDocumentNotesInputOptions, 'view'> & {
    readonly session: HeadlessDocumentView;
  }
) {
  const { session, ...rest } = options;
  return createDocumentNotesInput({ view: session, ...rest });
}

export function surfaceScroller(container: HTMLElement): HTMLElement | null {
  return container.closest('.docx-editor__scroll-container') as HTMLElement | null;
}

// A positioned mount can sit below a stack of w:comment cards
// (CT_Comment, ECMA-376 Part 1 §17.13.4.2) or w:ins suggestions
// (CT_RunTrackChange, §17.13.5.18). Its offsetTop is relative to that
// mount. Use the same origin as viewportInLayout, even after the stack
// changes height. Hosts without layout boxes expose only offsetTop.
export function surfaceTopInScroller(container: HTMLElement, scroller: HTMLElement): number {
  // The surface usually sits directly in the scroller or in a positioned
  // mount. These offsets are already in scroll pixels, even in a scaled host.
  const mount = container.offsetParent;
  if (mount === scroller) return container.offsetTop;
  if (mount && 'offsetParent' in mount && mount.offsetParent === scroller) {
    return (
      (mount as HTMLElement).offsetTop + mount.clientTop + container.offsetTop - mount.scrollTop
    );
  }
  const box = container.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (!hasBoxes(box, view)) return container.offsetTop;
  // A static scroller may not be an offset parent. Rectangles include the
  // host transform, while scrollTop and the border use unscaled CSS pixels.
  const height = scroller.offsetHeight;
  const scale =
    height && view.height && Math.abs(view.height - height) > 0.5 ? view.height / height : 1;
  return (box.top - view.top) / scale - scroller.clientTop + scroller.scrollTop;
}

/** The scroller's horizontal scroll range, or Infinity when it reports none. */
function inlineScrollRange(scroller: HTMLElement): number {
  return Number.isFinite(scroller.scrollWidth)
    ? Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    : Number.POSITIVE_INFINITY;
}

/** A right-to-left scroller: `scrollLeft` runs from 0 at its right end to negative values. */
function scrollsFromRight(scroller: HTMLElement): boolean {
  return hostWindowOf(scroller).getComputedStyle(scroller).direction === 'rtl';
}

/**
 * How far the scroller is scrolled from its left end, whatever its direction. An `offsetLeft`
 * inside `.docx-content-mount`, which is positioned and starts at the scroller's left padding
 * in both directions, then means the same thing in both. An `offsetLeft` against the scroller
 * itself does not: a right-to-left scroller reports it from its right-end origin.
 */
export function inlineScrollOffset(scroller: HTMLElement): number {
  const range = inlineScrollRange(scroller);
  return scrollsFromRight(scroller) && Number.isFinite(range)
    ? scroller.scrollLeft + range
    : scroller.scrollLeft;
}

/** Scroll to `offset` from the left end, clamped to the scroll range, whatever the direction. */
export function setInlineScrollOffset(scroller: HTMLElement, offset: number): void {
  const range = inlineScrollRange(scroller);
  const clamped = Math.min(Math.max(0, offset), range);
  scroller.scrollLeft =
    scrollsFromRight(scroller) && Number.isFinite(range) ? clamped - range : clamped;
}

/** Whether layout gave the container and scroller real boxes (a test DOM gives none). */
function hasBoxes(box: DOMRect, view: DOMRect): boolean {
  return !!(box.width || view.width || box.height || view.height || box.top || view.top);
}

/** The viewport's horizontal centre, in layout points from the container's left edge. */
export function viewportCentreX(
  container: HTMLElement,
  scroller: HTMLElement,
  scale: number
): number {
  const half = scroller.clientWidth / 2;
  const box = container.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (!hasBoxes(box, view)) {
    return (inlineScrollOffset(scroller) - container.offsetLeft + half) / scale;
  }
  const left = view.left + scroller.clientLeft;
  return (left + half - box.left) / scale;
}

/**
 * Scroll sideways so the viewport's centre is `x` layout points from the container's left
 * edge, as `viewportCentreX` measured it before a rescale. Boxes, not `offsetLeft`, so the
 * padding around the content and the scroller's direction need no special case.
 */
export function centreViewportOn(
  container: HTMLElement,
  scroller: HTMLElement,
  x: number,
  scale: number
): void {
  const half = scroller.clientWidth / 2;
  const box = container.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (!hasBoxes(box, view)) {
    setInlineScrollOffset(scroller, x * scale + container.offsetLeft - half);
    return;
  }
  const left = view.left + scroller.clientLeft;
  const drift = box.left + x * scale - (left + half);
  setInlineScrollOffset(scroller, inlineScrollOffset(scroller) + drift);
}

/** The viewport centre in layout points, kept across a rescale (`restoreViewportCentre`). */
export interface ViewportCentreAnchor {
  readonly scroller: HTMLElement;
  readonly x: number;
  readonly y: number;
}

export function viewportCentreAnchor(
  container: HTMLElement,
  scale: number
): ViewportCentreAnchor | null {
  const scroller = surfaceScroller(container);
  return scroller
    ? {
        scroller,
        x: viewportCentreX(container, scroller, scale),
        y:
          (scroller.scrollTop -
            surfaceTopInScroller(container, scroller) +
            scroller.clientHeight / 2) /
          scale,
      }
    : null;
}

/** Put the anchored centre back in the middle of the viewport at `scale`, clamped to the range. */
export function restoreViewportCentre(
  container: HTMLElement,
  anchor: ViewportCentreAnchor,
  scale: number
): void {
  const { scroller } = anchor;
  const targetTop = Math.max(
    0,
    anchor.y * scale + surfaceTopInScroller(container, scroller) - scroller.clientHeight / 2
  );
  const maxTop = Number.isFinite(scroller.scrollHeight)
    ? Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    : null;
  centreViewportOn(container, scroller, anchor.x, scale);
  scroller.scrollTop = maxTop === null ? targetTop : Math.min(targetTop, maxTop);
}

/**
 * Scroll the host's scroller back to the document start. A NEW document opens at its first
 * page: the scroller survives the remount, so the previous document's offset would otherwise
 * carry over, and a reader ten pages into one file opened the next file ten pages in.
 */
export function scrollToDocumentStart(container: HTMLElement): void {
  const scroller = surfaceScroller(container);
  if (!scroller) return;
  scroller.scrollTop = 0;
  scroller.scrollLeft = 0;
}

export function viewportInLayout(
  container: HTMLElement,
  scroller: HTMLElement,
  scale: number
): { top: number; height: number } {
  const topPx = scroller.scrollTop - surfaceTopInScroller(container, scroller);
  return { top: topPx / scale, height: scroller.clientHeight / scale };
}

export function viewportPage(
  container: HTMLElement,
  layout: SemanticLayout,
  scale: number
): number | null {
  const scroller = surfaceScroller(container);
  if (!scroller || scroller.clientHeight <= 0 || layout.pages.length === 0 || scale <= 0) {
    return null;
  }
  const viewport = viewportInLayout(container, scroller, scale);
  const centerY = viewport.top + viewport.height / 2;
  for (const page of layout.pages) {
    if (centerY < page.box.y + page.box.height) return page.index + 1;
  }
  return layout.pages.length;
}

export function visiblePageSet(
  container: HTMLElement,
  layout: SemanticLayout,
  /** Null for the viewport alone, without the pages the selection's ends pin. */
  selection: SemanticSelection | null,
  scale: number
): ReadonlySet<number> | undefined {
  const scroller = surfaceScroller(container);
  if (!scroller || scroller.clientHeight === 0) return undefined;
  const viewport = viewportInLayout(container, scroller, scale);
  const pinned: number[] = [];
  for (const position of selection ? [selection.anchor, selection.head] : []) {
    const caret = caretAt(layout, position);
    if (caret) pinned.push(caret.pageIndex);
  }
  return pagesToMaterialize({ layout, viewport, overscanPages: 1, pinnedPages: pinned });
}

export function equalPageSets(
  left: ReadonlySet<number> | undefined,
  right: ReadonlySet<number> | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const index of left) if (!right.has(index)) return false;
  return true;
}

export interface SurfaceExtent {
  readonly width: number;
  readonly height: number;
  readonly pageOffsetX: ReadonlyMap<number, number>;
}

export function surfaceExtent(
  layout: SemanticLayout,
  materialize: ReadonlySet<number> | undefined
): SurfaceExtent {
  const last = layout.pages[layout.pages.length - 1];
  const height = last ? last.box.y + last.box.height : 0;
  let width = 0;
  let firstWidth: number | undefined;
  let mixed = false;
  for (const page of layout.pages) {
    if (materialize && !materialize.has(page.index)) continue;
    firstWidth ??= page.box.width;
    mixed ||= firstWidth !== page.box.width;
    width = Math.max(width, page.box.x + page.box.width);
  }
  const pageOffsetX = new Map<number, number>();
  if (mixed) {
    for (const page of layout.pages) {
      pageOffsetX.set(page.index, (width - page.box.width) / 2 - page.box.x);
    }
  }
  return { width, height, pageOffsetX };
}

export function equalSurfaceExtents(left: SurfaceExtent, right: SurfaceExtent): boolean {
  if (
    left.width !== right.width ||
    left.height !== right.height ||
    left.pageOffsetX.size !== right.pageOffsetX.size
  ) {
    return false;
  }
  for (const [index, offset] of left.pageOffsetX) {
    if (right.pageOffsetX.get(index) !== offset) return false;
  }
  return true;
}

// A uniform page width needs no overrides unless the previous paint centered mixed widths.
const centeredLayers = new WeakSet<HTMLElement>();
// Mixed w:pgSz widths (CT_PageSz, ECMA-376 Part 1 §17.6.13) can centre
// hundreds of sheets. A replacement frame gets a fresh retained entry.
const appliedLeft = new WeakMap<RetainedPage, number>();

/**
 * Place each built page horizontally inside the extent.
 *
 * The painter reconciles page children in record order, including virtual shells, so indexing
 * that retained list is O(1); a selector here used to make one DOM query for every page on
 * every keystroke (hundreds of queries in a long document).
 */
export function applyPageOffsets(
  pagesLayer: HTMLElement,
  layout: SemanticLayout,
  extent: SurfaceExtent,
  scale: number
): void {
  if (extent.pageOffsetX.size) centeredLayers.add(pagesLayer);
  else if (!centeredLayers.delete(pagesLayer)) return;
  const paint = retainedPaints.get(pagesLayer);
  const frames = paint?.records === layout.pages && paint.visible ? paint.pages : undefined;
  for (const page of layout.pages) {
    const offsetX = extent.pageOffsetX.get(page.index) ?? 0;
    const left = (page.box.x + offsetX) * scale;
    const frame = frames?.[page.index];
    if (frame?.record === page && appliedLeft.get(frame) === left) continue;
    const element = pagesLayer.children.item(page.index) as HTMLElement | null;
    if (element?.dataset.pageIndex !== String(page.index)) continue;
    if (element.style.left !== `${left}px`) element.style.left = `${left}px`;
    if (frame?.element === element) appliedLeft.set(frame, left);
  }
}

/** A repaint at a new scale preserves the centre of the scroller and the IME anchor. */
export function createScaleChange(host: {
  container(): HTMLElement;
  scale(): number;
  apply(scale: number): void;
  owedAnchor(): ReturnType<typeof viewportCentreAnchor>;
  hold(anchor: ReturnType<typeof viewportCentreAnchor>): boolean;
  flushLayout(): void;
  render(notify?: boolean): void;
  rematerialize(): void;
}) {
  const { flushLayout, render, rematerialize } = host;
  return (nextScale: number) => {
    if (!(nextScale > 0) || !Number.isFinite(nextScale)) return false;
    const scale = host.scale();
    if (nextScale === scale) return true;

    // A REPAINT, NOT A RELAYOUT. Layout is in points and every measurer measures at one
    // scale whatever the zoom (`MEASUREMENT_SCALE`, or a host measurer that answers in
    // points), so the layout in hand is the layout at the new scale too. Only the painted
    // pages, which multiply by `scale`, change. Re-running layout here made every zoom step
    // a full pass over the document. TOTAL by construction: a zoom click gets an answer,
    // never an exception. The anchor read and the paint are inside the guard, and the
    // rollback carries its own.
    try {
      // Land an owed layout pass first, so the paint below shows the current revision and
      // the anchor reads current geometry. Buffered typing stays buffered: it lands on its
      // own timer and repaints, at the new scale, as it did before.
      flushLayout();
      // Preserve the viewport centre in layout coordinates across the repaint.
      const anchor = host.owedAnchor() ?? viewportCentreAnchor(host.container(), scale);
      host.apply(nextScale);
      // An input method is composing into the painted page: every page rebuilds at a new
      // scale, which would replace its nodes. The paint waits for `compositionend`, as a
      // collaborator's layout does (see `render`), and restores the centre then.
      if (host.hold(anchor)) return true;
      render();
      if (anchor) {
        restoreViewportCentre(host.container(), anchor, nextScale);
        // The paint above chose its pages for the scroll offset the viewport had BEFORE the
        // restore. Building the destination band here keeps the zoom to one turn; leaving it
        // to the scroll listener showed the user shells for a frame.
        rematerialize();
      }
      return true;
    } catch {
      host.apply(scale);
      // NESTED, because the rollback paints too: whatever failed the rescale can fail the
      // recovery, and the caller still has to be told "no". The previous paint stands, and
      // the next commit or scroll repaints it.
      try {
        render(false);
      } catch {
        /* nothing left to try; the answer below is the whole contract */
      }
      return false;
    }
  };
}
/**
 * Scroll the surface's container so a band of CONTENT space is in view.
 *
 * Layout coordinates, scaled here — never element measurement. The page a reveal is
 * asked for is usually one that has not been materialized yet, so it has no element to
 * read a position from; the records always know where it is.
 */
export function scrollSurfaceToContentY(
  container: HTMLElement,
  scale: number,
  payOwedPaint: () => void,
  rematerialize: () => void,
  contentY: number,
  contentHeight: number,
  options?: ContentScrollOptions
): boolean {
  const scroller = surfaceScroller(container);
  if (!scroller || scroller.clientHeight === 0) return false;
  payOwedPaint();
  const top = contentY * scale + surfaceTopInScroller(container, scroller);
  if (!scrollBandIntoView(scroller, top, contentHeight * scale, options)) return true;
  // Materialization follows the scroller, and a programmatic scroll fires `scroll`
  // asynchronously — repaint now so the revealed page is BUILT rather than a blank
  // sheet the caller has to scroll again to fill.
  rematerialize();
  return true;
}
