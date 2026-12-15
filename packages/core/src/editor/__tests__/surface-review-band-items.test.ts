// The items behind the painted review bands.
//
// A band takes its class and its author from its item. The lookup must answer as a map over
// the whole queue would, while building keys only for the items the bands name: the queue of
// a long document holds thousands of items, and the visible pages show a few.

import { carryReviewEndpoints, indexReviewEndpoints } from '../../store/store/review-items.ts';
import { describe, expect, test } from 'bun:test';
import {
  keyedRangeRects,
  reviewItemKey,
  type ReviewItem,
  type SemanticLayout,
  type ParagraphFragmentRecord,
} from '@docx-editor.dev/core/layout';
import {
  RANGE_SUFFIX,
  bandRanges,
  createBandItemLookup,
  createBandRectReader,
  reviewBands,
  type KeyedBandRect,
} from '../surface-review-band-class.ts';

const PART = 'word/document.xml';
const at = (paragraphId: string, start: number, end: number) => ({
  partName: PART,
  start: { paragraphId, offset: start },
  end: { paragraphId, offset: end },
});

/** A revision over the given paragraphs, one range in each; one range in `p1` by default. */
function revisionIn(id: string, ...paragraphIds: string[]): ReviewItem {
  return { ...revision(id), ranges: paragraphIds.map((paragraphId) => at(paragraphId, 0, 1)) };
}

function commentIn(id: string, paragraphId: string | null): ReviewItem {
  return { ...comment(id), range: paragraphId === null ? null : at(paragraphId, 2, 5) };
}

function revision(id: string, author = 'A', revisionKind = 'insert'): ReviewItem {
  return {
    kind: 'revision',
    id,
    address: { id, author },
    addresses: [{ id, author }],
    replacedText: '',
    revisionKind,
    author,
    text: 'x',
    ranges: [at('p1', 0, 1)],
    nesting: 0,
    readOnly: false,
    replyIds: [],
  } as ReviewItem;
}

function comment(id: string, resolved = false): ReviewItem {
  return {
    kind: 'comment',
    id,
    comment: { id, author: 'B', blocks: [] },
    range: at('p1', 0, 1),
    resolved,
    replyIds: [],
    orphaned: false,
  } as ReviewItem;
}

const rect = (key: string, y = 0): KeyedBandRect => ({
  key,
  pageIndex: 0,
  x: 0,
  y,
  width: 10,
  height: 10,
});

/** What the lookup replaces: every item of the queue by its key, the last one winning. */
function wholeQueue(items: readonly ReviewItem[]): Map<string, ReviewItem> {
  const byKey = new Map<string, ReviewItem>();
  for (const item of items) byKey.set(reviewItemKey(item), item);
  return byKey;
}

describe('the ranges measured for the review bands', () => {
  const visible = new Set(['p1', 'p2']);
  const onScreen = (from: string, to: string) => visible.has(from) || visible.has(to);

  test('each range on the pages is measured under the key of its decision', () => {
    const custom = { kind: 'custom', id: 'n1', range: at('p2', 1, 4), carded: true } as ReviewItem;
    const ranges = bandRanges(
      [
        commentIn('c1', 'p1'),
        commentIn('orphan', null),
        commentIn('away', 'p9'),
        revisionIn('one', 'p2'),
        revisionIn('two', 'p1', 'p9', 'p2'),
        revisionIn('gone', 'p8', 'p9'),
        revisionIn('none'),
        custom,
      ],
      onScreen
    );
    expect(ranges.map((entry) => [entry.key, entry.from.paragraphId, entry.from.offset])).toEqual([
      ['comment-c1', 'p1', 2],
      ['revision-one', 'p2', 0],
      // A decision over several sites keeps the index of each range, on the pages or not.
      [`revision-two${RANGE_SUFFIX}0`, 'p1', 0],
      [`revision-two${RANGE_SUFFIX}2`, 'p2', 0],
      ['custom-n1', 'p2', 1],
    ]);
    expect(ranges[0]!.to).toEqual({ paragraphId: 'p1', offset: 5 });
  });

  test('it builds a key only for an item with a range on the pages', () => {
    let idReads = 0;
    const counted = (item: ReviewItem): ReviewItem =>
      new Proxy(item, {
        get(target, property, receiver) {
          if (property === 'id') idReads += 1;
          return Reflect.get(target, property, receiver);
        },
      });
    const items: ReviewItem[] = [];
    for (let index = 0; index < 2_000; index += 1) {
      items.push(counted(revisionIn(`r${index}`, `q${index}`, `q${index + 1}`)));
      items.push(counted(commentIn(`c${index}`, `q${index}`)));
    }
    items.push(counted(revisionIn('here', 'p1', 'p2')));
    const ranges = bandRanges(items, onScreen);
    expect(ranges).toHaveLength(2);
    // One key for the one item on the pages, shared by its two ranges.
    expect(idReads).toBe(1);
  });
});

describe('the items behind the review bands', () => {
  test('each band key resolves to the item a whole-queue map gives', () => {
    const items = [
      revision('ins-1'),
      comment('7'),
      revision('7'),
      revision('del-2', 'C', 'delete'),
      comment('a-b-c'),
      revision('unseen'),
    ];
    const rects = [
      rect('revision-ins-1'),
      rect(`revision-del-2${RANGE_SUFFIX}0`),
      rect(`revision-del-2${RANGE_SUFFIX}1`),
      rect('comment-7'),
      rect('comment-a-b-c'),
      rect('custom-missing'),
    ];
    const found = createBandItemLookup()(items, rects);
    const reference = wholeQueue(items);
    for (const key of [
      'revision-ins-1',
      'revision-del-2',
      'comment-7',
      'comment-a-b-c',
      'custom-missing',
    ]) {
      expect(found.get(key)).toBe(reference.get(key));
    }
    // A revision and a comment may share an id; only the comment is behind a band here.
    expect(found.has('revision-7')).toBe(false);
    expect(found.has('revision-unseen')).toBe(false);
  });

  test('a key listed more than once resolves to the last item, as a whole-queue map does', () => {
    const open = comment('5', false);
    const settled = comment('5', true);
    const items = [open, revision('r'), settled];
    const found = createBandItemLookup()(items, [rect('comment-5')]);
    expect(found.get('comment-5')).toBe(settled);
    expect(found.get('comment-5')).toBe(wholeQueue(items).get('comment-5'));
  });

  test('a band key the key parser does not know still resolves, by comparing every item', () => {
    // An item of a kind the parser does not list yet: the id filter must not hide its band.
    const foreign = { ...revision('9'), kind: 'future' } as unknown as ReviewItem;
    const items = [revision('1'), foreign, comment('2', false)];
    const found = createBandItemLookup()(items, [rect('future-9'), rect('comment-2')]);
    expect(found.get('future-9')).toBe(foreign);
    expect(found.get('comment-2')).toBe(items[2]);
    expect(found.size).toBe(2);
  });

  test('it builds a key only for the items the bands name', () => {
    let kindReads = 0;
    const counted = (item: ReviewItem): ReviewItem =>
      new Proxy(item, {
        get(target, property, receiver) {
          if (property === 'kind') kindReads += 1;
          return Reflect.get(target, property, receiver);
        },
      });
    const items: ReviewItem[] = [];
    for (let index = 0; index < 2_000; index += 1) items.push(counted(revision(`r${index}`)));
    const lookup = createBandItemLookup();
    const found = lookup(items, [rect('revision-r40'), rect('revision-r1999')]);
    expect(found.size).toBe(2);
    expect(found.get('revision-r40')).toBe(items[40]);
    // One key for each of the two items on screen, none for the 1,998 that are not.
    expect(kindReads).toBe(2);
  });

  test('the answer stands for the same queue and the same bands, and no longer', () => {
    const items = [revision('a'), comment('b')];
    const rects = [rect('revision-a')];
    const lookup = createBandItemLookup();
    const first = lookup(items, rects);
    expect(lookup(items, rects)).toBe(first);
    // A queue that changed can carry a different item under the same key.
    const resolved = [revision('a'), comment('b', true)];
    const afterQueue = lookup(resolved, [rect('comment-b')]);
    expect(afterQueue.get('comment-b')).toBe(resolved[1]);
    // New bands name other items, even over the same queue.
    const afterBands = lookup(resolved, [rect('revision-a')]);
    expect(afterBands).not.toBe(afterQueue);
    expect(afterBands.get('revision-a')).toBe(resolved[0]);
    expect(afterBands.has('comment-b')).toBe(false);
  });

  test('repeated bands pick up new text, duplicates, and a change of item kind', () => {
    const lookup = createBandItemLookup();
    const repeated = revision('b');
    const original = [revision('a'), repeated, comment('c'), repeated];
    const first = lookup(original, [rect('revision-b')]);
    expect(first.get('revision-b')).toBe(repeated);
    const edited = [original[0]!, revision('b', 'D'), original[2]!, revision('b', 'E')];
    expect(lookup(edited, [rect('revision-b', 2)]).get('revision-b')).toBe(edited[3]);
    const reclassified = [...edited.slice(0, 3), comment('b')];
    expect(lookup(reclassified, [rect('revision-b', 4)]).get('revision-b')).toBe(edited[1]);
    const removed = [...reclassified];
    removed[1] = revision('x');
    expect(lookup(removed, [rect('revision-b')]).size).toBe(0);
    expect(first.get('revision-b')).toBe(repeated);
  });

  test('no bands means no walk of the queue', () => {
    let reads = 0;
    const items = new Proxy([revision('a')], {
      get(target, property, receiver) {
        reads += 1;
        return Reflect.get(target, property, receiver);
      },
    });
    expect(createBandItemLookup()(items, []).size).toBe(0);
    expect(reads).toBe(0);
  });
});

describe('the bands painted for the measured rectangles', () => {
  const authors = new Map([
    ['A', { author: 'A', slot: 0, color: 'red', style: { activeBackground: 'pink' } }],
  ]) as never;

  test('a band takes its class and its author from the decision, not the range', () => {
    const items = [revision('r1'), comment('c1'), comment('c2', true)];
    const rects = [
      rect(`revision-r1${RANGE_SUFFIX}0`, 0),
      rect(`revision-r1${RANGE_SUFFIX}1`, 20),
      rect('comment-c1', 40),
      rect('comment-c2', 60),
      rect('custom-n1', 80),
    ];
    const byKey = createBandItemLookup()(items, rects);
    const idle = reviewBands(rects, new Set(), byKey, authors);
    // A resolved comment and a custom node draw nothing until their card is open.
    expect(idle.map((band) => [band.y, band.className])).toEqual([
      [0, 'docx-revision-band docx-revision-band--insert'],
      [20, 'docx-revision-band docx-revision-band--insert'],
      [40, 'docx-comment-band'],
    ]);
    expect(idle.every((band) => band.activeBackground === undefined)).toBe(true);
    expect(idle[0]!.reviewAuthor?.author).toBe('A');
    expect(idle[2]!.reviewAuthor).toBeUndefined();

    const open = reviewBands(rects, new Set(['revision-r1']), byKey, authors);
    // Every range of the open decision is active and takes the author's background.
    expect(open.slice(0, 2).map((band) => [band.className, band.activeBackground])).toEqual([
      ['docx-revision-band docx-revision-band--insert docx-revision-band--active', 'pink'],
      ['docx-revision-band docx-revision-band--insert docx-revision-band--active', 'pink'],
    ]);
    expect(open[2]!.activeBackground).toBeUndefined();
  });
});

test('indexed bands preserve slot and range order, including repeated endpoints', () => {
  const items = [
    revisionIn('a', 'p2', 'p2', 'p3', 'p1'),
    ...Array.from({ length: 70 }, (_, i) => revisionIn(String(i), 'p3')),
    commentIn('b', 'p1'),
    commentIn('c', null),
    revisionIn('d', 'p1', 'p2'),
  ];
  const visible = (id: string) => id !== 'p3';
  const expected = bandRanges(items, visible);
  const index = indexReviewEndpoints(items)!;
  expect(index.endpoints.get('p2')).toEqual([0, 73]);
  expect(bandRanges(items, visible)).toEqual(expected);
  expect(bandRanges(items, () => false)).toEqual([]);
});

test('a range spanning the viewport stays visible when both endpoints are off screen', () => {
  const span = { ...at('start', 1, 2), end: { paragraphId: 'end', offset: 2 } };
  const items = [
    ...Array.from({ length: 70 }, (_, i) => revisionIn(String(i), 'distant')),
    { ...comment('c'), range: span } as ReviewItem,
  ];
  expect(indexReviewEndpoints(items)!.crossesParagraphs).toBe(true);
  expect(bandRanges(items, (from, to) => from === 'start' && to === 'end')).toHaveLength(1);
});

test('only a cross-paragraph comment needs the order of offscreen paragraphs', () => {
  const box = { x: 0, y: 0, width: 80, height: 12 };
  let offscreenReads = 0;
  const pages = ['first', 'middle', 'last'].map((paragraphId, index) => {
    const range = { paragraphId, start: 0, end: 8 };
    const lines = [{ box, range, spans: [{ box, range, text: 'abcdefgh', style: {} }] }];
    const fragment = {
      kind: 'paragraph',
      paragraphId,
      box,
      get lines() {
        if (index !== 1) offscreenReads++;
        return lines;
      },
    } as unknown as ParagraphFragmentRecord;
    return {
      index,
      box,
      contentBox: box,
      fragments: [fragment],
    } as SemanticLayout['pages'][number];
  });
  const layout = { revision: 1, pages };
  const read = createBandRectReader();
  const visible = new Set([1]);
  const items = [commentIn('away', 'first'), commentIn('here', 'middle')];
  const bands = read(layout, items, visible);
  expect([...bands.keys()]).toEqual(['comment-here']);
  expect(offscreenReads).toBe(0);
  const across = {
    ...comment('across'),
    range: { ...at('first', 1, 2), end: { paragraphId: 'last', offset: 2 } },
  } as ReviewItem;
  const mixed = [...items, across];
  expect([...read(layout, mixed, visible)]).toEqual([
    ...keyedRangeRects(
      layout,
      bandRanges(mixed, () => true),
      visible
    ),
  ]);
  expect(offscreenReads).toBeGreaterThan(0);
});

test('indexed bands keep current offsets, clips and pages when lines survive a text edit', () => {
  const box = { x: 0, y: 7, width: 80, height: 12 };
  const spans = Array.from({ length: 8 }, (_, i) => ({
    range: { paragraphId: 'p1', start: i * 2, end: i * 2 + 2 },
    text: 'ab',
    style: {},
    box: { ...box, x: i * 10, width: 10 },
  }));
  const fragment = {
    kind: 'paragraph',
    paragraphId: 'p1',
    box,
    lines: [{ box, spans, range: { paragraphId: 'p1', start: 0, end: 16 } }],
  } as unknown as ParagraphFragmentRecord;
  const page = {
    index: 0,
    box,
    contentBox: box,
    fragments: [fragment],
  } as SemanticLayout['pages'][number];
  const layout = { revision: 1, pages: [page] };
  const items = [
    ...spans.map(
      ({ range: { start, end } }, i) =>
        ({
          ...revision(String(i)),
          ranges: [at('p1', start, end)],
        }) as ReviewItem
    ),
    ...Array.from({ length: 64 }, (_, i) => revisionIn('away' + i, 'p2')),
  ];
  const index = indexReviewEndpoints(items)!;
  const read = createBandRectReader();
  const pages = new Set([0, 1]);
  const check = (doc: SemanticLayout, queue: ReviewItem[]) => {
    const found = read(doc, queue, pages);
    expect([...found]).toEqual([
      ...keyedRangeRects(
        doc,
        bandRanges(queue, () => true),
        pages
      ),
    ]);
    return found.get('revision-0')![0]!;
  };
  const rect = check(layout, items);
  expect(check({ ...layout, revision: 2 }, items)).toBe(rect);
  const clipped = { ...fragment, clipToBox: true, box: { ...box, x: 5 } };
  expect(check({ revision: 3, pages: [{ ...page, fragments: [clipped] }] }, items).width).toBe(5);
  expect(
    check(
      {
        revision: 4,
        pages: [
          { ...page, fragments: [] },
          { ...page, index: 1 },
        ],
      },
      items
    ).pageIndex
  ).toBe(1);
  const changed = items.slice();
  changed[0] = { ...items[0]!, ranges: [at('p1', 1, 2)] } as ReviewItem;
  carryReviewEndpoints(changed, index);
  expect(check(layout, changed).x).toBe(5);
  expect(read(layout, items, new Set()).size).toBe(0);
  for (const extra of [
    revisionIn('multi', 'p1', 'p2', 'p1'),
    revisionIn('large', ...Array.from({ length: 100 }, (_, i) => 'p' + i)),
    revisionIn('0', 'p1'),
    commentIn('c', 'p1'),
  ]) {
    const withExtra = [extra, ...items];
    indexReviewEndpoints(withExtra);
    check(layout, withExtra);
    check(layout, withExtra);
  }
});
