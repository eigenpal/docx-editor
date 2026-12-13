// A review card's placement is reused while its item and every input it shows stay the same.

import { describe, expect, test } from 'bun:test';
import { reviewItemKey, type ReviewItem } from '../../layout/index.ts';
import { createReviewQueuePlacer } from '../review-placement-cache.ts';
import { narrowReviewItems } from '../review-replacement-pairs.ts';

const item = {
  kind: 'revision',
  id: 'insert-/word/document.xml\u00001\u0000Ada\u0000',
  address: { id: '1', author: 'Ada' },
  addresses: [{ id: '1', author: 'Ada' }],
  revisionKind: 'insert',
  author: 'Ada Lovelace',
  text: 'new­text',
  replacedText: '',
  ranges: [],
  nesting: 0,
  readOnly: false,
  replyIds: [],
} as unknown as ReviewItem;

const inputs = {
  anchorY: 120,
  pageIndex: 3,
  activatable: true,
  isActive: false,
  locked: false,
};

function reviewItemPlacement(
  current: ReviewItem,
  options: Omit<typeof inputs, 'anchorY' | 'pageIndex'> & {
    anchorY: number | null;
    pageIndex: number | null;
  }
) {
  const { anchorY, pageIndex, activatable, isActive, locked } = options;
  const geometry = anchorY === null || pageIndex === null ? null : { pageIndex, y: anchorY };
  return createReviewQueuePlacer(() => activatable)(
    [current],
    { anchors: geometry ? new Map() : null, geometries: [geometry], order: [0] },
    new Set(isActive ? [reviewItemKey(current)] : []),
    locked
  )[0]!;
}

describe('createReviewQueuePlacer', () => {
  test('a new queue reuses only identical cards under identical activation and geometry', () => {
    let reads = 0;
    const place = createReviewQueuePlacer(() => {
      reads++;
      return true;
    });
    const next = { ...item, id: 'second' } as ReviewItem;
    const rank = { anchors: new Map(), order: [0, 1], geometries: [{ y: 12, pageIndex: 1 }, null] };
    const active = new Set([reviewItemKey(item)]);
    const first = place([item, next], rank, active, false);
    expect(reads).toBe(2);
    const changed = { ...next, text: 'changed' } as ReviewItem;
    const second = place([item, changed], rank, new Set(active), false);
    expect(reads).toBe(3);
    expect(second[0]).toBe(first[0]);
    expect(second[1]!.item).toBe(changed);
    const moved = place(
      [item, changed],
      { ...rank, geometries: [{ y: 17, pageIndex: 2 }, null] },
      active,
      false
    );
    expect(moved[0]).toMatchObject({ pageIndex: 2, anchorY: 17, isActive: true });
    const switched = place([item, changed], rank, new Set([reviewItemKey(changed)]), false);
    expect(switched[0]!.isActive).toBe(false);
    expect(switched[1]!.isActive).toBe(true);
    const locked = place([item, changed], rank, new Set([reviewItemKey(changed)]), true);
    expect(locked.every((entry) => entry.readOnly)).toBe(true);
  });

  test('the same item and inputs give the same placement object', () => {
    const first = reviewItemPlacement(item, inputs);
    expect(reviewItemPlacement(item, { ...inputs })).toBe(first);
    expect(first).toMatchObject({
      kind: 'revision',
      author: 'Ada Lovelace',
      initials: 'AL',
      anchorY: 120,
      pageIndex: 3,
      isActive: false,
      readOnly: false,
      item,
    });
  });

  test('any changed input builds a new placement that shows it', () => {
    const first = reviewItemPlacement(item, inputs);
    const active = reviewItemPlacement(item, { ...inputs, isActive: true });
    expect(active).not.toBe(first);
    expect(active.isActive).toBe(true);
    const moved = reviewItemPlacement(item, { ...inputs, isActive: true, anchorY: 140 });
    expect(moved.anchorY).toBe(140);
    const locked = reviewItemPlacement(item, {
      ...inputs,
      isActive: true,
      anchorY: 140,
      locked: true,
    });
    expect(locked.readOnly).toBe(true);
    expect(reviewItemPlacement(item, inputs)).not.toBe(locked);
  });

  test('either half activates a replacement, and both must be available to open it', () => {
    const half = (kind: 'insert' | 'delete', start: number): ReviewItem =>
      ({
        ...item,
        revisionKind: kind,
        id: kind,
        ranges: [
          {
            partName: '/word/document.xml',
            start: { paragraphId: 'p', offset: start },
            end: { paragraphId: 'p', offset: start + 1 },
          },
        ],
      }) as ReviewItem;
    const deletion = half('delete', 0);
    const insertion = half('insert', 1);
    const queue = narrowReviewItems([deletion, insertion], { pairReplacements: true });
    expect(queue).toHaveLength(1);
    const rank = { anchors: new Map(), order: [0], geometries: [{ pageIndex: 2, y: 62 }] };
    for (const active of [deletion, insertion, queue[0]!]) {
      const keys = new Set([reviewItemKey(active)]);
      const open = createReviewQueuePlacer(() => true)(queue, rank, keys, false);
      expect(open[0]).toMatchObject({ isActive: true, activatable: true, pageIndex: 2 });
      for (const blocked of [deletion, insertion]) {
        const closed = createReviewQueuePlacer((part) => part !== blocked)(
          queue,
          rank,
          keys,
          false
        );
        expect(closed[0]).toMatchObject({ isActive: true, activatable: false });
      }
    }
    expect(createReviewQueuePlacer(() => true)(queue, rank, new Set(), true)[0]).toMatchObject({
      isActive: false,
      readOnly: true,
    });
  });

  test('reads with and without geometry do not evict each other', () => {
    const fresh = { ...item } as ReviewItem;
    const unplaced = { ...inputs, anchorY: null, pageIndex: null };
    const placed = reviewItemPlacement(fresh, inputs);
    const bare = reviewItemPlacement(fresh, unplaced);
    expect(bare.anchorY).toBeNull();
    expect(reviewItemPlacement(fresh, inputs)).toBe(placed);
    expect(reviewItemPlacement(fresh, unplaced)).toBe(bare);
  });
});
