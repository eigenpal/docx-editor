// Grapheme boundary tests (interactive-paginated-editing 3.3).

import { describe, expect, test, afterEach } from 'bun:test';
import {
  GRAPHEME_SEGMENTER_LOCALE,
  graphemeCount,
  graphemeOffsetToUtf16,
  intlGraphemeBoundary,
  isIntlSegmenterAvailable,
  resetGraphemeBoundary,
  segmentGraphemes,
  setGraphemeBoundary,
  utf16OffsetToGrapheme,
} from '../grapheme.ts';

afterEach(() => resetGraphemeBoundary());

describe('Intl.Segmenter grapheme boundary', () => {
  test('uses invariant und locale and is available in this runtime', () => {
    expect(isIntlSegmenterAvailable()).toBe(true);
    expect(GRAPHEME_SEGMENTER_LOCALE).toBe('und');
  });

  test('replaceable boundary hook is used by segmentGraphemes', () => {
    setGraphemeBoundary({
      segment: () => [{ index: 0, text: 'X', utf16From: 0, utf16To: 1 }],
    });
    expect(graphemeCount('anything')).toBe(1);
    resetGraphemeBoundary();
    expect(graphemeCount('ab')).toBe(2);
  });

  test('default boundary segments combining marks and surrogate pairs as one grapheme', () => {
    expect(segmentGraphemes('e\u0301')).toHaveLength(1);
    expect(segmentGraphemes('😀')).toHaveLength(1);
    expect(intlGraphemeBoundary.segment('')).toEqual([]);
  });

  test('changing the boundary invalidates the utf16 index, not just the segment memo', () => {
    // Independent review proved this cache survived both boundary switches: with a
    // one-grapheme boundary warm, utf16OffsetToGrapheme('wxyz', 3) answered 0 and
    // KEPT answering 0 after resetGraphemeBoundary() instead of the correct 3 —
    // a wrong utf16<->grapheme mapping, i.e. wrong caret and selection offsets.
    setGraphemeBoundary({
      segment: (text: string) => [{ index: 0, text, utf16From: 0, utf16To: text.length }],
    });
    expect(utf16OffsetToGrapheme('wxyz', 3)).toBe(0);
    resetGraphemeBoundary();
    expect(utf16OffsetToGrapheme('wxyz', 3)).toBe(3);
  });

  test('the utf16 index maps astral text by grapheme, not by code unit', () => {
    expect(utf16OffsetToGrapheme('abcd', 3)).toBe(3);
    // A surrogate pair is two UTF-16 units but one grapheme, so offset 2 is grapheme 1.
    expect(utf16OffsetToGrapheme('\u{1F600}x', 2)).toBe(1);
  });
});

test('printable ASCII, CRLF, and mixed clusters match the native segmenter', () => {
  const intl = new Intl.Segmenter('und', { granularity: 'grapheme' });
  const printable = Array.from({ length: 95 }, (_, i) => String.fromCharCode(i + 32)).join('');
  for (const text of ['', printable, 'a\r\nb', 'A\u0301BC', '1\ufe0f\u20e3', 'abc👨‍👩‍👧‍👦']) {
    const expected = Array.from(intl.segment(text), ({ segment, index }, i) => ({
      index: i,
      text: segment,
      utf16From: index,
      utf16To: index + segment.length,
    }));
    expect(segmentGraphemes(text)).toEqual(expected);
  }
});

test('selection offsets clamp at both ends and stay outside joined characters', () => {
  for (const text of ['', 'Hello ~!', 'ab\r\ncd', 'a\u0301bc', 'x👩🏽‍💻y']) {
    const intl = new Intl.Segmenter('und', { granularity: 'grapheme' });
    const starts = Array.from(intl.segment(text), ({ index }) => index);
    starts.push(text.length);
    expect(graphemeOffsetToUtf16(text, -1)).toBe(0);
    expect(utf16OffsetToGrapheme(text, -1)).toBe(0);
    for (const [i, start] of starts.entries()) {
      expect(graphemeOffsetToUtf16(text, i)).toBe(start);
      const end = starts[i + 1] ?? text.length + 1;
      for (let offset = start; offset < end; offset += 1) {
        expect(utf16OffsetToGrapheme(text, offset)).toBe(i);
      }
    }
    expect(graphemeOffsetToUtf16(text, starts.length)).toBe(text.length);
    expect(utf16OffsetToGrapheme(text, text.length + 1)).toBe(starts.length - 1);
  }
});
