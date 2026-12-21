// `breakParentCycles`: the reply links that the review queue keeps.
//
// A w:comment (CT_Comment, ECMA-376 Part 1 §17.13.4.2) has no parent pointer, so a file can
// state a cycle in its thread links. The result must stay the one that a full ancestor walk for
// each comment gives, in the same key order. Every link shape must be read in linear time.

import { describe, expect, test } from 'bun:test';
import { breakParentCycles } from '../store/comment-parent-cycles.ts';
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

describe('commentItemsOf', () => {
  test('keeps every reply of a nested thread under its parent', () => {
    const depth = 2000;
    const comments: CommentRecord[] = [];
    const threadState = new Map<string, { done: boolean; parentParaId?: string }>();
    for (let id = 0; id <= depth; id += 1) {
      const paraId = (0x10000000 + id).toString(16).toUpperCase();
      comments.push({ id: String(id), author: 'A', paraId } as unknown as CommentRecord);
      threadState.set(
        paraId,
        id === 0
          ? { done: false }
          : { done: false, parentParaId: (0x10000000 + id - 1).toString(16).toUpperCase() }
      );
    }
    const items = commentItemsOf(comments, [], threadState as never);
    expect(items[0]!.parentId).toBeUndefined();
    for (let id = 1; id <= depth; id += 1) {
      expect(items[id]!.parentId).toBe(String(id - 1));
      expect(items[id - 1]!.replyIds).toEqual([String(id)]);
    }
  });
});
