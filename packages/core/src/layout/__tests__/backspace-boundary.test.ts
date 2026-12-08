import { describe, expect, test } from 'bun:test';
import {
  backspaceBoundary,
  backspaceStepsBetween,
  deleteStepsBetween,
  resetGraphemeBoundary,
  setGraphemeBoundary,
} from '../grapheme.ts';

describe('backspaceBoundary', () => {
  test('takes an emoji cluster whole', () => {
    for (const emoji of [
      '\u{1F600}',
      '\u{1F44D}\u{1F3FD}',
      '\u{1F1F7}\u{1F1FA}',
      '\u{2764}\u{FE0F}',
    ]) {
      expect(backspaceBoundary(`a${emoji}`, 1 + emoji.length)).toBe(1);
    }
    const family = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';
    expect(backspaceBoundary(`a${family}`, 1 + family.length)).toBe(1);
    expect(backspaceBoundary('a1\u{FE0F}\u{20E3}', 4)).toBe(1);
  });

  test('takes one code point from any other cluster', () => {
    expect(backspaceBoundary('a\u{915}\u{93F}', 3)).toBe(2);
    expect(backspaceBoundary('ae\u{301}', 3)).toBe(2);
    expect(backspaceBoundary('abc', 3)).toBe(2);
    // A supplementary letter with a mark loses the mark, and the letter after that as a pair.
    expect(backspaceBoundary('a\u{10900}\u{301}', 4)).toBe(3);
    expect(backspaceBoundary('a\u{10900}', 3)).toBe(1);
  });

  test('takes one code point from a conjunct with a joiner, which is not an emoji', () => {
    // Devanagari KA, VIRAMA, ZERO WIDTH JOINER: a half form, one cluster.
    expect(backspaceBoundary('a\u{915}\u{94D}\u{200D}', 4)).toBe(3);
  });

  test('never splits a surrogate pair under a code-unit boundary', () => {
    setGraphemeBoundary({
      segment: (text) =>
        Array.from({ length: text.length }, (_, index) => ({
          index,
          text: text[index]!,
          utf16From: index,
          utf16To: index + 1,
        })),
    });
    try {
      expect(backspaceBoundary('a\u{1F600}', 3)).toBe(1);
      expect(backspaceBoundary('a\u{10900}', 3)).toBe(1);
    } finally {
      resetGraphemeBoundary();
    }
  });

  test('reads a long marked cluster in linear time', () => {
    const cluster = `a${'\u{301}'.repeat(20_000)}`;
    const started = performance.now();
    expect(backspaceStepsBetween(cluster, 0, cluster.length)).toBe(20_001);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test('a skin-tone modifier after a letter goes on its own', () => {
    expect(backspaceBoundary('tone\u{1F3FD}', 6)).toBe(4);
    expect(backspaceBoundary('Hi \u{1F3FB}', 5)).toBe(3);
  });

  test('stays within the text', () => {
    expect(backspaceBoundary('', 0)).toBe(0);
    expect(backspaceBoundary('ab', 0)).toBe(0);
    expect(backspaceBoundary('ab', 9)).toBe(1);
  });
});

describe('backspaceStepsBetween', () => {
  test('counts one press per emoji and one per mark', () => {
    expect(backspaceStepsBetween('x\u{1F600}\u{1F44D}\u{1F3FD}y', 0, 8)).toBe(4);
    expect(backspaceStepsBetween('\u{915}\u{93F}', 0, 2)).toBe(2);
    expect(backspaceStepsBetween('abc', 1, 1)).toBe(0);
  });

  test('counts one Delete press per cluster', () => {
    expect(deleteStepsBetween('abe\u0301cd', 2, 4)).toBe(1);
    expect(deleteStepsBetween('x\u{1F600}\u{1F44D}\u{1F3FD}y', 0, 8)).toBe(4);
  });
});
