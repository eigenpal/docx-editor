/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An adoption can leave copies in another order than the editor showed. The write then moves
// those characters, and never types them again as new text.

import { describe, expect, test } from 'bun:test';
import type { LogicalId } from '../document/identity.ts';
import { keepShownOrder, shownOrder } from '../document/paragraph-text-adopted-order.ts';
import type { Token } from '../document/paragraph-text-diff.ts';
import type { FollowingText, ShownText } from '../document/paragraph-text-follow.ts';
import type { TextIdentities } from '../document/paragraph-text-identity.ts';
import { ORIGIN_KEY } from '../document/paragraph-text-moves.ts';

/** One token for each UTF-16 unit, at its place in the shared text. */
const tokens = (text: string): Token[] =>
  text.split('').map((insert, position) => ({
    key: insert,
    strong: insert,
    insert,
    attributes: {},
    position,
  }));
const ids = (...clocks: number[]): string[] => clocks.map((clock) => `1:${clock}`);

/** The write from `stored`, without its `hidden` positions, to `after`. */
function write(
  order: string[],
  stored: string,
  identities: string[],
  after: string,
  hidden: number[] = []
) {
  const all = tokens(stored);
  const before = all.filter(({ position }) => !hidden.includes(position!));
  const kept = keepShownOrder(order, before, all, identities, tokens(after));
  if (!kept) return null;
  let text = '';
  for (const step of kept.steps) {
    if (step.op === 'eq') expect(before[step.before]!.key).toBe(kept.after[step.after]!.key);
    if (step.op !== 'del') text += kept.after[step.after]!.insert as string;
  }
  expect(text).toBe(after);
  const typed = kept.steps.flatMap((step) =>
    step.op === 'ins' && !kept.after[step.after]!.attributes[ORIGIN_KEY]
      ? [kept.after[step.after]!.insert]
      : []
  );
  return { ...kept, typed: typed.join('') };
}

describe('the order an edit keeps', () => {
  test('the usual script is right when the order agrees', () => {
    expect(write(ids(0, 1, 2), 'abc', ids(0, 1, 2), 'abXc')).toBeNull();
  });

  test('a character in another place is moved, and only the typed one is new', () => {
    const kept = write(ids(2, 0, 1), 'abc', ids(0, 1, 2), 'cXab')!;
    expect(kept.typed).toBe('X');
    expect(kept.copied).toEqual(ids(2));
    expect(kept.left).toEqual([2]);
  });

  test('a shown character whose copy is hidden keeps its identity', () => {
    const kept = write(ids(0, 1, 2), 'abc', ids(0, 1, 2), 'abcX', [1])!;
    expect(kept.typed).toBe('X');
    expect(kept.copied).toEqual(ids(1));
    expect(kept.left).toEqual([]);
  });

  test('characters that moved together name one origin, others their own', () => {
    const kept = write(ids(5, 6, 9, 0), 'axyz', ids(0, 5, 6, 9), 'xyza')!;
    // The longest part stays: `a` moves behind it.
    expect(kept.copied).toEqual(ids(0));
    const apart = write(ids(5, 6, 9, 0, 1, 2, 3), 'abcdxyz', ids(0, 1, 2, 3, 5, 6, 9), 'xyzabcd')!;
    expect(apart.copied).toEqual(ids(5, 6, 9));
    const origins = apart.after.slice(0, 3).map((token) => token.attributes[ORIGIN_KEY]);
    expect(origins).toEqual(ids(5, 5, 9));
  });

  test('deleted text is not kept', () => {
    const kept = write(ids(2, 0, 1), 'abc', ids(0, 1, 2), 'cb')!;
    expect(kept.typed).toBe('');
    expect(kept.steps.filter(({ op }) => op === 'del')).toHaveLength(2);
  });

  test('one half of a surrogate pair is never kept alone', () => {
    // Both emoji share their first half.
    const kept = write(ids(2, 0, 1), '\u{1f600}c', ids(0, 1, 2), 'c\u{1f601}')!;
    expect(kept.typed).toBe('\u{1f601}');
    expect(kept.copied.every((identity) => identity === '1:2')).toBe(true);
  });
});

test('the shown order has following text at its place, and no hidden character', () => {
  const typed: FollowingText = {
    source: 'p' as LogicalId,
    after: '1:0',
    before: false,
    positions: [10],
    identities: ['5:0'],
    items: ['9:10'],
  };
  const shown: ShownText = {
    identities: {
      ids: ids(0, 1, 2),
      items: [],
      origins: [],
      nodes: new Map(),
      typedBefore: new Map(),
      beyond: new Map(),
    } as unknown as TextIdentities,
    hidden: new Set([1]),
    incoming: [typed],
  };
  expect(shownOrder(shown)).toEqual(['1:0', '5:0', '1:2']);
});
