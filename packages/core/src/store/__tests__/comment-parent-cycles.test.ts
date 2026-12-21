// `breakParentCycles`: the reply links that the review queue keeps.
//
// A w:comment (CT_Comment, ECMA-376 Part 1 §17.13.4.2) has no parent pointer, so a file can
// state a cycle in its thread links. The result must stay the one that a full ancestor walk for
// each comment gives, in the same key order. Every link shape must be read in linear time.

import { describe, expect, test } from 'bun:test';
import { answersComment } from '../package/comment-lifecycle-thread.ts';
import { breakParentCycles, linkInferredParents } from '../store/comment-parent-cycles.ts';
import { commentItemsOf } from '../store/review-reads.ts';
import type { CommentRecord } from '../store/comment-reads.ts';

/** The previous rule: a full walk for each key, with earlier removals in effect. */
function walkEachKey(parentOf: Map<string, string>): void {
  for (const child of [...parentOf.keys()]) {
    const seen = new Set<string>([child]);
    let walk = parentOf.get(child);
    while (walk !== undefined) {
      if (seen.has(walk)) {
        parentOf.delete(child);
        break;
      }
      seen.add(walk);
      walk = parentOf.get(walk);
    }
  }
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Counts the parent reads that one rule makes. */
function countedReads(entries: [string, string][]): {
  map: Map<string, string>;
  reads: () => number;
} {
  let reads = 0;
  const map = new Map(entries);
  const get = map.get.bind(map);
  map.get = (key: string) => {
    reads += 1;
    return get(key);
  };
  return { map, reads: () => reads };
}

describe('breakParentCycles', () => {
  test('keeps the links of a full walk for each comment, for random graphs and key orders', () => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      const next = random(seed);
      const size = 1 + Math.floor(next() * 12);
      const entries: [string, string][] = [];
      for (let id = 0; id < size; id += 1) {
        if (next() < 0.2) continue;
        entries.push([`c${id}`, `c${Math.floor(next() * (size + 1))}`]);
      }
      for (let index = entries.length - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        [entries[index], entries[other]] = [entries[other]!, entries[index]!];
      }
      const expected = new Map(entries);
      walkEachKey(expected);
      const actual = new Map(entries);
      breakParentCycles(actual);
      expect([...actual]).toEqual([...expected]);
    }
  });

  test('keeps the links of a full walk for each comment, for dense cycles and missing parents', () => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      const next = random(seed * 7919);
      const size = 1 + Math.floor(next() * 24);
      const entries: [string, string][] = [];
      for (let id = 0; id < size; id += 1) {
        const roll = next();
        // Some comments have no link, some name a comment that is not in the map, and the
        // rest link to a near comment, which makes cycles and long paths into them common.
        if (roll < 0.1) continue;
        const parent =
          roll < 0.2
            ? `missing${Math.floor(next() * 3)}`
            : `c${(id + 1 + Math.floor(next() * 4)) % size}`;
        entries.push([`c${id}`, parent]);
      }
      for (let index = entries.length - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        [entries[index], entries[other]] = [entries[other]!, entries[index]!];
      }
      const expected = new Map(entries);
      walkEachKey(expected);
      const actual = new Map(entries);
      breakParentCycles(actual);
      expect([...actual]).toEqual([...expected]);
    }
  });

  test('breaks the cycle and the links that lead into it', () => {
    // t -> a -> b -> a: the walk for `t` enters the cycle, then `a` closes it.
    const parentOf = new Map([
      ['t', 'a'],
      ['a', 'b'],
      ['b', 'a'],
      ['self', 'self'],
    ]);
    breakParentCycles(parentOf);
    expect([...parentOf]).toEqual([['b', 'a']]);
  });

  test('reads each link of a nested thread a bounded number of times, in either key order', () => {
    const depth = 4096;
    const chain: [string, string][] = [];
    for (let id = 1; id <= depth; id += 1) chain.push([`r${id}`, `r${id - 1}`]);
    for (const entries of [chain, [...chain].reverse()]) {
      const { map, reads } = countedReads(entries);
      breakParentCycles(map);
      expect(map.size).toBe(depth);
      expect(reads()).toBeLessThanOrEqual(2 * depth);
    }
  });

  test('reads a deep path into a cycle a bounded number of times, from either end', () => {
    // t1 -> t2 -> ... -> tN -> a -> b -> a. Leaf first, each walk once went the full distance.
    const depth = 20000;
    const tail: [string, string][] = [];
    for (let id = 1; id < depth; id += 1) tail.push([`t${id}`, `t${id + 1}`]);
    tail.push([`t${depth}`, 'a']);
    const leafFirst: [string, string][] = [...tail, ['a', 'b'], ['b', 'a']];
    const cycleFirst: [string, string][] = [['a', 'b'], ['b', 'a'], ...[...tail].reverse()];
    for (const [entries, kept] of [
      // Each path comment comes before the rest of its walk, so each one loses its link.
      [leafFirst, [['b', 'a']]],
      // `a` breaks the cycle first, so every later walk reaches a root.
      [cycleFirst, cycleFirst.slice(1)],
    ] as const) {
      const { map, reads } = countedReads([...entries]);
      breakParentCycles(map);
      expect(reads()).toBeLessThanOrEqual(2 * entries.length);
      expect([...map]).toEqual([...kept]);
    }
  });

  test('reads many replies into a ring a bounded number of times', () => {
    const ring = 5000;
    const replies = 50000;
    const entries: [string, string][] = [];
    for (let id = 0; id < replies; id += 1) entries.push([`reply${id}`, `ring${id % ring}`]);
    for (let id = 0; id < ring; id += 1) entries.push([`ring${id}`, `ring${(id + 1) % ring}`]);
    const { map, reads } = countedReads(entries);
    breakParentCycles(map);
    expect(reads()).toBeLessThanOrEqual(2 * entries.length);
    // Each reply comes before the ring, so each one loses its link. Then `ring0` breaks the ring.
    expect(map.size).toBe(ring - 1);
    expect(map.has('ring0')).toBe(false);
  });
});

/** The previous rule: an ancestor walk for each inferred link, with earlier links in effect. */
function walkEachInferredLink(
  parentOf: Map<string, string>,
  inferred: ReadonlyMap<string, string>
): void {
  for (const [child, parent] of inferred) {
    if (!answersComment(parent, child, parentOf)) parentOf.set(child, parent);
  }
}

describe('linkInferredParents', () => {
  test('keeps the links of an ancestor walk for each inferred link, for random graphs', () => {
    for (let seed = 1; seed <= 4000; seed += 1) {
      const next = random(seed * 104729);
      const size = 1 + Math.floor(next() * 20);
      const stated: [string, string][] = [];
      const roots: string[] = [];
      for (let id = 0; id < size; id += 1) {
        const roll = next();
        // Roots, links to a missing comment, and links to a near comment, which make
        // explicit cycles and long paths into them common.
        if (roll < 0.35) {
          roots.push(`c${id}`);
          continue;
        }
        const parent =
          roll < 0.45
            ? `missing${Math.floor(next() * 3)}`
            : `c${(id + 1 + Math.floor(next() * 4)) % size}`;
        stated.push([`c${id}`, parent]);
      }
      for (let index = stated.length - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        [stated[index], stated[other]] = [stated[other]!, stated[index]!];
      }
      // Inferred links only start at a root. Their parents can be any comment, the child
      // itself, or a missing one, so later links can close a loop through earlier ones.
      const inferred: [string, string][] = [];
      for (const child of roots) {
        if (next() < 0.2) continue;
        const roll = next();
        const parent =
          roll < 0.05 ? child : roll < 0.1 ? 'missing0' : `c${Math.floor(next() * size)}`;
        inferred.push([child, parent]);
      }
      for (let index = inferred.length - 1; index > 0; index -= 1) {
        const other = Math.floor(next() * (index + 1));
        [inferred[index], inferred[other]] = [inferred[other]!, inferred[index]!];
      }
      // Sometimes a child also has a stated link, as duplicate comment ids can give.
      if (stated.length && next() < 0.05)
        inferred.push([stated[0]![0], `c${Math.floor(next() * size)}`]);
      const expected = new Map(stated);
      walkEachInferredLink(expected, new Map(inferred));
      const actual = new Map(stated);
      linkInferredParents(actual, new Map(inferred));
      expect([...actual]).toEqual([...expected]);
    }
  });

  test('reads a deep thread once when many comments on one span answer its leaf', () => {
    // s1 -> s0, ..., sN -> sN-1; every u comment shares the span of sN and has no thread record.
    const depth = 20000;
    const stated: [string, string][] = [];
    for (let id = 1; id <= depth; id += 1) stated.push([`s${id}`, `s${id - 1}`]);
    const inferred = new Map<string, string>();
    for (let id = 0; id < depth; id += 1) inferred.set(`u${id}`, `s${depth}`);
    const { map, reads } = countedReads(stated);
    linkInferredParents(map, inferred);
    expect(reads()).toBeLessThanOrEqual(2 * (stated.length + inferred.size));
    expect(map.size).toBe(stated.length + inferred.size);
    for (let id = 0; id < depth; id += 1) expect(map.get(`u${id}`)).toBe(`s${depth}`);
  });

  test('uses the original walk when two records for one ID give competing links', () => {
    const stated = new Map([
      ['x', 'root'],
      ['a', 'leaf'],
    ]);
    const inferred = new Map([
      ['leaf', 'x'],
      ['x', 'a'],
      ['y', 'a'],
    ]);
    const expected = new Map(stated);
    walkEachInferredLink(expected, inferred);
    linkInferredParents(stated, inferred);
    expect([...stated]).toEqual([...expected]);
    expect(stated.get('x')).toBe('root');
  });

  test('reads a chain of inferred links a bounded number of times', () => {
    // u0 <- u1 <- ... <- uN, then the root of the chain names its leaf, which closes a loop.
    const depth = 20000;
    const inferred = new Map<string, string>();
    for (let id = 1; id <= depth; id += 1) inferred.set(`u${id}`, `u${id - 1}`);
    inferred.set('u0', `u${depth}`);
    const { map, reads } = countedReads([]);
    linkInferredParents(map, inferred);
    expect(reads()).toBeLessThanOrEqual(4 * inferred.size);
    expect(map.size).toBe(depth);
    expect(map.has('u0')).toBe(false);
  });

  test('keeps an explicit cycle and does not link a comment into it twice', () => {
    const parentOf = new Map([
      ['a', 'b'],
      ['b', 'a'],
      ['t', 'a'],
    ]);
    linkInferredParents(
      parentOf,
      new Map([
        ['r', 't'],
        ['q', 'r'],
        ['p', 'p'],
      ])
    );
    expect([...parentOf]).toEqual([
      ['a', 'b'],
      ['b', 'a'],
      ['t', 'a'],
      ['r', 't'],
      ['q', 'r'],
    ]);
  });
});

describe('commentItemsOf', () => {
  test('lists many coincident comments as replies of the leaf of a deep thread', () => {
    const depth = 3000;
    const hex = (id: number) => (0x10000000 + id).toString(16).toUpperCase();
    const comments: CommentRecord[] = [];
    const threadState = new Map<string, { done: boolean; parentParaId?: string }>();
    for (let id = 0; id <= depth; id += 1) {
      comments.push({ id: `s${id}`, author: 'A', paraId: hex(id), blocks: [] });
      threadState.set(
        hex(id),
        id === 0 ? { done: false } : { done: false, parentParaId: hex(id - 1) }
      );
    }
    // The leaf comes first in file order, so it is the first comment on the span.
    comments.unshift(comments.pop()!);
    const span = {
      partName: 'word/document.xml',
      start: { paragraphId: 'p', offset: 0 },
      end: { paragraphId: 'p', offset: 5 },
      orphaned: false,
    };
    const anchors = [{ commentId: `s${depth}`, ...span }];
    for (let id = 0; id < depth; id += 1) {
      comments.push({ id: `u${id}`, author: 'B', blocks: [] });
      anchors.push({ commentId: `u${id}`, ...span });
    }
    const items = commentItemsOf(comments, anchors, threadState);
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(`s${depth}`)!.parentId).toBe(`s${depth - 1}`);
    expect(byId.get(`s${depth}`)!.replyIds).toEqual(
      Array.from({ length: depth }, (_, id) => `u${id}`)
    );
    expect(byId.get('u0')!.parentId).toBe(`s${depth}`);
  });

  test('keeps every reply of a nested thread under its parent', () => {
    const depth = 2000;
    const comments: CommentRecord[] = [];
    const threadState = new Map<string, { done: boolean; parentParaId?: string }>();
    for (let id = 0; id <= depth; id += 1) {
      const paraId = (0x10000000 + id).toString(16).toUpperCase();
      comments.push({ id: String(id), author: 'A', paraId, blocks: [] });
      threadState.set(
        paraId,
        id === 0
          ? { done: false }
          : { done: false, parentParaId: (0x10000000 + id - 1).toString(16).toUpperCase() }
      );
    }
    const items = commentItemsOf(comments, [], threadState);
    expect(items[0]!.parentId).toBeUndefined();
    for (let id = 1; id <= depth; id += 1) {
      expect(items[id]!.parentId).toBe(String(id - 1));
      expect(items[id - 1]!.replyIds).toEqual([String(id)]);
    }
  });
});
