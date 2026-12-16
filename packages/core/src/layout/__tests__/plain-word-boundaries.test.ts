import { test, expect } from 'bun:test';
import { wordBoundaries } from '../cjk-line-break.ts';
import { lineEndAt } from '../paragraph-space-shrink.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { placeableContentSuffixes } from '../paragraph-piece-metrics.ts';

const piece = (text: string) => ({
  text,
  start: 0,
  end: text.length,
  style: DEFAULT_RUN_STYLE,
  props: [],
});

test('plain text splits at each space, including adjacent and trailing spaces', () => {
  for (const ideographic of [false, true]) {
    expect(wordBoundaries('', ideographic)).toEqual([0]);
    expect(wordBoundaries(' one  two ', ideographic)).toEqual([1, 5, 6, 10]);
    expect(wordBoundaries('číslo\u00a01 два', ideographic)).toEqual([8, 11]);
    expect(wordBoundaries('a\u200b b', ideographic)).toEqual([3, 4]);
    expect(wordBoundaries('a—b', ideographic)).toEqual([2, 3]);
  }
  expect(wordBoundaries('中文', true)).toEqual([1, 2]);
  expect(wordBoundaries('𠀀𠀁', true)).toEqual([2, 4]);
});

test('line ends and following content cross run boundaries at breaks and tabs', () => {
  for (const delimiter of ['\n', '\t', '']) {
    const pieces = [piece('word  '), piece('  ' + delimiter + 'more  ')];
    const ends = lineEndAt(pieces);
    expect(ends(0, 4)).toBe(Boolean(delimiter));
    expect(ends(1, 6 + delimiter.length)).toBe(true);
    const follows = placeableContentSuffixes(pieces);
    expect(follows(0, 4)).toBe(delimiter !== '\n');
    expect(follows(1, 6 + delimiter.length)).toBe(false);
  }
});
