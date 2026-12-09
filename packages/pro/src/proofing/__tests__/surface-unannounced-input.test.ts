/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { describe, expect, test } from 'bun:test';
import { changedMiddle, growToNamed, growToWords } from '../surface-unannounced-input.ts';

describe('growToNamed', () => {
  // Model "a seperate b", painted "a separate b": the minimal diff replaces [4, 5) with "a".
  test('grows a one-letter diff to the whole fix that the event names', () => {
    expect(growToNamed('a separate b', 4, 5, 'a', 'separate')).toEqual({
      start: 2,
      end: 10,
      text: 'separate',
    });
  });

  test('keeps the diff when the named text does not cover it', () => {
    expect(growToNamed('a separate b', 4, 5, 'a', 'other')).toBeNull();
    expect(growToNamed('a separate b', 4, 5, 'a', '')).toBeNull();
  });

  // Model "teh x", painted "the x": the diff is [1, 3) -> "he"; the fix is "the".
  test('grows when the fix starts at the paragraph start', () => {
    expect(growToNamed('the x', 1, 3, 'he', 'the')).toEqual({ start: 0, end: 3, text: 'the' });
  });

  // Model "ab", painted "abc": an insertion at 2; the named text "bc" covers it.
  test('grows an insertion to the named text', () => {
    expect(growToNamed('abc', 2, 2, 'c', 'bc')).toEqual({ start: 1, end: 2, text: 'bc' });
  });
});

describe('growToWords', () => {
  test('a swapped pair of letters grows to the whole word', () => {
    // Model "I recieve it", painted "I receive it": the diff replaces [5, 7) "ie" with "ei".
    expect(growToWords('I receive it', 5, 7, 'ei')).toEqual({ start: 2, end: 9, text: 'receive' });
  });

  test('a deletion between words keeps the final text', () => {
    // Model "a the the b", painted "a the b": the diff deletes [5, 9) " the".
    const grown = growToWords('a the b', 5, 9, '');
    const model = 'a the the b';
    expect(model.slice(0, grown.start) + grown.text + model.slice(grown.end)).toBe('a the b');
  });
});

describe('changedMiddle', () => {
  test('is null when the texts are equal', () => {
    expect(changedMiddle('abc', 'abc')).toBeNull();
  });
  test('finds the replaced middle', () => {
    expect(changedMiddle('I recieve it', 'I receive it')).toEqual({ start: 5, end: 7, text: 'ei' });
  });
  test('finds an insertion and a deletion', () => {
    expect(changedMiddle('ab', 'abc')).toEqual({ start: 2, end: 2, text: 'c' });
    expect(changedMiddle('a the the b', 'a the b')).toEqual({ start: 6, end: 10, text: '' });
  });
  test('does not overlap the prefix and suffix in repeated letters', () => {
    expect(changedMiddle('aa', 'aaa')).toEqual({ start: 2, end: 2, text: 'a' });
  });
});
