// A range read finds its pages from the paragraph order, without reading the other pages.
//
// Every generated layout compares the answer with a separate filter that reads each page. A
// paragraph can continue past the page where the next one starts, as in a table row that breaks
// across pages, so the order positions of consecutive pages overlap and do not always rise.

import { describe, expect, test } from 'bun:test';
import { documentOrder, documentOrderIndex, indexPositions } from '../document-order.ts';
import { lineSegments } from '../line-segments.ts';
import {
  keyedRangeRects,
  pagesHoldingRange,
  selectionMarkRects,
  selectionRects,
  selectionRectsOnPages,
} from '../selection-rects.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import type {
  LineRecord,
  PageRecord,
  ParagraphFragmentRecord,
  SemanticLayout,
} from '../semantic-records.ts';

/** One line of `ids`: two or more when a resolved view joins paragraphs on the line. */
function line(ids: readonly string[], start: number, y: number): LineRecord {
  return {
    id: `${ids.join('+')}-${start}`,
    range: { paragraphId: ids[0]!, start, end: start + 10 },
    spans: ids.map((paragraphId, at) => ({
      text: 'abcdefghij',
      range: { paragraphId, start, end: start + 10 },
      box: { x: at * 100, y, width: 100, height: 14 },
      style: {},
    })),
    box: { x: 0, y, width: 400, height: 14 },
    contentX: 0,
    baseline: 11,
    leading: 0,
  } as unknown as LineRecord;
}

/** The fragment of `ids` on its nth page. It is named `paragraphId`, which it may not draw. */
function fragment(
  ids: readonly string[],
  nth: number,
  y: number,
  paragraphId = ids.at(-1)!
): ParagraphFragmentRecord {
  return {
    kind: 'paragraph',
    id: `${paragraphId}-${nth}`,
    paragraphId,
    fragmentIndex: nth,
    props: [],
    lines: [line(ids, nth * 10, y)],
    box: { x: 0, y, width: 400, height: 14 },
    range: { paragraphId, start: nth * 10, end: nth * 10 + 10 },
  } as unknown as ParagraphFragmentRecord;
}

function layoutOf(pages: readonly (readonly ParagraphFragmentRecord[])[]): SemanticLayout {
  return {
    pages: pages.map((fragments, index) => ({
      index,
      box: { x: 0, y: index * 800, width: 600, height: 800 },
      contentBox: { x: 72, y: index * 800 + 72, width: 456, height: 656 },
      fragments,
    })),
  } as unknown as SemanticLayout;
}

/** Repeatable values in [0, limit). */
function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
}

function generated(seed: number): SemanticLayout {
  const next = random(seed);
  const pages: ParagraphFragmentRecord[][] = Array.from({ length: 4 + next(9) }, () => []);
  let page = 0;
  for (let at = 0; page < pages.length; at += 1) {
    const ids = next(8) === 0 ? [`p${at}`, `p${(at += 1)}`] : [`p${at}`];
    const length = next(4) === 0 ? 1 + next(4) : 1;
    // A join of two paragraphs can fall at the end of a page, which then draws only the first.
    const split = ids.length === 2 && next(2) === 0;
    for (let nth = 0; nth < Math.max(length, split ? 2 : 1) && page + nth < pages.length; nth += 1)
      pages[page + nth]!.push(
        fragment(
          split ? [ids[Math.min(nth, 1)]!] : ids,
          nth,
          pages[page + nth]!.length * 14,
          ids.at(-1)
        )
      );
    if (next(3) !== 0) continue;
    page += 1;
    // A section can start on an odd page and leave the page before it blank.
    if (next(5) === 0 && !pages[page]?.length) page += 1;
  }
  return layoutOf(pages);
}

/**
 * The paragraphs a page holds: those with a line segment on it, and those that name a fragment
 * of it. The name can be the only sign of a paragraph that a join puts on the next page.
 */
const paragraphsOn = (page: PageRecord) =>
  paragraphFragmentsOf(page).flatMap((held) => [
    ...held.lines.flatMap((drawn) => lineSegments(drawn).map((part) => part.paragraphId)),
    held.paragraphId,
  ]);

/** The pages that hold a range, from a read of every page. */
function fullRead(
  layout: SemanticLayout,
  from: string,
  to: string,
  ...orders: ReadonlyMap<string, number>[]
): PageRecord[] {
  return layout.pages.filter((page) =>
    orders.some((order) => {
      const at = paragraphsOn(page).flatMap((id) => order.get(id) ?? []);
      return Math.max(...at) >= order.get(from)! && Math.min(...at) <= order.get(to)!;
    })
  );
}

/** The positions in `layout.pages` that `run` reads. */
function pageReads<T>(layout: SemanticLayout, run: () => T): { value: T; reads: Set<number> } {
  const pages = layout.pages as PageRecord[];
  const slots = [...pages];
  const reads = new Set<number>();
  slots.forEach((page, at) =>
    Object.defineProperty(pages, at, {
      configurable: true,
      enumerable: true,
      get() {
        reads.add(at);
        return page;
      },
    })
  );
  try {
    return { value: run(), reads };
  } finally {
    slots.forEach((value, at) =>
      Object.defineProperty(pages, at, {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      })
    );
  }
}

const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });

describe('pagesHoldingRange', () => {
  test('matches a read of every page and reads only the pages it returns', () => {
    let overlapping = 0;
    let blank = 0;
    let namedOnly = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const layout = generated(seed);
      const order = documentOrder(layout);
      const index = documentOrderIndex(layout);
      namedOnly += layout.pages.filter((page) =>
        paragraphFragmentsOf(page).some(
          (held) =>
            held.lines[0]!.range.paragraphId !== held.paragraphId &&
            held.lines[0]!.spans.length === 1
        )
      ).length;
      blank += layout.pages.filter((page) => page.fragments.length === 0).length;
      for (let a = 0; a < order.length; a += 1)
        for (let b = a; b < order.length; b += 1) {
          const [from, to] = [order[a]!, order[b]!];
          const { value, reads } = pageReads(layout, () =>
            pagesHoldingRange(layout, at(from, 0), at(to, 5), index)
          );
          expect(value).toEqual(fullRead(layout, from, to, index));
          expect([...reads]).toEqual(value.map((page) => page.index));
          const last = value.at(-1)!.index;
          if (a === b && last - value[0]!.index + 1 > 2) overlapping += 1;
        }
    }
    // The generator has to produce the shapes that make this lookup hard.
    expect(overlapping).toBeGreaterThan(20);
    expect(blank).toBeGreaterThan(5);
    expect(namedOnly).toBeGreaterThan(5);
  });

  test('keeps the pages of a second story order that disagrees with the display order', () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const layout = generated(seed);
      const display = documentOrderIndex(layout);
      const next = random(seed + 1000);
      const story = [...documentOrder(layout)];
      for (let swap = 0; swap < 4; swap += 1) {
        const [a, b] = [next(story.length), next(story.length)];
        [story[a], story[b]] = [story[b]!, story[a]!];
      }
      const index = indexPositions(story);
      for (let a = 0; a < story.length; a += 1)
        for (let b = a; b < story.length; b += 1)
          expect(pagesHoldingRange(layout, at(story[a]!, 0), at(story[b]!, 5), index)).toEqual(
            fullRead(layout, story[a]!, story[b]!, display, index)
          );
    }
  });

  test('an end outside the body order keeps every page', () => {
    const layout = generated(3);
    const [first] = documentOrder(layout);
    const index = documentOrderIndex(layout);
    expect(pagesHoldingRange(layout, at(first!, 0), at('header', 1), index)).toBe(layout.pages);
  });

  test('a selection paints the text that a scan of every page finds', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const layout = generated(seed);
      const order = documentOrder(layout);
      for (const [a, b] of [
        [0, order.length - 1],
        [1, 2],
        [order.length >> 1, order.length - 2],
      ] as const) {
        const [from, to] = [at(order[a]!, 2), at(order[b]!, 7)];
        const text = keyedRangeRects(layout, [{ key: 'range', from, to }]).get('range') ?? [];
        const painted = selectionRects(layout, { anchor: from, head: to }, order);
        // Every text rectangle is inside a painted one, which can add a paragraph mark.
        for (const rect of text)
          expect(
            painted.some(
              (box) =>
                box.pageIndex === rect.pageIndex &&
                box.y === rect.y &&
                box.x <= rect.x &&
                box.x + box.width >= rect.x + rect.width
            )
          ).toBe(true);
        expect(new Set(painted.map((rect) => rect.pageIndex))).toEqual(
          new Set(text.map((rect) => rect.pageIndex))
        );
        expect(painted).toEqual(selectionRects(layout, { anchor: to, head: from }, order));
      }
    }
  });

  test('a new story order looks up each paragraph once, and a repeated read only its ends', () => {
    const layout = generated(5);
    const order = documentOrder(layout);
    const [from, to] = [at(order[2]!, 0), at(order[2]!, 5)];
    /** The lookups that one range read makes in `index`. */
    const lookups = (index: Map<string, number>) => {
      let count = 0;
      const get = index.get.bind(index);
      index.get = (id) => {
        count += 1;
        return get(id);
      };
      try {
        pagesHoldingRange(layout, from, to, index);
      } finally {
        Reflect.deleteProperty(index, 'get');
      }
      return count;
    };
    const listed = layout.pages.reduce((sum, page) => sum + new Set(paragraphsOn(page)).size, 0);
    const story = new Map(order.map((id, position) => [id, position]));
    expect(lookups(story)).toBe(listed + 2);
    expect(lookups(story)).toBe(2);
    // The display order has its positions already. It also ranks the text, so each end counts twice.
    expect(lookups(documentOrderIndex(layout))).toBe(4);
  });
});

describe('rectangles on the visible pages', () => {
  // The last paragraph of a page can continue for one or two more pages. Its mark is on the last of
  // them, so a filter that loses that page paints a mark too early. Some pages share no paragraph
  // with the next page. The range starts on page 3 of a pattern that repeats every four pages, so
  // its own page list cannot stand in for the pages of the layout.
  const CONTINUES = [1, 0, 2, 0];
  const COUNT = 12;
  const pages: ParagraphFragmentRecord[][] = Array.from({ length: COUNT }, () => []);
  for (let page = 0; page < COUNT; page += 1) {
    for (const name of ['a', 'b'])
      pages[page]!.push(fragment([`${name}${page}`], 0, pages[page]!.length * 14));
    for (let nth = 0; nth <= CONTINUES[page % 4]! && page + nth < COUNT; nth += 1)
      pages[page + nth]!.push(fragment([`split${page}`], nth, pages[page + nth]!.length * 14));
  }
  const layout = layoutOf(pages);
  const order = documentOrder(layout);
  const START = 3;
  const range = { anchor: at(`a${START}`, 3), head: at(`b${COUNT - 2}`, 4) };
  const views = Array.from({ length: COUNT }, (_, first) => [
    [first],
    ...Array.from({ length: COUNT - first - 1 }, (_, more) => [first, first + 1 + more]),
  ]).flat();

  test.each([
    ['text and marks', selectionRects, selectionRectsOnPages],
    ['marks only', selectionMarkRects, selectionMarkRects],
  ] as const)('%s match the complete result, for a range that starts later', (_, all, some) => {
    const complete = all(layout, range, order);
    const { anchor, head } = range;
    // Split paragraphs that end inside the range have one mark each, on their last page.
    const marks = selectionMarkRects(layout, range, order);
    expect(marks).toHaveLength(order.indexOf(head.paragraphId) - order.indexOf(anchor.paragraphId));
    expect(complete.at(0)!.pageIndex).toBe(START);
    for (const selection of [range, { anchor: head, head: anchor }])
      for (const visible of views) {
        const shown = new Set(visible);
        expect(some(layout, selection, order, undefined, shown)).toEqual(
          complete.filter((rect) => shown.has(rect.pageIndex))
        );
      }
  });
});
