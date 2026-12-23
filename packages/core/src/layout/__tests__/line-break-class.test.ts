// The flags of a cluster replace one pattern match for each question about it, so they must
// answer as the patterns do. Line breaking reads them at each seam of `w:t` text (CT_Text,
// ECMA-376 Part 1, 17.3.3.31) under `w:kinsoku` and `w:wordWrap` (both CT_OnOff,
// ECMA-376 Part 1, 17.3.1.16 and 17.3.1.45).

import { expect, spyOn, test } from 'bun:test';
import { isCombiningMark, NO_BREAK_CHARACTER } from '../cjk-line-break.ts';
import { cjkParagraphBreaks, isCjk, isHangul } from '../cjk-paragraph-breaks.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import {
  BARRIER,
  COMBINING,
  EAST_ASIAN,
  GLUE,
  HANGUL,
  INLINE_SPACE,
  lineBreakClass,
  MARKED_PUNCTUATION,
  PUNCTUATION,
  SPACE_END,
  SPACE_START,
} from '../line-break-class.ts';

const QUESTIONS: readonly (readonly [string, number, (cluster: string) => boolean])[] = [
  ['HANGUL', HANGUL, (cluster) => isHangul(cluster.codePointAt(0)!)],
  ['EAST_ASIAN', EAST_ASIAN, (cluster) => isCjk(cluster.codePointAt(0)!)],
  ['PUNCTUATION', PUNCTUATION, (cluster) => /^[\p{P}\p{S}]+$/u.test(cluster)],
  ['MARKED_PUNCTUATION', MARKED_PUNCTUATION, (cluster) => /^[\p{P}\p{S}\p{M}]+$/u.test(cluster)],
  ['SPACE_START', SPACE_START, (cluster) => /^\s/u.test(cluster)],
  ['SPACE_END', SPACE_END, (cluster) => /\s$/u.test(cluster)],
  ['INLINE_SPACE', INLINE_SPACE, (cluster) => /^[^\S\t\n\f]+$/u.test(cluster)],
  ['BARRIER', BARRIER, (cluster) => /[\t\n\f\ufffc]/u.test(cluster)],
  ['GLUE', GLUE, (cluster) => NO_BREAK_CHARACTER.test(cluster)],
  ['COMBINING', COMBINING, (cluster) => isCombiningMark(cluster.codePointAt(0))],
];

function expectPatternAnswers(cluster: string): void {
  const flags = lineBreakClass(cluster);
  for (const [name, flag, matches] of QUESTIONS)
    if (((flags & flag) !== 0) !== matches(cluster))
      throw new Error(`${name} of ${JSON.stringify(cluster)}`);
}

test('the flags answer as the patterns for every code unit, on the first and a later read', () => {
  for (let pass = 0; pass < 2; pass += 1)
    for (let unit = 0; unit <= 0xffff; unit += 1) expectPatternAnswers(String.fromCharCode(unit));
});

test('the flags answer as the patterns for clusters of several code units', () => {
  const clusters = [
    '\r\n',
    'e\u0301',
    '-\u0301',
    ' \u0301',
    '\u00a0\u0301',
    '\u304b\u3099',
    '\u3001\u3099',
    '\u1112\u1161\u11ab',
    '\u{20000}',
    '\u{1f44d}\u{1f3fd}',
    '1\ufe0f\u20e3',
    '\u{1f1ef}\u{1f1f5}',
    // A replaced grapheme boundary can group any characters.
    'a ',
    ' a',
    '\ta',
    'a\ufffc',
    'a\u2060',
    '\u4e2d\uac00',
  ];
  for (const cluster of clusters) expectPatternAnswers(cluster);
});

const policy = { kinsoku: true, overflowPunctuation: true, characterWrap: false };

/** One run for each text, with its East Asian language. */
function runs(...texts: readonly (readonly [text: string, eastAsia: string])[]): FieldAwarePiece[] {
  let start = 0;
  return texts.map(([text, eastAsia]) => {
    const piece = {
      text,
      start,
      end: start + text.length,
      props: [{ localName: 'lang', attributes: { eastAsia } }],
      style: {},
    } as unknown as FieldAwarePiece;
    start = piece.end;
    return piece;
  });
}

/** Pattern tests of one analysis of `text`, after its characters have their flags. */
function patternTests(text: string): number {
  const [piece] = runs([text, 'ja-JP']) as [FieldAwarePiece];
  cjkParagraphBreaks([piece], policy);
  const spy = spyOn(RegExp.prototype, 'test');
  try {
    expect(cjkParagraphBreaks([piece], policy)!.boundaries(piece).at(-1)).toBe(text.length);
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

test('a longer paragraph repeats no pattern test for each character', () => {
  // No closing marks: each of those also asks whether it is a Korean mark that hangs.
  const texts = ['Plain words in one run ', '漢字とかな「文字', '한국어 문장 '];
  for (const text of texts) {
    const short = patternTests(text.repeat(4));
    expect(short).toBeGreaterThan(0);
    expect(patternTests(text.repeat(64))).toBe(short);
  }
});

// Without custom sets, `w:kinsoku` (CT_OnOff, ECMA-376 Part 1, 17.3.1.16) keeps 々 from a line
// start in Japanese only, and ％ in Japanese and Simplified Chinese. Each run has its own language
// (`w:lang`, CT_Language, ECMA-376 Part 1, 17.3.2.20), so a paragraph can need two character sets.
test('each run keeps the character set of its own language beside runs in another one', () => {
  const text = '人人々人％';
  // The decisions before 々 and ％. Both seams are inside the run, after its first characters.
  const expected = {
    'ja-JP': ['kinsoku', 'kinsoku'],
    'zh-CN': ['opens', 'kinsoku'],
    'zh-TW': ['opens', 'opens'],
  } as const;
  const languages = Object.keys(expected) as (keyof typeof expected)[];
  for (const first of languages)
    for (const second of languages) {
      // The third run returns to the language of the first one.
      const order = [first, second, first];
      const pieces = runs(...order.map((language) => [text, language] as const));
      const breaks = cjkParagraphBreaks(pieces, policy)!;
      const decisions = pieces.map((piece) =>
        [2, 4].map((offset) => breaks.decision(piece, offset, '人', text.slice(offset)))
      );
      expect({ order, decisions }).toEqual({
        order,
        decisions: order.map((language) => [...expected[language]]),
      });
    }
});
