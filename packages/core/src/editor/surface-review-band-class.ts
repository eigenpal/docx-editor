// The review bands the surface paints over commented and changed text: which ranges are
// measured, which item each measured band belongs to, and the class it paints in (comment,
// custom node, or revision, faint until its card is the active one). Pure, so the surface and
// its tests share one rule.
//
// The queue of a long document holds thousands of items while the visible pages show a few.
// Nothing here builds a key for an item that has no range on those pages.

import {
  reviewItemKey,
  type KeyedRange,
  type SemanticLayout,
  type TextMeasurer,
  type ReviewItem,
  type ReviewRevisionKind,
} from '@docx-editor.dev/core/layout';
import {
  indexReviewEndpoints,
  reviewRangeIndex,
  parseReviewItemKey,
} from '../store/store/review-items.ts';
import type { OverlayRect } from '@docx-editor.dev/core/output';
import type { ReviewAuthorInfo } from '../output/revision-presentation.ts';
import {
  measureKeyedRanges,
  rangesOnPages,
  type ParagraphRanges,
} from '../layout/selection-rects.ts';
import { xmlCommentRange } from '../layout/xml-comment-bands.ts';
import { pageNamedParagraphs } from '../layout/story-fragments.ts';
import { keyedRangeRectsWithTextboxes, textboxOnlyPage } from './textbox-presence-layout.ts';
import { reviewItemAuthor } from './surface-review-authors.ts';

/** Separates a decision's key from its per-range index. A NUL cannot occur in either. */
export const RANGE_SUFFIX = '\u0000range\u0000';

/** The class a band draws in, or null when this range should not be drawn at all. */
export function bandClassFor(
  key: string,
  activeKeys: ReadonlySet<string>,
  byKey: ReadonlyMap<string, ReviewItem>,
  decision = decisionOf(key)
): string | null {
  // A revision's key is suffixed per range when one decision covers several sites, so the
  // active test compares the DECISION, not the site. Split on NUL, which an author name
  // cannot contain — `#` can, and an author called `A#b` never saw their band light up.
  const isActive = activeKeys.has(decision);
  if (key.startsWith('comment-')) {
    const item = byKey.get(decision);
    const resolved = item?.kind === 'comment' && item.resolved;
    if (resolved && !isActive) return null;
    return isActive
      ? `docx-comment-band docx-comment-band--active${resolved ? ' docx-comment-band--resolved-active' : ''}`
      : 'docx-comment-band';
  }
  // A custom node's band only while its card is open: the chip tint already marks the
  // node persistently, and the comment band is the right weight for "this is the one".
  if (key.startsWith('custom-')) {
    return isActive ? 'docx-comment-band docx-comment-band--active' : null;
  }
  const item = byKey.get(decision);
  if (!item || item.kind !== 'revision') return null;
  // In the revision's OWN colour — green for text arriving, red for text leaving — so the
  // band never contradicts the decoration beneath it. A REPLACEMENT is one decision in two
  // colours: its leading ranges are the struck half, the rest is what took their place, and
  // painting the pair one neutral grey said "something changed here" about an edit whose
  // two halves the page is already colouring.
  const kindOf = (revisionKind: ReviewRevisionKind): 'delete' | 'insert' | 'other' => {
    if (revisionKind === 'delete' || revisionKind === 'moveFrom') return 'delete';
    if (revisionKind === 'insert' || revisionKind === 'moveTo') return 'insert';
    if (revisionKind === 'replace' && item.replacedRangeCount !== undefined) {
      const index = key === decision ? 0 : Number(key.slice(decision.length + RANGE_SUFFIX.length));
      return index < item.replacedRangeCount ? 'delete' : 'insert';
    }
    return 'other';
  };
  const kind = kindOf(item.revisionKind);
  // Every pending change carries a band, faint until it is the open one. A tracked page
  // with no tint at all made "which of these is selected" a question about a 1px margin
  // bar; a page where only the active one tints made the others look resolved.
  return `docx-revision-band docx-revision-band--${kind}${isActive ? ' docx-revision-band--active' : ''}`;
}

// A w:commentRangeStart / w:commentRangeEnd pair (CT_MarkupRange,
// ECMA-376 Part 1 §§17.13.4.4, 17.13.4.3) can reach the screen with
// both endpoints off it. Use the index only for paragraph-local ranges.
function visibleSlots(
  items: readonly ReviewItem[],
  onScreen: (from: string, to: string) => boolean
) {
  const index = reviewRangeIndex(items);
  if (!index || index.crossesParagraphs || index.endpoints.size >= items.length) return;
  const slots: number[] = [];
  let ordered = true;
  for (const [paragraph, entries] of index.endpoints) {
    if (!onScreen(paragraph, paragraph)) continue;
    if (slots.length + entries.length > items.length / 2) return;
    // Each paragraph lists its own slots once and in queue order.
    if (slots.length && slots[slots.length - 1]! >= entries[0]!) ordered = false;
    for (const i of entries) slots.push(i);
  }
  // An item can cover several paragraphs. Keep the queue's original order.
  return ordered ? slots : Array.from(new Set(slots)).sort((a, b) => a - b);
}

/**
 * The ranges to measure for bands: every range of every item that can show on the pages.
 *
 * `onScreen` answers for a range's two paragraphs. It is only a filter in front of measuring,
 * so a false keep costs one measurement. A revision is measured in the same pass as a comment
 * and painted only while it is active: tracked text already carries its own decoration. A
 * custom node takes the same treatment.
 *
 * A decision that covers several sites gets one key for each range, the item key followed by
 * the range index. The key is built for the first range that passes the filter, and not at
 * all for an item with none.
 */
export function bandRanges(
  items: readonly ReviewItem[],
  onScreen: (fromParagraphId: string, toParagraphId: string) => boolean,
  showXmlTags = false
): KeyedRange[] {
  const ranges: KeyedRange[] = [];
  const slots = visibleSlots(items, onScreen);
  const count = slots?.length ?? items.length;
  for (let at = 0; at < count; at++) {
    const item = items[slots ? slots[at]! : at]!;
    addBandRanges(ranges, item, onScreen, showXmlTags);
  }
  return ranges;
}

function addBandRanges(
  ranges: KeyedRange[],
  item: ReviewItem,
  onScreen: (from: string, to: string) => boolean,
  showXmlTags = false
): void {
  const itemRanges = item.kind === 'revision' ? item.ranges : item.range ? [item.range] : [];
  // A comment has one range and its key is never suffixed.
  const suffixed = item.kind !== 'comment' && itemRanges.length !== 1;
  let key: string | undefined;
  for (const [index, range] of itemRanges.entries()) {
    if (!onScreen(range.start.paragraphId, range.end.paragraphId)) continue;
    key ??= reviewItemKey(item);
    if (showXmlTags && item.kind === 'comment' && !item.orphaned) {
      ranges.push(xmlCommentRange(key, item.id, range.start, range.end));
      continue;
    }
    ranges.push({
      key: suffixed ? `${key}${RANGE_SUFFIX}${index}` : key,
      from: { paragraphId: range.start.paragraphId, offset: range.start.offset },
      to: { paragraphId: range.end.paragraphId, offset: range.end.offset },
    });
  }
}

interface VisibleRanges extends ParagraphRanges {
  readonly items: readonly ReviewItem[];
}

// A w:commentRangeStart and w:commentRangeEnd (CT_MarkupRange,
// ECMA-376 Part 1 §§17.13.4.4, 17.13.4.3) in one paragraph can only
// paint where it appears. Only a longer range needs document order.
function visibleBandFilter(layout: SemanticLayout, pages: ReadonlySet<number>) {
  let visible: Set<string> | undefined;
  let crosses: ReturnType<typeof rangesOnPages> | undefined;
  return (from: string, to: string) => {
    if (from !== to) return (crosses ??= rangesOnPages(layout, pages))(from, to);
    if (!visible) {
      visible = new Set();
      for (const index of pages) {
        const page = layout.pages[index];
        if (!page) continue;
        for (const id of pageNamedParagraphs(page)) visible.add(id);
        for (const id of pageNamedParagraphs(textboxOnlyPage(page))) visible.add(id);
      }
    }
    return visible.has(from);
  };
}

/** A w:rPrChange (CT_RPrChange, ECMA-376 Part 1 §17.13.5.31) stays with
 * its run, but typing may move either end. Reuse a paragraph's ranges
 * only when every item at its endpoint slots is unchanged. */
export function createBandRectReader(showXmlTags = false) {
  let previous = new Map<readonly number[], VisibleRanges>();
  const seen = new WeakSet<readonly ReviewItem[]>();
  return (
    layout: SemanticLayout,
    items: readonly ReviewItem[],
    pages: ReadonlySet<number>,
    measurer?: TextMeasurer
  ) => {
    // Scrolling can revisit the same long queue before its first text edit.
    const index = seen.has(items) ? indexReviewEndpoints(items) : reviewRangeIndex(items);
    if (!index) seen.add(items);
    // A comment can also start in a text box. Cross-paragraph ranges can
    // cover the page without either endpoint occurring on it.
    // Bound the work for a decision listed in many paragraphs. Read a
    // large group once in queue order instead of once for each endpoint.
    if (!index || index.hasComments || index.crossesParagraphs || index.longestItem > 64) {
      previous.clear();
      const ranges = bandRanges(items, visibleBandFilter(layout, pages), showXmlTags);
      return keyedRangeRectsWithTextboxes(layout, ranges, pages, measurer);
    }
    const current = new Map<readonly number[], VisibleRanges>();
    const { endpoints } = index;
    function get(id: string) {
      const slots = endpoints.get(id);
      if (!slots) return;
      const known = current.get(slots);
      if (known) return known;
      const prior = previous.get(slots);
      if (prior && slots.every((slot, i) => prior.items[i] === items[slot])) {
        current.set(slots, prior);
        return prior;
      }
      const owners = slots.map((slot) => items[slot]!);
      const ranges: KeyedRange[] = [];
      for (const item of owners) addBandRanges(ranges, item, (from) => from === id);
      const ordered = ranges.every(
        (r, i) =>
          !i ||
          (ranges[i - 1]!.from.offset <= r.from.offset && ranges[i - 1]!.to.offset <= r.to.offset)
      );
      const bucket: VisibleRanges = { items: owners, ranges, ordered, measured: new WeakMap() };
      current.set(slots, bucket);
      return bucket;
    }
    const result = measureKeyedRanges(layout, pages, measurer, { get });
    previous = current;
    return result;
  };
}

/** A measured band and the key of the range it draws. */
export type KeyedBandRect = OverlayRect & { readonly key: string };

/** The decision a band belongs to: its key without the per-range index. */
function decisionOf(key: string): string {
  const at = key.indexOf(RANGE_SUFFIX);
  return at === -1 ? key : key.slice(0, at);
}

// Typing inside a run changes review offsets or text, but generally keeps
// the same decision keys. Compare the changed slots only. The sequence
// must agree exactly so the last occurrence of a duplicate key still wins.
function sameDecisions(previous: readonly ReviewItem[], next: readonly ReviewItem[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  const index = reviewRangeIndex(previous);
  if (index && index === reviewRangeIndex(next)) return true;
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i]!,
      b = next[i]!;
    if (a !== b && (a.id !== b.id || a.kind !== b.kind)) return false;
  }
  return true;
}

/**
 * The items the measured bands belong to, by key.
 *
 * A band needs its item for its class and its author. A map over the whole queue would build
 * one key for every item on every edit, while the bands name only the few items on the
 * visible pages. This reads the queue once, compares ids, and builds keys for the matches
 * alone. A key the queue lists more than once resolves to its last item, as a map over the
 * whole queue would.
 *
 * The answer is kept for one queue and one set of bands, both compared by identity.
 */
export function createBandItemLookup(): (
  items: readonly ReviewItem[],
  rects: readonly KeyedBandRect[]
) => ReadonlyMap<string, ReviewItem> {
  let last: {
    readonly items: readonly ReviewItem[];
    readonly rects: readonly KeyedBandRect[];
    readonly byKey: ReadonlyMap<string, ReviewItem>;
    readonly slots: ReadonlyMap<string, number>;
  } | null = null;
  return (items, rects) => {
    if (last && last.items === items && last.rects === rects) return last.byKey;
    const byKey = new Map<string, ReviewItem>();
    if (
      last &&
      rects.length > 0 &&
      rects.length === last.rects.length &&
      items.length > rects.length &&
      rects.every((rect, i) => rect.key === last!.rects[i]!.key) &&
      sameDecisions(last.items, items)
    ) {
      const slots = last.slots;
      for (const [key, index] of slots) byKey.set(key, items[index]!);
      last = { items, rects, byKey, slots };
      return byKey;
    }
    const slots = new Map<string, number>();
    if (rects.length > 0) {
      const decisions = new Set<string>();
      for (const rect of rects) decisions.add(decisionOf(rect.key));
      // The id each wanted key names, read with the parser that owns the key format. The id
      // set is only a filter: the key itself decides. A key the parser does not know turns
      // the filter off, so every item is keyed and compared.
      let ids: Set<string> | null = new Set<string>();
      for (const decision of decisions) {
        const parsed = parseReviewItemKey(decision);
        if (parsed === null) {
          ids = null;
          break;
        }
        ids.add(parsed.id);
      }
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        if (ids !== null && !ids.has(item.id)) continue;
        const key = reviewItemKey(item);
        if (decisions.has(key)) {
          byKey.set(key, item);
          slots.set(key, i);
        }
      }
    }
    last = { items, rects, byKey, slots };
    return byKey;
  };
}

/**
 * The bands to paint: each measured rectangle with its class and its author hooks.
 *
 * A rectangle whose class is null is not drawn. The author comes from the decision, as the
 * class does, because a revision covering several sites carries one key per range.
 */
export function reviewBands(
  rects: readonly KeyedBandRect[],
  activeKeys: ReadonlySet<string>,
  byKey: ReadonlyMap<string, ReviewItem>,
  authors: ReadonlyMap<string, ReviewAuthorInfo>
): KeyedBandRect[] {
  const bands: KeyedBandRect[] = [];
  for (const rect of rects) {
    const decision = decisionOf(rect.key);
    const className = bandClassFor(rect.key, activeKeys, byKey, decision);
    if (!className) continue;
    const item = byKey.get(decision);
    const name = item ? reviewItemAuthor(item) : null;
    const reviewAuthor = name === null || name === '' ? undefined : authors.get(name);
    // The author's own active background, on the OPEN revision's band only. The active
    // test repeats the class's — the decision, not the site — so a multi-range decision
    // tints every range it covers, and a comment band never takes a revision field.
    const activeBackground =
      item?.kind === 'revision' && activeKeys.has(decision)
        ? reviewAuthor?.style?.activeBackground
        : undefined;
    bands.push({
      ...rect,
      className,
      ...(reviewAuthor ? { reviewAuthor } : {}),
      ...(activeBackground !== undefined ? { activeBackground } : {}),
    });
  }
  return bands;
}
