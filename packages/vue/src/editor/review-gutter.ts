import { ref, shallowRef, watch, type ShallowRef } from 'vue';
import type { EditorSnapshot, PageSetup } from '@docx-editor.dev/core/contracts/editor';
import {
  REVIEW_MARKERS_GUTTER_PX,
  reviewPaneEntitledZoom,
  hostDirectionOf,
  hostWindowOf,
  observeHostDirection,
} from '@docx-editor.dev/core/editor';
import { twipsToPixels } from '../lib/units';
import { claimsReviewGutter, useReviewRailRegistry } from './context';
import { useEditorState } from './useEditorState';
import {
  useNavigationReservation,
  useNavigationViewportElement,
} from './navigation/navigation-layout';
import { scopeDispose } from './scope-dispose';
import { useChromeDir } from '../i18n';

/** Full reservation for the card column and page-edge gap. @public */
export const REVIEW_PANE_GUTTER = 316;

/** Reservation for markers and the add-comment button. @public */
export const REVIEW_MARKERS_GUTTER = REVIEW_MARKERS_GUTTER_PX;

// The column is either fully reserved or not at all. Not affordable, `overflow: 'float'`
// mirrors the marker strip onto both edges so the page centres; `overflow: 'scroll'`
// keeps the full column and the page's start clearance, the page keeps one size whether
// the pane is open or closed, and the viewport scrolls sideways.
// A closed pane reserves the mirrored strip either way. The React twin documents the rule.

/** Page-edge clearance required before the full column stands. @public */
export const REVIEW_GUTTER_PAGE_CLEARANCE = 24;

/** Scroll-container reservations on each inline edge. @public */
export interface ReviewGutter {
  readonly inlineStart: number;
  readonly inlineEnd: number;
}

const FULL_COLUMN: ReviewGutter = { inlineStart: 0, inlineEnd: REVIEW_PANE_GUTTER };
const BALANCED_STRIP: ReviewGutter = {
  inlineStart: REVIEW_MARKERS_GUTTER,
  inlineEnd: REVIEW_MARKERS_GUTTER,
};
const NO_GUTTER: ReviewGutter = { inlineStart: 0, inlineEnd: 0 };

/**
 * `overflow: 'scroll'` when the column does not fit: the full column at the end, and the
 * page's clearance at the start, so the sheet does not sit flush against the viewport edge
 * while the viewport scrolls sideways to the cards.
 */
const SCROLLING_COLUMN: ReviewGutter = {
  inlineStart: REVIEW_GUTTER_PAGE_CLEARANCE,
  inlineEnd: REVIEW_PANE_GUTTER,
};

/**
 * Whether the gutter is the `overflow: 'scroll'` column that did not fit: the full column
 * stands at the end, but the viewport scrolls sideways to reach it, so only the marker strip
 * is on screen beside the page.
 */
export function reviewGutterScrolls(gutter: ReviewGutter): boolean {
  return (
    gutter.inlineStart === SCROLLING_COLUMN.inlineStart &&
    gutter.inlineEnd === SCROLLING_COLUMN.inlineEnd
  );
}

/**
 * The part of the measured inline-end padding that is on screen. Under a scrolling column
 * the cards sit past the visible edge, so only the marker strip takes room beside the page.
 */
export function visibleInlineEndReservation(gutter: ReviewGutter, measured: number): number {
  if (!reviewGutterScrolls(gutter)) return measured;
  return Math.max(0, measured - (REVIEW_PANE_GUTTER - REVIEW_MARKERS_GUTTER));
}

/**
 * The side of the page the review column takes. It follows the interface: a right-to-left
 * interface reads the page from the right, so its comments sit on the left. The scroll
 * container keeps a left-to-right base for its scroll offsets, so the side is physical.
 */
export type ReviewColumnSide = 'left' | 'right';

/**
 * The side the review column takes, read during render: the left when the interface reads
 * right to left. The direction a `LocaleProvider` decides comes first; without one, the
 * `dir` attribute nearest the viewport decides, as it does for the toolbar.
 */
export function useReviewColumnSide(): () => ReviewColumnSide {
  const chrome = useChromeDir();
  const viewport = useNavigationViewportElement();
  const host = shallowRef<'ltr' | 'rtl'>('ltr');
  const stop = watch(
    [viewport, chrome],
    ([element, decided], _previous, onCleanup) => {
      const around = element?.parentElement;
      // A provider's decision wins, so the host needs no watching then.
      if (decided || !around) return;
      // `dir` attributes, not the computed style: see the React twin.
      const read = () => {
        host.value = hostDirectionOf(around);
      };
      read();
      onCleanup(observeHostDirection(around, read));
    },
    { immediate: true, flush: 'post' }
  );
  scopeDispose(stop);
  return () => ((chrome.value ?? host.value) === 'rtl' ? 'left' : 'right');
}

/** The physical paddings for `gutter` with the column on `side`. */
export function physicalReviewGutter(
  gutter: ReviewGutter,
  side: ReviewColumnSide
): { readonly left: number; readonly right: number } {
  return side === 'left'
    ? { left: gutter.inlineEnd, right: gutter.inlineStart }
    : { left: gutter.inlineStart, right: gutter.inlineEnd };
}

/** Inputs for {@link reviewGutter}. @public */
export interface ReviewGutterInput {
  readonly open: boolean;
  readonly viewportWidth: number;
  readonly pageWidthPx: number;
  readonly inlineStartReservation?: number;
  readonly docked?: boolean;
  /** `overflow: 'scroll'`: the full column stands even when it does not fit. */
  readonly scroll?: boolean;
}

/** Returns the inline-edge reservations for the current rail geometry. @public */
export function reviewGutter({
  open,
  viewportWidth,
  pageWidthPx,
  inlineStartReservation = 0,
  docked = false,
  scroll = false,
}: ReviewGutterInput): ReviewGutter {
  if (!open) return BALANCED_STRIP;
  if (docked) return FULL_COLUMN;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return FULL_COLUMN;
  if (!Number.isFinite(pageWidthPx) || pageWidthPx <= 0) return FULL_COLUMN;
  const start =
    Number.isFinite(inlineStartReservation) && inlineStartReservation > 0
      ? inlineStartReservation
      : 0;
  const leftover = viewportWidth - start - pageWidthPx - 2 * REVIEW_GUTTER_PAGE_CLEARANCE;
  if (leftover >= REVIEW_PANE_GUTTER) return FULL_COLUMN;
  return scroll ? SCROLLING_COLUMN : BALANCED_STRIP;
}

interface GutterGeometry {
  readonly pageSetup: PageSetup | null;
  readonly reviewPaneOpen: boolean;
  readonly entitledZoom: number | null;
  readonly scroll: boolean;
}

const selectGutterGeometry = (snapshot: EditorSnapshot): GutterGeometry => {
  const mode = snapshot.zoomMode;
  return {
    pageSetup: snapshot.pageSetup ?? null,
    reviewPaneOpen: snapshot.reviewPaneOpen ?? true,
    entitledZoom: reviewPaneEntitledZoom(mode, snapshot.zoom, snapshot.reviewPane.overflow),
    scroll: snapshot.reviewPane.overflow === 'scroll',
  };
};

const sameGutterGeometry = (a: GutterGeometry, b: GutterGeometry) =>
  a.reviewPaneOpen === b.reviewPaneOpen &&
  a.scroll === b.scroll &&
  a.entitledZoom === b.entitledZoom &&
  a.pageSetup?.pageWidthTwips === b.pageSetup?.pageWidthTwips;

/** Returns the registered viewport width and updates after resize. @public */
export function useViewportClientWidth(): ShallowRef<number | null> {
  const viewport = useNavigationViewportElement();
  const width = shallowRef<number | null>(null);
  const stop = watch(
    viewport,
    (element, _, onCleanup) => {
      if (!element) {
        width.value = null;
        return;
      }
      const sync = () => {
        width.value = element.clientWidth;
      };
      sync();
      const win = hostWindowOf(element);
      if (typeof win.ResizeObserver === 'undefined') return;
      const observer = new win.ResizeObserver(sync);
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    },
    { immediate: true, flush: 'post' }
  );
  scopeDispose(stop);
  return width;
}

/** Returns the live review-rail reservation for the viewport and rulers. @public */
export function useReviewGutter(): ShallowRef<ReviewGutter> {
  const rail = useReviewRailRegistry();
  const geometry = useEditorState(selectGutterGeometry, sameGutterGeometry);
  const viewport = useNavigationViewportElement();
  const navigationReservation = useNavigationReservation();
  const lastPageWidthTwips = ref<number | null>(null);
  const gutter = shallowRef<ReviewGutter>(NO_GUTTER);

  const stop = watch(
    [rail, geometry, viewport, navigationReservation],
    ([registry, current, element, startReservation], _, onCleanup) => {
      if (current.pageSetup) lastPageWidthTwips.value = current.pageSetup.pageWidthTwips;
      const compute = (): ReviewGutter => {
        if (!claimsReviewGutter(registry)) return NO_GUTTER;
        const pageWidthTwips = current.pageSetup?.pageWidthTwips ?? lastPageWidthTwips.value;
        return reviewGutter({
          open: current.reviewPaneOpen,
          viewportWidth: element?.clientWidth ?? 0,
          pageWidthPx:
            pageWidthTwips === null || current.entitledZoom === null
              ? 0
              : twipsToPixels(pageWidthTwips) * current.entitledZoom,
          inlineStartReservation: startReservation,
          docked: current.entitledZoom === null,
          scroll: current.scroll,
        });
      };
      const sync = () => {
        const next = compute();
        if (next !== gutter.value) gutter.value = next;
      };
      sync();
      if (!element) return;
      const win = hostWindowOf(element);
      if (typeof win.ResizeObserver === 'undefined') return;
      // The gutter changes the padding of the very viewport we observe.
      // Finish delivering this resize before switching between rail widths.
      let frame = 0;
      const observer = new win.ResizeObserver(() => {
        if (!frame)
          frame = win.requestAnimationFrame(() => {
            frame = 0;
            sync();
          });
      });
      observer.observe(element);
      onCleanup(() => {
        observer.disconnect();
        if (frame) win.cancelAnimationFrame(frame);
      });
    },
    { immediate: true, flush: 'post' }
  );
  scopeDispose(stop);
  return gutter;
}
