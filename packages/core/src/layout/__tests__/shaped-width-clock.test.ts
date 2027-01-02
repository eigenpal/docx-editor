import { describe, expect, test } from 'bun:test';
import { createShapedWidthClock } from '../shaped-width-clock.ts';

describe('the widths that one measurer keeps', () => {
  test('have a budget for their count and for the text they hold', () => {
    const cache = new Map<string, number>();
    const keep = createShapedWidthClock(4, 10);
    keep(cache, 'aaaa', 1);
    keep(cache, 'bbbb', 2);
    keep(cache, 'cccc', 3);
    expect([...cache.keys()]).toEqual(['bbbb', 'cccc']);
    for (const text of ['d', 'e', 'f']) keep(cache, text, 4);
    expect([...cache.keys()]).toEqual(['cccc', 'd', 'e', 'f']);
    keep(cache, 'a text past the whole budget', 5);
    expect([...cache.keys()]).toEqual(['cccc', 'd', 'e', 'f']);
    for (let index = 0; index < 20; index += 1) keep(cache, `${index}`, index);
    expect([...cache.keys()]).toEqual(['16', '17', '18', '19']);
  });
});
