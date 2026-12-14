/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { describe, expect, test } from 'bun:test';
import {
  compactCardTop,
  stackRailCards,
  stackReviewColumn,
  stackReviewPositions,
  withDraftSlot,
  type RailStackEntry,
} from '../review/rail-stack.ts';

/** Cards 100px tall, folded 20px, 10px apart, one point per pixel. */
const options = (collapseAfterPx = 1000) => ({
  gap: 10,
  scale: 1,
  collapseAfterPx,
  heightOf: (_entry: RailStackEntry, folded: boolean) => (folded ? 20 : 100),
  collapsible: (entry: RailStackEntry) => entry.key !== 'compose',
});

const tops = (entries: readonly RailStackEntry[], collapseAfterPx?: number) => {
  const { positions } = stackRailCards(entries, options(collapseAfterPx));
  return entries.map((entry) => positions.get(entry.key));
};

describe('stackReviewColumn', () => {
  const column = {
    expanded: true,
    gap: 8,
    scale: 1,
    heights: new Map<string, number>(),
    draftAnchorY: null,
  };

  test('a marker strip skips the entire stack, including its draft', () => {
    const item = {
      key: 'hidden',
      get anchorY(): number {
        throw new Error('A hidden column read a card position');
      },
    };
    expect(stackReviewColumn([item], { ...column, expanded: false, draftAnchorY: 0 })).toEqual({
      positions: new Map(),
      collapsed: new Set(),
      overflow: 0,
      bottom: 0,
    });
  });

  test('only an unmeasured, unfolded slot needs an estimate from its text', () => {
    const measured = {
      key: 'known',
      anchorY: 0,
      get text(): string {
        throw new Error('An existing height must take precedence');
      },
    };
    const entries = [
      measured,
      { key: 'replacement', anchorY: 0, text: 'a', replacedText: 'x'.repeat(36) },
      { key: 'long', anchorY: 0, text: 'x'.repeat(400) },
      {
        key: 'folded',
        anchorY: 0,
        get text(): string {
          throw new Error('A folded slot needs no estimate');
        },
      },
    ];
    const result = stackReviewColumn(entries, { ...column, heights: new Map([['known', 210]]) });
    // The replacement occupies two lines. The long summary stops at six.
    expect([...result.positions.values()]).toEqual([0, 218, 330, 522]);
    expect([...result.collapsed]).toEqual(['folded']);
    expect(result.bottom).toBe(586);
  });
});

describe('stackRailCards', () => {
  test('without an open card, cards run top-down from their text', () => {
    const entries = [
      { key: 'a', anchorY: 0 },
      { key: 'b', anchorY: 0 },
      { key: 'c', anchorY: 500 },
    ];
    expect(tops(entries)).toEqual([0, 110, 500]);
  });

  test('the open card stays at its text, and the cards around it make room', () => {
    const entries = [
      { key: 'a', anchorY: 300 },
      { key: 'b', anchorY: 300 },
      { key: 'c', anchorY: 300, isActive: true },
      { key: 'd', anchorY: 300 },
    ];
    // Top-down, `c` would sit at 520, a whole card's run below its text.
    expect(tops(entries)).toEqual([80, 190, 300, 410]);
  });

  test('both open halves of a replacement stay together under the first one', () => {
    const entries = [
      { key: 'a', anchorY: 300 },
      { key: 'deleted', anchorY: 300, isActive: true },
      { key: 'added', anchorY: 300, isActive: true },
    ];
    expect(tops(entries)).toEqual([190, 300, 410]);
  });

  test('a card pushed far above its text folds and sits nearer to it', () => {
    const entries = [
      { key: 'a', anchorY: 1000 },
      { key: 'b', anchorY: 1000 },
      { key: 'c', anchorY: 1000, isActive: true },
    ];
    const result = stackRailCards(entries, options(100));
    // Folded, `b` would end only 30 above its text, so it stays full. `a` would end 140
    // above even folded, so it folds.
    expect([...result.collapsed]).toEqual(['a']);
    expect(entries.map((entry) => result.positions.get(entry.key))).toEqual([860, 890, 1000]);
  });

  test('a folded card measured at its folded height stays folded', () => {
    const entries = [
      { key: 'a', anchorY: 1000 },
      { key: 'b', anchorY: 1000 },
      { key: 'c', anchorY: 1000, isActive: true },
    ];
    const first = stackRailCards(entries, options(100));
    // The rail measures the folded card and reports that height as its full one.
    const second = stackRailCards(entries, {
      ...options(100),
      heightOf: ({ key }, folded) => (folded || first.collapsed.has(key) ? 20 : 100),
    });
    expect([...second.collapsed]).toEqual([...first.collapsed]);
    expect(second.positions).toEqual(first.positions);
  });

  test('a custom card taller than the folded header keeps its gap in either direction', () => {
    const entries = [
      { key: 'a', anchorY: 500 },
      { key: 'b', anchorY: 500, isActive: true },
      { key: 'c', anchorY: 500 },
      { key: 'd', anchorY: 500 },
    ];
    const result = stackRailCards(entries, {
      ...options(15),
      measuredHeights: new Map([
        ['a', 140],
        ['c', 185],
      ]),
    });
    expect([...result.collapsed].sort()).toEqual(['a', 'c', 'd']);
    expect(entries.map((entry) => result.positions.get(entry.key))).toEqual([350, 500, 610, 805]);
    expect(result.bottom).toBe(825);
  });

  test('the open card and the compose box never fold', () => {
    const entries = [
      { key: 'compose', anchorY: 1000 },
      { key: 'b', anchorY: 0, isActive: true },
      { key: 'c', anchorY: 0, isActive: true },
    ];
    const result = stackRailCards(entries, options(10));
    expect(result.collapsed.size).toBe(0);
  });

  test('an open draft stays at its line after earlier comments', () => {
    const roots = [
      { key: 'a', anchorY: 40 },
      { key: 'b', anchorY: 60 },
    ];
    expect(withDraftSlot(roots, 'compose', null)).toBe(roots);
    const entries = withDraftSlot(roots, 'compose', 80);
    expect(tops(entries)).toEqual([-140, -30, 80]);
    expect(stackRailCards(entries, options()).overflow).toBe(140);
  });

  test('a draft shares the line with an open card ahead of the other comments', () => {
    const entries = withDraftSlot(
      [
        { key: 'a', anchorY: 40, isActive: true },
        { key: 'b', anchorY: 40 },
        { key: 'c', anchorY: 40 },
      ],
      'compose',
      40
    );
    expect(entries.map((entry) => entry.key)).toEqual(['a', 'compose', 'b', 'c']);
    expect(tops(entries)).toEqual([40, 150, 260, 370]);
  });

  test('a card without geometry keeps its place beside its neighbors', () => {
    expect(
      tops([
        { key: 'a', anchorY: null },
        { key: 'b', anchorY: 200, isActive: true },
        { key: 'c', anchorY: null },
      ])
    ).toEqual([90, 200, 310]);
  });

  test('the public hooks keep an open placement at its anchor', () => {
    const placements = [
      { key: 'a', anchorY: 0, isActive: false },
      { key: 'b', anchorY: 0, isActive: true },
    ];
    const heights = new Map([['a', 50]]);
    const positions = stackReviewPositions(placements, heights, {
      gap: 10,
      scale: 1,
      defaultHeight: 100,
    });
    expect([positions.get('a'), positions.get('b')]).toEqual([-60, 0]);
  });

  test('an open card without geometry pins nothing', () => {
    expect(
      tops([
        { key: 'a', anchorY: 0 },
        { key: 'b', anchorY: null, isActive: true },
      ])
    ).toEqual([0, 110]);
  });
});

test('preceding cards above the first page reserve their exact overflow at any zoom', () => {
  const full = stackRailCards(
    [
      { key: 'first', anchorY: 10 },
      { key: 'active', anchorY: 20, isActive: true },
    ],
    { ...options(), scale: 2 }
  );
  expect(full.overflow).toBe(70);
  expect(full.bottom).toBe(140);
  expect(full.positions.get('active')).toBe(20);
  expect(stackRailCards([], options()).overflow).toBe(0);
});

test('a compact card clears a draft only when they overlap', () => {
  expect(compactCardTop(null, 50, 20, 100, 8)).toBeNull();
  expect(compactCardTop(40, null, 20, 100, 8)).toBe(40);
  expect(compactCardTop(22, 50, 20, 100, 8)).toBe(22);
  expect(compactCardTop(23, 50, 20, 100, 8)).toBe(158);
  expect(compactCardTop(50, 50, 20, 100, 8)).toBe(158);
  expect(compactCardTop(200, 50, 20, 100, 8)).toBe(200);
});
