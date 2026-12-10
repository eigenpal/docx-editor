// The spaces after a line's last visible character carry none of its run formatting.
import { expect, test } from 'bun:test';
import {
  lineEndBlankLength,
  lineEndBlankWidth,
  type LineEndBlankLine,
  type LineEndBlankSpan,
} from '../semantic-paint-line-end-blank.ts';

type TestSpan = LineEndBlankSpan & { readonly lineEndWhitespace?: true };

const span = (text: string, extra: Partial<TestSpan> = {}): TestSpan => ({
  text,
  box: { width: text.length * 6 },
  style: {},
  ...extra,
});

test('the last visible span keeps its text and drops its trailing spaces', () => {
  const words = [span('aaaa '), span('bbbb  ')];
  const line: LineEndBlankLine = { spans: words };
  expect(lineEndBlankLength(line, words[0]!)).toBe(0);
  expect(lineEndBlankLength(line, words[1]!)).toBe(2);
});

test('spans of spaces, clipped spaces, and breaks after the text are blank whole', () => {
  const spans = [
    span('word'),
    span('   '),
    span(' ', { lineEndWhitespace: true }),
    span('\n', { box: { width: 0 } }),
  ];
  const line: LineEndBlankLine = { spans };
  expect(lineEndBlankLength(line, spans[0]!)).toBe(0);
  expect(lineEndBlankLength(line, spans[1]!)).toBe(3);
  expect(lineEndBlankLength(line, spans[2]!)).toBe(1);
});

test('clipped full-width spaces are visible text and keep their underline', () => {
  // An underline-to-margin heading: U+3000 fill spaces carry the underline to the margin.
  const spans = [span('heading'), span('\u3000\u3000\u3000', { lineEndWhitespace: true })];
  const line: LineEndBlankLine = { spans };
  for (const each of spans) expect(lineEndBlankLength(line, each)).toBe(0);
});

test('spaces inside the line are not blank', () => {
  const spans = [span('mid '), span('   '), span('line')];
  const line: LineEndBlankLine = { spans };
  for (const each of spans) expect(lineEndBlankLength(line, each)).toBe(0);
});

test('a symbol-face space and a line of right-to-left text keep their formatting', () => {
  // U+2001 is the twin of an empty Wingdings check box: a glyph, not a hanging space.
  const box = [span(' ')];
  expect(lineEndBlankLength({ spans: box }, box[0]!)).toBe(0);
  const rtl = [span('word  ', { style: { shaping: { baseLevel: 1 } } })];
  expect(lineEndBlankLength({ spans: rtl }, rtl[0]!)).toBe(0);
});

test('a line with no visible text leaves every span blank', () => {
  const spans = [span('  '), span(' ')];
  const line: LineEndBlankLine = { spans };
  expect(lineEndBlankLength(line, spans[0]!)).toBe(2);
  expect(lineEndBlankLength(line, spans[1]!)).toBe(1);
});

test('a line with an inline picture keeps the formatting of every space', () => {
  // The picture is visible content the spans do not show, so no space before it hangs.
  const spans = [span('Logo: '), span(' ')];
  const line: LineEndBlankLine = { spans, drawings: [{}] };
  for (const each of spans) expect(lineEndBlankLength(line, each)).toBe(0);
});

test('a line with shaped runs keeps the formatting of every space', () => {
  const spans = [span('word  '), span('\u05e9\u05dc\u05d5\u05dd ', { style: { shaping: {} } })];
  const line: LineEndBlankLine = { spans };
  for (const each of spans) expect(lineEndBlankLength(line, each)).toBe(0);
});

test('the width reads the measured advance of the last span and the box of the rest', () => {
  const spans = [span('end  ', { lineEndBlankPt: 12 }), span(' ')];
  const line: LineEndBlankLine = { spans };
  expect(lineEndBlankWidth(line, spans[0]!)).toBe(12);
  expect(lineEndBlankWidth(line, spans[1]!)).toBe(6);
});
