// The selection the browser cannot draw.
//
// A native selection is a run of characters, so it can highlight a text range and nothing
// else. A rectangle of table cells is not a run of characters — sweeping A1 to B2 selects four
// cells, and asking the DOM to show that would draw a band through every character between the
// first and the last instead.
//
// So it is painted, from the same records everything else is painted from. A pure sink like
// the page painter: geometry in, elements out, nothing measured back.

import type { SemanticLayout } from '../layout/semantic-records.ts';
import { REVIEW_AUTHOR_SLOTS, type ReviewAuthorInfo } from './revision-presentation.ts';

/** A rectangle in page-content coordinates, on a named page. */
export interface OverlayRect {
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /**
   * Class for THIS rectangle, overriding the layer's default.
   *
   * One layer draws bands that mean different things — every commented range, and the one the
   * caret is in — and splitting them into two layers would stack two absolutely positioned
   * sheets over the pages just to vary a colour.
   */
  readonly className?: string;
  /**
   * WHOSE band this is, as CSS hooks on the rectangle: `data-review-author`, `data-review-author-slot`, and
   * `--doc-review-author-current` set to the colour that author resolves to.
   *
   * The same three the review card carries, and deliberately so — a host restyling one
   * reviewer writes one selector that reaches both the card and the text it annotates. The
   * band's DEFAULT colour does not change with the author (every comment stays yellow);
   * this only makes the author reachable from CSS.
   *
   * The SAME resolved author `getReviewAuthors` hands back, rather than a shape of this
   * layer's own: one person is one object everywhere the review surface describes them.
   */
  readonly reviewAuthor?: ReviewAuthorInfo;
  /**
   * Background for the OPEN revision's band, from the author's declared
   * `activeBackground`. Applied inline, so it outranks the kind tokens in the
   * stylesheet, and the kind-coloured rule under the band is cleared with it.
   *
   * Set ONLY on an active revision band. A pending band keeps its transparent
   * default, and comment bands keep their yellow — this field carries no opinion
   * about either.
   */
  readonly activeBackground?: string;
}

/**
 * How the selection overlay draws its rectangles over the painted pages.
 *
 * `scale` and `pageOffsetX` must match what the page painter used, or the highlight lands beside
 * the content it describes rather than on it.
 */
export interface SelectionOverlayOptions {
  /** Points to CSS pixels. */
  readonly scale: number;
  /**
   * Per-page horizontal offset the page painter applied, by page index.
   *
   * A document whose pages differ in width centres each one individually, so a page is drawn
   * at an x its record does not carry. Without the same offset here a highlight would sit
   * beside the cells it describes.
   */
  readonly pageOffsetX?: ReadonlyMap<number, number>;
  /**
   * Class for each painted rectangle. Defaults to the cell-selection class, because a cell
   * rectangle was the only thing this layer drew when it was written.
   *
   * A retained TEXT range is drawn here too and must not look like selected cells — one is
   * "these cells are chosen", the other is "your selection is still here while you type in
   * this panel". Same geometry, different meaning, so the caller names the class.
   */
  readonly className?: string;
}

/** What a painted rect shows, so an identical rect in the next pass keeps its element. */
interface PaintedBand {
  readonly reviewKey: string | undefined;
  readonly className: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly author: string | undefined;
  readonly slot: number | undefined;
  readonly color: string | undefined;
  readonly background: string | undefined;
}

const paintedBands = new WeakMap<Node, PaintedBand>();

function bandSignature(band: PaintedBand): string {
  // Multiple lines of one range share a key. Match them in paint order, then
  // check their decoration before reusing them at new coordinates.
  if (band.reviewKey !== undefined) return band.reviewKey;
  return [
    band.className,
    band.left,
    band.top,
    band.width,
    band.height,
    band.author,
    band.slot,
    band.color,
    band.background,
  ].join('\u0001');
}

function sameDecoration(
  prior: PaintedBand,
  key: string | undefined,
  className: string,
  rect: OverlayRect
): boolean {
  const author = rect.reviewAuthor;
  return (
    prior.reviewKey === key &&
    prior.className === className &&
    prior.author === author?.author &&
    prior.slot === author?.slot &&
    prior.color === author?.color &&
    prior.background === rect.activeBackground
  );
}

function validBox(left: number, top: number, width: number, height: number): boolean {
  return (
    Number.isFinite(left) &&
    Number.isFinite(top) &&
    Number.isFinite(width) &&
    width >= 0 &&
    Number.isFinite(height) &&
    height >= 0
  );
}

/**
 * Many w:comment ranges (CT_Comment, ECMA-376 Part 1 §17.13.4.2) can cover
 * the same words. Move their existing elements with the line. An invalid CSS
 * value would leave a previous value in place, so rebuild in that case.
 */
function placeBand(
  node: ChildNode,
  prior: PaintedBand,
  left: number,
  top: number,
  width: number,
  height: number
): boolean {
  if (prior.left === left && prior.top === top && prior.width === width && prior.height === height)
    return true;
  if (
    prior.reviewKey === undefined ||
    !validBox(left, top, width, height) ||
    !validBox(prior.left, prior.top, prior.width, prior.height)
  )
    return false;
  // Only div elements created below have a painted band.
  const style = (node as HTMLElement).style;
  if (prior.left !== left) style.left = `${left}px`;
  if (prior.top !== top) style.top = `${top}px`;
  if (prior.width !== width) style.width = `${width}px`;
  if (prior.height !== height) style.height = `${height}px`;
  paintedBands.set(node, { ...prior, left, top, width, height });
  return true;
}

/**
 * Draw a set of rectangles over the pages.
 *
 * The layer is a SIBLING of the pages, never a child: the page painter sweeps anything it did
 * not paint out of its own subtree, and a stray child of a contenteditable is editable content
 * a keystroke could land in.
 */
export function paintSelectionOverlay(
  layer: HTMLElement,
  layout: SemanticLayout,
  rects: readonly OverlayRect[],
  options: SelectionOverlayOptions
): void {
  paintBands(layer, layout, rects, options, false);
}

/** @internal Keep the position of each review range independent of its changing geometry. */
export function paintReviewOverlay(
  layer: HTMLElement,
  layout: SemanticLayout,
  rects: readonly (OverlayRect & { readonly key: string })[],
  options: SelectionOverlayOptions
): void {
  paintBands(layer, layout, rects, options, true);
}

function paintBands(
  layer: HTMLElement,
  layout: SemanticLayout,
  rects: readonly (OverlayRect & { readonly key?: string })[],
  options: SelectionOverlayOptions,
  review: boolean
): void {
  const document = layer.ownerDocument;
  const scale = options.scale;
  // Compare the painted prefix in order. A keystroke often leaves every
  // w:commentRangeStart / w:commentRangeEnd band (CT_MarkupRange,
  // ECMA-376 Part 1 §§17.13.4.4, 17.13.4.3) unchanged. Compare the final
  // coordinates so changes to the page origin, centering or zoom still paint.
  let cursor = layer.firstChild;
  let available: Map<string, ChildNode[]> | undefined;
  const painted: ChildNode[] = [];
  for (const rect of rects) {
    const page = layout.pages[rect.pageIndex];
    if (!page) continue;
    const className = rect.className ?? options.className ?? 'docx-cell-selection-rect';
    // Page-content coordinates to the sheet space the layer is laid out in.
    const offsetX = options.pageOffsetX?.get(rect.pageIndex) ?? 0;
    const left = (page.contentBox.x + rect.x + offsetX) * scale;
    const top = (page.contentBox.y + rect.y) * scale;
    const width = rect.width * scale;
    const height = rect.height * scale;
    const author = rect.reviewAuthor;
    const reviewKey = review ? rect.key : undefined;
    if (!available && cursor) {
      const prior = paintedBands.get(cursor);
      if (
        prior &&
        sameDecoration(prior, reviewKey, className, rect) &&
        placeBand(cursor, prior, left, top, width, height)
      ) {
        cursor = cursor.nextSibling;
        continue;
      }
      // Match the remaining duplicates in their original order. The prefix
      // already consumed the first occurrence of each matching band.
      available = new Map();
      const stop = cursor.previousSibling;
      for (let child = layer.lastChild; child && child !== stop; child = child.previousSibling) {
        const previous = paintedBands.get(child);
        if (!previous) continue;
        const key = bandSignature(previous);
        const list = available.get(key);
        if (list) list.push(child);
        else available.set(key, [child]);
      }
    }
    const band = {
      reviewKey,
      className,
      left,
      top,
      width,
      height,
      author: author?.author,
      slot: author?.slot,
      color: author?.color,
      background: rect.activeBackground,
    };
    // All lines of a review range have the same decoration. If it changed,
    // a later line of the same range cannot use this element either.
    const reused = available?.get(bandSignature(band))?.pop();
    if (reused) {
      const prior = paintedBands.get(reused)!;
      if (
        sameDecoration(prior, reviewKey, className, rect) &&
        placeBand(reused, prior, left, top, width, height)
      ) {
        painted.push(reused);
        continue;
      }
    }
    const element = document.createElement('div');
    element.className = className;
    element.style.position = 'absolute';
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    // Author hooks, when the rect carries them. `setAttribute`/`dataset` with the raw value —
    // never interpolated into markup — because `w:author` is attacker-controlled; the colour
    // is engine-resolved or host-declared, and `setProperty` drops a value it cannot parse.
    if (author) {
      element.dataset.reviewAuthor = author.author;
      // WRAPPED to the ramp width, as the card and the painted span both wrap it. The roster
      // slot is a raw index, so the ninth author is slot 8 — writing that here made the band
      // say `8` while the card beside it said `0`, and a rule keyed on the slot covered one
      // of them.
      element.dataset.reviewAuthorSlot = String(author.slot % REVIEW_AUTHOR_SLOTS);
      element.style.setProperty('--doc-review-author-current', author.color);
    }
    // The author's own active background, when the caller resolved one. Inline, so it beats
    // the kind tokens — and the rule with it, for the reason the style field's own comment
    // gives. A host value, but through `style`, so an unparsable one is dropped silently.
    if (rect.activeBackground !== undefined) {
      element.style.backgroundColor = rect.activeBackground;
      element.style.boxShadow = 'none';
    }
    paintedBands.set(element, band);
    painted.push(element);
  }
  if (!cursor && !painted.length) return;
  // Remove old bands before inserting replacements. A change near the
  // start then leaves every later sibling attached and in place. Keep the
  // caller's order even when several bands overlap.
  const keep = new Set<Node>(painted);
  for (const element of painted) {
    while (cursor && !keep.has(cursor)) {
      const old = cursor;
      cursor = cursor.nextSibling;
      old.remove();
    }
    if (cursor === element) cursor = cursor.nextSibling;
    else layer.insertBefore(element, cursor);
  }
  while (cursor) {
    const old = cursor;
    cursor = cursor.nextSibling;
    old.remove();
  }
}
