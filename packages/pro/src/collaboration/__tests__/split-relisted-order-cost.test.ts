/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The order rule for paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) split off a paragraph
// an undo took out runs on every rebuild of a parent's order. Each step of its work reads a
// paragraph's split points, so these tests count those reads: a long body, or a state a peer
// crafted, costs a number of reads linear in the listing.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import type { LogicalId } from '../document/identity.ts';
import type { SplitPoint } from '../document/split-points.ts';
import { MAX_RELISTED_RUN_BLOCKS, relistedSourceRanks } from '../document/split-relisted-order.ts';
import { PACKAGE_NODES_KEY } from '../document/schema.ts';
import { firstItem } from '../document/yjs-items.ts';

const id = (at: number) => `p${at}` as LogicalId;
const GONE = 'gone' as LogicalId;

/** The split points `points` gives, and how many times the rule read them. */
function counted(points: (at: number) => readonly SplitPoint[]): {
  readonly pointsOf: (paragraph: LogicalId) => readonly SplitPoint[];
  readonly reads: () => number;
} {
  let reads = 0;
  return {
    pointsOf: (paragraph) => {
      reads += 1;
      return paragraph === GONE ? [] : points(Number(paragraph.slice(1)));
    },
    reads: () => reads,
  };
}

/**
 * A child array of `count` paragraphs, with a record for each and for a paragraph an undo
 * unlisted. With `ownBlocks`, each entry follows a removed entry, as a split of a paragraph an
 * undo then unlists leaves it, so each is a block of its own; an entry `relisted` names sits
 * right before a removed entry of its own as well, as an undo lists a paragraph again.
 */
function listing(
  count: number,
  ownBlocks: boolean,
  relisted: (at: number) => boolean = () => false
): { doc: Y.Doc; items: Y.Item[] } {
  const doc = new Y.Doc();
  const nodes = doc.getMap<unknown>(PACKAGE_NODES_KEY);
  // The records come first: an entry an undo lists again is newer than its record.
  nodes.set(GONE, new Y.Map());
  for (let at = 0; at < count; at += 1) nodes.set(id(at), new Y.Map());
  const children = doc.getArray<string>('children');
  if (ownBlocks) {
    doc.transact(() => {
      for (let at = 0; at < count; at += 1) {
        children.push(['removed']);
        if (relisted(at)) {
          children.push(['removed']);
          children.insert(children.length - 1, [id(at)]);
        } else children.push([id(at)]);
      }
    });
    doc.transact(() => {
      for (let at = children.length - 1; at >= 0; at -= 1) {
        if (children.get(at) === 'removed') children.delete(at, 1);
      }
    });
  } else {
    // One insert each, after the one before: every entry follows the one before it.
    for (let at = 0; at < count; at += 1) children.insert(at, [id(at)]);
  }
  const items: Y.Item[] = [];
  for (let item = firstItem(children); item; item = item.right) items.push(item);
  return { doc, items };
}

test('a listing without a paragraph whose split source is gone reads each paragraph once', () => {
  const { doc, items } = listing(20_000, false);
  const { pointsOf, reads } = counted(() => []);
  expect(relistedSourceRanks(items, doc, pointsOf, null, 0)).toBeNull();
  expect(reads()).toBe(20_000);
});

test('a listing with such a paragraph reads each block once more', () => {
  const count = 20_000;
  const { doc, items } = listing(count, false);
  // The last paragraph lost its split source, so the check reads every paragraph.
  const { pointsOf, reads } = counted((at) =>
    at === count - 1
      ? [
          { source: id(0), at: '1:1' },
          { source: GONE, at: '1:2' },
        ]
      : []
  );
  relistedSourceRanks(items, doc, pointsOf, null, 0);
  // One read per paragraph to find such a paragraph, then one per block: here one block.
  expect(reads()).toBe(count + 1);
});

test('many short runs of moving blocks are ordered with a bounded read per block', () => {
  // Runs of four: the first block lost its split source and names the last one; each other
  // block was split off the block before it.
  const readsFor = (count: number): number => {
    const { doc, items } = listing(count, true, (at) => at % 4 === 3);
    const { pointsOf, reads } = counted((at) =>
      at % 4 === 0
        ? [
            { source: id(at + 3), at: '1:1' },
            { source: GONE, at: '1:2' },
          ]
        : [{ source: id(at - 1), at: '1:3' }]
    );
    const ranks = relistedSourceRanks(items, doc, pointsOf, null, 0);
    expect(ranks?.size).toBe(count);
    // The first block of each run goes after the last one.
    expect(ranks?.get(id(0))?.rank).toBe(3);
    expect(ranks?.get(id(3))?.rank).toBe(2);
    return reads();
  };
  // Eight times the blocks, at most eight times the reads: no block's reads grow with the
  // listing.
  expect(readsFor(8_000)).toBeLessThanOrEqual(8 * readsFor(1_000));
  expect(readsFor(1_000)).toBeLessThanOrEqual(4 * 1_000);
});

test(`a run longer than ${MAX_RELISTED_RUN_BLOCKS} blocks stays as it is, with a bounded read per block`, () => {
  // Every other block lost its split source and names the last block; each block between
  // was split off the block before it. The run from the first block spans the whole listing.
  const readsFor = (count: number): number => {
    const { doc, items } = listing(count, true, (at) => at === count - 1);
    const { pointsOf, reads } = counted((at) =>
      at % 2 === 0 && at !== count - 1
        ? [
            { source: id(count - 1), at: '1:1' },
            { source: GONE, at: '1:2' },
          ]
        : [{ source: id(at - 1), at: '1:4' }]
    );
    const ranks = relistedSourceRanks(items, doc, pointsOf, null, 0);
    // Only the last blocks, which fit in one run, move.
    expect(ranks?.has(id(0))).toBe(false);
    expect(ranks?.size ?? 0).toBeLessThanOrEqual(MAX_RELISTED_RUN_BLOCKS);
    return reads();
  };
  const count = 8_001;
  // Each run read stops at the limit, so each block costs at most that many reads.
  expect(readsFor(count)).toBeLessThanOrEqual((MAX_RELISTED_RUN_BLOCKS + 2) * count);
});
