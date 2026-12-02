/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The old text a split moved aligns with the new paragraphs after the split paragraph, as late
// as it can: a split moves the end of the old text.

import { describe, expect, test } from 'bun:test';
import { alignToEnd } from '../document/paragraph-text-split-diff.ts';

const keys = (value: string) => value.split('').map((char) => `c${char}`);

describe('the alignment of the moved end', () => {
  test('a delimiter that occurs twice moves as its later occurrence', () => {
    // "; two; three" split before "; three", the first delimiter trimmed.
    const pairs = alignToEnd(keys('; two; three'), keys('; three'), { cells: 1 << 20 });
    expect(pairs.map(([before]) => before)).toEqual([5, 6, 7, 8, 9, 10, 11]);
  });

  test('letters between new text match as late as they can', () => {
    const pairs = alignToEnd(keys('ab'), keys('aXbYb'), { cells: 1 << 20 });
    expect(pairs).toEqual([
      [0, 0],
      [1, 4],
    ]);
  });

  test('a full alignment costs its table, and without the budget only the common end pairs', () => {
    const budget = { cells: 100 };
    expect(alignToEnd(keys('abXcd'), keys('aYbcd'), budget)).toEqual([
      [0, 0],
      [1, 2],
      [3, 3],
      [4, 4],
    ]);
    // The common end "cd" is free; "abX" against "aYb" costs 3 by 3.
    expect(budget.cells).toBe(100 - 9);
    const poor = { cells: 8 };
    expect(alignToEnd(keys('abXcd'), keys('aYbcd'), poor)).toEqual([
      [3, 3],
      [4, 4],
    ]);
    expect(poor.cells).toBe(8);
  });
});
