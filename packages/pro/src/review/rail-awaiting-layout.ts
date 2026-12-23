/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Both adapters wait for the editor to place the text of trailing review cards during opening.
// The active card stays visible.

import { hostWindowOf } from '@docx-editor.dev/core/editor';

/**
 * The engine marks the surface's host element with this attribute while a mounted open lays
 * out its remaining pages in background tasks. The core stylesheet keys on it too.
 */
const OPENING_LAYOUT_ATTRIBUTE = 'data-docx-opening-preview';

/** A root card in document order. `anchorY` is null before placement. */
export interface AwaitingLayoutEntry {
  readonly key: string;
  readonly anchorY: number | null;
  readonly isActive?: boolean;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The keys of the cards to hold back while the editor opens a document over several tasks.
 *
 * The open lays out pages in document order. A run of unplaced cards after the last placed
 * card is text on pages the open has not published yet, for example a comment (comment,
 * CT_Comment, ECMA-376 Part 1, 17.13.4.2) or an insertion (ins, CT_RunTrackChange, 17.13.5.18)
 * in a long table (tbl, CT_Tbl, 17.4.37). The column put those cards one under the other at
 * the top of the first page. They return with their anchors when their pages are laid out.
 *
 * An unplaced card before a placed card keeps its slot: its text has been laid out, so it has
 * no range to show. The active card also stays, so a reader keeps the card they opened. After
 * the open, no card is held back.
 *
 * Reads only the trailing run of the root list, from its end.
 */
export function cardsAwaitingLayout(
  roots: readonly AwaitingLayoutEntry[],
  opening: boolean
): ReadonlySet<string> {
  if (!opening) return NONE;
  let start = roots.length;
  while (start > 0 && roots[start - 1]!.anchorY === null) start -= 1;
  if (start === roots.length) return NONE;
  const keys = new Set<string>();
  for (let index = start; index < roots.length; index += 1) {
    const entry = roots[index]!;
    if (!entry.isActive) keys.add(entry.key);
  }
  return keys.size === 0 ? NONE : keys;
}

/** The roots without the held-back cards. The same array when none is held back. */
export function withoutAwaitingLayout<Entry extends AwaitingLayoutEntry>(
  roots: readonly Entry[],
  awaiting: ReadonlySet<string>
): readonly Entry[] {
  return awaiting.size === 0 ? roots : roots.filter((entry) => !awaiting.has(entry.key));
}

/** A positioned ancestor can belong to several editors. A hidden rail has no offset parent. */
export function openingScroller(rail: HTMLElement | null): HTMLElement | null {
  return (
    rail?.closest<HTMLElement>('.docx-editor__scroll-container') ??
    (rail?.offsetParent as HTMLElement | null | undefined) ??
    null
  );
}

/**
 * Report to `onChange` whether a surface inside `scroller` still lays out the pages of its
 * open: once now, then when the engine sets or removes its opening mark. `snapshot().isOpening`
 * ends at the mount, before the background tasks lay out the later pages. Observes only that
 * attribute. Answers the stop function.
 */
export function observeOpeningLayout(
  scroller: HTMLElement,
  onChange: (opening: boolean) => void
): () => void {
  const read = () => scroller.querySelector(`[${OPENING_LAYOUT_ATTRIBUTE}]`) !== null;
  let last = read();
  onChange(last);
  const observer = new (hostWindowOf(scroller).MutationObserver)(() => {
    const next = read();
    if (next === last) return;
    last = next;
    onChange(next);
  });
  observer.observe(scroller, {
    subtree: true,
    attributes: true,
    attributeFilter: [OPENING_LAYOUT_ATTRIBUTE],
  });
  return () => observer.disconnect();
}
