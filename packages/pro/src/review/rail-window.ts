/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The part of the scroller the review rail renders cards for. Shared by the React and Vue rails
// (`useRailWindow` in each adapter), which only decide when to observe.

import { hostWindowOf } from '@docx-editor.dev/core/editor';
import { reviewSpacerHeight } from './rail-overflow.ts';
import { revealFocusedReviewField } from './review-field-focus.ts';

/**
 * How far outside the visible scroll window a card still mounts, in pixels.
 *
 * Enough that a normal scroll or a pane toggle never shows an empty gutter, small enough
 * that a document with two hundred comments mounts a handful of cards rather than all of
 * them. Rendering every card was the toggle's lag: two hundred cards' worth of DOM, plus a
 * `top` transition on each, in one frame.
 */
export const RAIL_OVERSCAN = 600;

/**
 * The grid the band's edges sit on, in pixels. The band moves only when the scroll position
 * crosses a grid line, so a scroll frame inside one step reports nothing and the rail does not
 * render for it.
 */
export const RAIL_BAND_STEP = RAIL_OVERSCAN / 2;

/** A band of the scroller, in the rail's own coordinates. Cards outside it do not render. */
export interface RailWindow {
  readonly top: number;
  readonly bottom: number;
}

/** Convert the visible band to the same scroll coordinates as the card positions. */
export function cardWindowOf(
  band: RailWindow | null,
  heights: ReadonlyMap<string, number>,
  spacerHeight = 0
) {
  return band && { top: band.top + spacerHeight, bottom: band.bottom + spacerHeight, heights };
}

/**
 * The band before the rail has measured its scroller: empty, so no positioned card renders.
 * A null band renders every card, which a rail mounting beside thousands of changes would
 * build, measure and drop again.
 */
export const UNMEASURED_RAIL_WINDOW: RailWindow = Object.freeze({
  top: Number.POSITIVE_INFINITY,
  bottom: Number.NEGATIVE_INFINITY,
});

/**
 * The band for a scroll position: the visible part, widened by at least {@link RAIL_OVERSCAN}
 * above and below, with each edge moved outwards to the next {@link RAIL_BAND_STEP} line. It
 * always holds the unstepped band, so a card mounts no later and unmounts no earlier.
 */
export function steppedRailWindow(scrollTop: number, clientHeight: number): RailWindow {
  return {
    top: Math.floor((scrollTop - RAIL_OVERSCAN) / RAIL_BAND_STEP) * RAIL_BAND_STEP,
    bottom: Math.ceil((scrollTop + clientHeight + RAIL_OVERSCAN) / RAIL_BAND_STEP) * RAIL_BAND_STEP,
  };
}

/**
 * Whether the rail needs the unstepped band. The compact rail floats one card for the active
 * item, and an active item without a placement takes the top of the visible band, so that
 * card follows each scroll frame. Every other rail takes the stepped band.
 */
export function railWindowFollowsScroll(
  compact: boolean,
  roots: readonly { readonly key: string; readonly anchorY: number | null }[],
  activeKey: string | null
): boolean {
  return (
    compact &&
    activeKey !== null &&
    roots.some((entry) => entry.key === activeKey && entry.anchorY === null)
  );
}

/** Options for {@link observeRailWindow}. */
export interface ObserveRailWindowOptions {
  /**
   * Report the unstepped band, which follows each scroll frame. For a caller that places an
   * element from the band's own edge. Default: `false`.
   */
  readonly exact?: boolean;
}

/**
 * Report the visible band of `scroller` to `onBand`: once now, then after each scroll or
 * resize, coalesced into a frame, and only when it changed. The band is stepped (see
 * {@link steppedRailWindow}) unless `options.exact` asks for the unstepped one. The handler
 * runs on every wheel tick and records two numbers; it reads them in the scroll event, while
 * layout is clean, because by the frame the editor has built the pages scrolled into view and
 * reading there forced a layout of the document. While the reader scrolls, `rail` carries
 * `data-scrolling`, which suppresses the cards' `top` transition. Answers the stop function.
 */
export function observeRailWindow(
  rail: HTMLElement,
  scroller: HTMLElement,
  onBand: (band: RailWindow) => void,
  options: ObserveRailWindowOptions = {}
): () => void {
  const view = hostWindowOf(scroller);
  const read = (): RailWindow =>
    options.exact
      ? {
          top: scroller.scrollTop - RAIL_OVERSCAN,
          bottom: scroller.scrollTop + scroller.clientHeight + RAIL_OVERSCAN,
        }
      : // Pinning a suggestion (ins, CT_RunTrackChange, ECMA-376 Part 1,
        // 17.13.5.18) can push earlier cards above the first page. The spacer
        // moves the scroll position by the same amount. Keep the same slots
        // mounted while the rail and its scroll listener catch up.
        steppedRailWindow(scroller.scrollTop - reviewSpacerHeight(scroller), scroller.clientHeight);
  let last: RailWindow | null = null;
  let pending: RailWindow | null = null;
  let frame = 0;
  const sync = (): void => {
    frame = 0;
    const next = pending ?? read();
    pending = null;
    if (last && last.top === next.top && last.bottom === next.bottom) return;
    last = next;
    onBand(next);
  };
  let settle = 0;
  const refresh = (): void => {
    pending = read();
    if (frame === 0) frame = view.requestAnimationFrame(sync);
  };
  const onScroll = (): void => {
    refresh();
    rail.setAttribute('data-scrolling', '');
    view.clearTimeout(settle);
    settle = view.setTimeout(() => rail.removeAttribute('data-scrolling'), 150);
  };
  sync();
  scroller.addEventListener('scroll', onScroll, { passive: true });
  // At scrollTop zero the spacer can change without a scroll event.
  const spacer = new view.MutationObserver(refresh);
  spacer.observe(scroller, { attributes: true, attributeFilter: ['data-review-overflow'] });
  const observer = new view.ResizeObserver(() => {
    onScroll();
    // Resizing can put a focused field below the viewport. Never pull the
    // reader back to that field when they scroll the document themselves.
    revealFocusedReviewField(rail);
  });
  observer.observe(scroller);
  return () => {
    if (frame !== 0) view.cancelAnimationFrame(frame);
    view.clearTimeout(settle);
    scroller.removeEventListener('scroll', onScroll);
    spacer.disconnect();
    observer.disconnect();
  };
}

/**
 * A long comment (comment, CT_Comment, ECMA-376 Part 1, 17.13.4.2) can be
 * taller than the overscan. Keep its slot while any of it intersects the band.
 * Without it the scroll height can shrink and bring the slot back in a loop.
 */
export function cardInRailWindow(
  band: (RailWindow & { readonly heights?: ReadonlyMap<string, number> }) | null | undefined,
  top: number | null,
  key: string
): boolean {
  if (top === null || !band) return true;
  return top <= band.bottom && (top >= band.top || top + (band.heights?.get(key) ?? 0) >= band.top);
}
