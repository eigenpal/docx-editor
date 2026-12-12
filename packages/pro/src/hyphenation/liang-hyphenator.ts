/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Liang's hyphenation algorithm over TeX hyphenation patterns.
//
// A pattern is a letter sequence with digits between its letters, such as `.ab3a` or `n1d`.
// `.` marks a word edge. Every pattern that occurs in a word sets a value between two
// letters, and the largest value wins. An odd value allows a hyphen there. A list of
// exceptions gives the points of whole words. The algorithm never reads file-derived numbers
// as bounds: it walks a word of bounded length against the fixed patterns of a language.

import type { Hyphenator } from '@docx-editor.dev/core/layout';

/**
 * The Liang pattern data of one language, in the form that TeX hyphenation pattern files hold:
 * patterns such as `.ab3a` or `n1d`, and exception words such as `Ant-wer-pen`.
 * `scripts/hyphenation/generate-patterns.mjs` writes the workspace pattern files in this form, as JSON.
 *
 * @public
 */
export interface HyphenationPatternData {
  /** The fewest letters before the first hyphen of a word. */
  readonly leftMin: number;
  /** The fewest letters after the last hyphen of a word. */
  readonly rightMin: number;
  /** Space-separated Liang patterns. */
  readonly patterns: string;
  /** Space-separated words with their hyphens, such as `Ant-wer-pen`. */
  readonly exceptions: string;
}

/**
 * A longer word is not hyphenated. Compounds can be long, so the cap is well above the longest
 * dictionary word. It bounds the work for one word, which comes from the document.
 */
const MAX_WORD_LENGTH = 160;
const DIGIT = /\d/;

function compile(data: HyphenationPatternData) {
  const patterns = new Map<string, Uint8Array>();
  let longest = 0;
  for (const pattern of data.patterns.split(' ')) {
    if (pattern.length === 0) continue;
    let letters = '';
    const values: number[] = [0];
    for (const char of pattern) {
      if (DIGIT.test(char)) values[values.length - 1] = Number(char);
      else {
        letters += char;
        values.push(0);
      }
    }
    patterns.set(letters, Uint8Array.from(values));
    longest = Math.max(longest, letters.length);
  }
  const exceptions = new Map<string, readonly number[]>();
  for (const entry of data.exceptions.split(' ')) {
    if (entry.length === 0) continue;
    const points: number[] = [];
    let word = '';
    for (const char of entry) {
      if (char === '-') points.push(word.length);
      else word += char;
    }
    exceptions.set(word.toLowerCase(), points);
  }
  return { patterns, longest, exceptions };
}

/** A hyphenator for the patterns of one language. @internal */
export function createHyphenator(data: HyphenationPatternData): Hyphenator {
  const { patterns, longest, exceptions } = compile(data);
  const leftMin = Math.max(1, data.leftMin);
  const rightMin = Math.max(1, data.rightMin);
  return {
    points(word) {
      if (word.length < leftMin + rightMin || word.length > MAX_WORD_LENGTH) return [];
      const lower = word.toLowerCase();
      // A letter whose lowercase form has another length moves every offset after it.
      if (lower.length !== word.length) return [];
      const exception = exceptions.get(lower);
      if (exception)
        return exception.filter((point) => point >= leftMin && point <= word.length - rightMin);
      const text = `.${lower}.`;
      const values = new Uint8Array(text.length + 1);
      for (let start = 0; start < text.length; start++) {
        const last = Math.min(text.length, start + longest);
        for (let end = start + 1; end <= last; end++) {
          const pattern = patterns.get(text.slice(start, end));
          if (!pattern) continue;
          for (let index = 0; index < pattern.length; index++)
            if (pattern[index]! > values[start + index]!) values[start + index] = pattern[index]!;
        }
      }
      const points: number[] = [];
      // `values[n + 1]` sits before `text[n + 1]`, which is `word[n]`.
      for (let point = leftMin; point <= word.length - rightMin; point++)
        if (values[point + 1]! % 2 === 1) points.push(point);
      return points;
    },
  };
}
