import { describe, expect, test } from 'bun:test';
import { backspaceBoundary, backspaceStepsBetween } from '../grapheme.ts';

describe('backspaceBoundary', () => {
  test('takes an emoji cluster whole', () => {
    for (const emoji of ['\u{1F600}', '\u{1F44D}\u{1F3FD}', '\u{1F1F7}\u{1F1FA}', '❤️']) {
      expect(backspaceBoundary(`a${emoji}`, 1 + emoji.length)).toBe(1);
    }
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    expect(backspaceBoundary(`a${family}`, 1 + family.length)).toBe(1);
    expect(backspaceBoundary('a1️⃣', 4)).toBe(1);
  });

  test('takes one code point from any other cluster', () => {
    expect(backspaceBoundary('aकि', 3)).toBe(2);
    expect(backspaceBoundary('aé', 3)).toBe(2);
    expect(backspaceBoundary('abc', 3)).toBe(2);
    // A supplementary letter with a mark loses the mark, and the letter after that as a pair.
    expect(backspaceBoundary('a\u{10900}́', 4)).toBe(3);
    expect(backspaceBoundary('a\u{10900}', 3)).toBe(1);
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
    expect(backspaceStepsBetween('कि', 0, 2)).toBe(2);
    expect(backspaceStepsBetween('abc', 1, 1)).toBe(0);
  });
});
