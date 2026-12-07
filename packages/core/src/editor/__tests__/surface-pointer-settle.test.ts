// Whether a settled pointer gesture is final for the format painter (#2607).

import { describe, expect, test } from 'bun:test';
import { gestureSettledFinal } from '../surface-pointer-settle.ts';

const at = (offset: number, paragraphId = 'p1') => ({ paragraphId, offset });
const range = (from: number, to: number) => ({ from: at(from), to: at(to) });
const selection = (anchor: number, head: number) => ({ anchor: at(anchor), head: at(head) });

describe('gestureSettledFinal', () => {
  test('a click or a word that the release left unchanged is not final', () => {
    const word = { granularity: 'word' as const, anchorRange: range(2, 6) };
    expect(gestureSettledFinal(word, selection(2, 6), false)).toBe(false);
    expect(gestureSettledFinal(word, selection(6, 2), false)).toBe(false);
    const caret = { granularity: 'character' as const, anchorRange: range(3, 3) };
    expect(gestureSettledFinal(caret, selection(3, 3), false)).toBe(false);
  });

  test('a drag, a paragraph click, a cell selection, and a marked press are final', () => {
    const caret = { granularity: 'character' as const, anchorRange: range(3, 3) };
    expect(gestureSettledFinal(caret, selection(3, 9), false)).toBe(true);
    const paragraph = { granularity: 'paragraph' as const, anchorRange: range(0, 9) };
    expect(gestureSettledFinal(paragraph, selection(0, 9), false)).toBe(true);
    expect(gestureSettledFinal(caret, selection(3, 3), true)).toBe(true);
    const marked = { ...caret, pressed: 'final' as const };
    expect(gestureSettledFinal(marked, selection(3, 3), false)).toBe(true);
  });

  test('compares with what the press selected, which an atomic control can widen', () => {
    const word = {
      granularity: 'word' as const,
      anchorRange: range(2, 6),
      pressed: selection(2, 9),
    };
    expect(gestureSettledFinal(word, selection(2, 9), false)).toBe(false);
    expect(gestureSettledFinal(word, selection(2, 6), false)).toBe(true);
  });
});
