// `reviewThreadRootOf`: the card a comment reply renders inside.
//
// The caret asks for the root several times for each key, so the lookup must not index the
// whole queue for each request. The answer must stay the one a map over the whole queue gives,
// including repeated ids, cycles, and replies to tracked changes. Comment ids come from
// `CT_Comment` (ECMA-376 Part 1 §17.13.4.2) and can repeat in a damaged file.

import { describe, expect, test } from 'bun:test';
import {
  activeReviewItem,
  reviewThreadRootOf,
  type ReviewCommentItem,
  type ReviewItem,
} from '../store/review-items.ts';

function comment(id: string, parentId?: string, parentRevisionId?: string): ReviewCommentItem {
  return {
    kind: 'comment',
    id,
    comment: { id, author: 'A', paragraphs: [] } as unknown as ReviewCommentItem['comment'],
    range: null,
    resolved: false,
    ...(parentId !== undefined ? { parentId } : {}),
    ...(parentRevisionId !== undefined ? { parentRevisionId } : {}),
    replyIds: [],
    orphaned: false,
  };
}

function revision(id: string): ReviewItem {
  return { kind: 'revision', id } as unknown as ReviewItem;
}

function custom(id: string): ReviewItem {
  return { kind: 'custom', id } as unknown as ReviewItem;
}

/** The previous lookup: two maps over the whole queue for each request. */
function indexedRoot(items: readonly ReviewItem[], start: ReviewCommentItem): ReviewItem {
  const byId = new Map<string, ReviewCommentItem>();
  const revisionById = new Map<string, ReviewItem>();
  for (const item of items) {
    if (item.kind === 'comment') byId.set(item.id, item);
    else if (item.kind === 'revision') revisionById.set(item.id, item);
  }
  const seen = new Set<string>([start.id]);
  let current = start;
  while (current.parentId !== undefined) {
    const parent = byId.get(current.parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    current = parent;
  }
  if (current.parentRevisionId !== undefined) {
    const found = revisionById.get(current.parentRevisionId);
    if (found) return found;
  }
  return current;
}

/** Counts element reads, so a test can see a scan of the queue. */
function counted(items: readonly ReviewItem[]) {
  let reads = 0;
  const proxy = new Proxy(items as ReviewItem[], {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return {
    items: proxy as readonly ReviewItem[],
    reads: () => reads,
    reset: () => void (reads = 0),
  };
}

function random(seed: number) {
  let state = seed >>> 0;
  return (bound: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
}

describe('reviewThreadRootOf', () => {
  test('matches a whole-queue index on generated queues', () => {
    let compared = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const next = random(seed);
      const size = 1 + next(40);
      const idSpace = 1 + next(size + 4);
      const items: ReviewItem[] = [];
      for (let i = 0; i < size; i++) {
        const id = String(next(idSpace));
        const shape = next(10);
        if (shape < 2) items.push(revision(id));
        else if (shape < 3) items.push(custom(id));
        else {
          const parent = next(3) ? String(next(idSpace + 2)) : undefined;
          const parentRevision = next(4) ? undefined : String(next(idSpace + 2));
          items.push(comment(id, parent, parentRevision));
        }
      }
      for (const item of items) {
        if (item.kind !== 'comment') continue;
        expect(reviewThreadRootOf(items, item)).toBe(indexedRoot(items, item));
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(5000);
  });

  test('the last item with a repeated id wins, as in an index', () => {
    const first = comment('1');
    const last = comment('1');
    const firstChange = revision('9');
    const lastChange = revision('9');
    const reply = comment('2', '1');
    const answer = comment('3', undefined, '9');
    const items = [first, firstChange, reply, answer, last, lastChange];
    expect(reviewThreadRootOf(items, reply)).toBe(last);
    expect(reviewThreadRootOf(items, answer)).toBe(lastChange);
  });

  test('a reply to a comment on a tracked change opens the last matching change', () => {
    const parent = comment('answer', undefined, 'change');
    const reply = comment('reply', 'answer');
    const latest = revision('change');
    const entries = [revision('change'), parent, reply, latest, custom('change')];
    const probe = counted(entries);
    expect(reviewThreadRootOf(probe.items, reply)).toBe(latest);
    expect(probe.reads()).toBeLessThanOrEqual(2 * entries.length);
  });

  test('a cycle stops at the last comment before it repeats', () => {
    const a = comment('a', 'b');
    const b = comment('b', 'c');
    const c = comment('c', 'a');
    expect(reviewThreadRootOf([a, b, c], a)).toBe(c);
    expect(reviewThreadRootOf([a, b, c], c)).toBe(b);
  });

  test('a top-level comment reads no queue item', () => {
    const queue = Array.from({ length: 4096 }, (_, i) => comment(String(i)));
    const probe = counted(queue);
    expect(reviewThreadRootOf(probe.items, queue[2048] as ReviewCommentItem)).toBe(queue[2048]!);
    expect(probe.reads()).toBe(0);
  });

  test('one reply reads the queue at most once, a long chain at most twice', () => {
    const size = 4096;
    const roots = Array.from({ length: size }, (_, i) => comment(`r${i}`));
    const reply = comment('reply', 'r100');
    const queue = [...roots, reply];
    const probe = counted(queue);
    expect(reviewThreadRootOf(probe.items, reply)).toBe(roots[100]!);
    expect(probe.reads()).toBeLessThanOrEqual(queue.length - 100);

    // Each comment answers the one before it: a hostile chain as long as the queue.
    const chain: ReviewCommentItem[] = [comment('c0')];
    for (let i = 1; i < size; i++) chain.push(comment(`c${i}`, `c${i - 1}`));
    const chained = counted(chain);
    expect(reviewThreadRootOf(chained.items, chain[size - 1]!)).toBe(chain[0]!);
    expect(chained.reads()).toBeLessThanOrEqual(2 * chain.length);
  });

  test('activeReviewItem opens the root of the reply under the caret', () => {
    const range = {
      partName: 'word/document.xml',
      start: { paragraphId: 'p1', offset: 0 },
      end: { paragraphId: 'p1', offset: 4 },
    };
    const root = { ...comment('1'), range };
    const reply = {
      ...comment('2', '1'),
      range: { ...range, start: { paragraphId: 'p1', offset: 1 } },
    };
    const order = new Map([['p1', 0]]);
    expect(activeReviewItem([root, reply], { paragraphId: 'p1', offset: 2 }, order)).toBe(root);
  });
});
