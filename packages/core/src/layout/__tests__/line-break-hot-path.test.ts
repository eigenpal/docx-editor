// Independent checks for the per-candidate shortcuts of the line breaker. Each shortcut must
// answer exactly as the general rule it replaces: the seam patterns (`w:t`, CT_Text, ECMA-376
// Part 1 §17.3.3.31), the following-content table of a tab (`w:tab`, CT_Empty, §17.3.3.32),
// and one line-box question for each placed candidate.
import { expect, test } from 'bun:test';
import { readOoxmlPart, PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import {
  BREAK_AFTER_DASH,
  ENDS_WITH_BREAKING_SPACE,
  STARTS_WITH_BREAKING_SPACE,
  ZERO_WIDTH_SPACE,
  cjkBreakAllowedBetween,
  cjkCutAllowedBetween,
  isBreakingSpaceUnit,
  isCombiningMark,
  lastCodePointOf,
  lineOpenDecisionAt,
  marksContinue,
  spaceHoldsToMark,
  stacksNext,
  wordBoundaries,
} from '../cjk-line-break.ts';
import { segmentGraphemes } from '../grapheme.ts';
import { placeableContentSuffixes, type Piece } from '../paragraph-piece-metrics.ts';
import { isCollapsibleLineEndWhitespace } from '../line-end-whitespace.ts';
import { breakParagraph } from '../paragraph-flow.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import type { TextMeasurer } from '../semantic-records.ts';

test('a breaking-space code unit matches the seam patterns for every UTF-16 unit', () => {
  for (let unit = 0; unit <= 0xffff; unit += 1) {
    const char = String.fromCharCode(unit);
    const expected = ENDS_WITH_BREAKING_SPACE.test(char);
    expect(STARTS_WITH_BREAKING_SPACE.test(char)).toBe(expected);
    if (isBreakingSpaceUnit(unit) !== expected) throw new Error(`U+${unit.toString(16)}`);
  }
  expect(isBreakingSpaceUnit(''.charCodeAt(0))).toBe(false);
});

/** The character form of `marksContinue` that the code-unit form replaces. */
function marksContinueByCharacter(before: number | undefined): boolean {
  if (before === undefined || before === 0x200b || before === 0x09) return false;
  const char = String.fromCharCode(before);
  return !ENDS_WITH_BREAKING_SPACE.test(char) && !BREAK_AFTER_DASH.has(char);
}

test('marksContinue answers as the character tests for every code point', () => {
  expect(marksContinue(undefined)).toBe(marksContinueByCharacter(undefined));
  for (let cp = 0; cp <= 0x10ffff; cp += 1) {
    if (marksContinue(cp) !== marksContinueByCharacter(cp)) throw new Error(`U+${cp.toString(16)}`);
  }
});

function clusterBreaksBetween(before: number, after: number): boolean {
  return segmentGraphemes(String.fromCodePoint(before, after)).length > 1;
}

/** The seam decision as the patterns state it, with no code-unit shortcut. */
function lineOpenDecisionByPattern(
  lastEmitted: string,
  candidate: string,
  afterIntraPieceCut: boolean,
  spaceHoldsMarks: boolean
): string {
  const opportunity =
    afterIntraPieceCut ||
    lastEmitted === '' ||
    ENDS_WITH_BREAKING_SPACE.test(lastEmitted) ||
    lastEmitted.endsWith(ZERO_WIDTH_SPACE) ||
    STARTS_WITH_BREAKING_SPACE.test(candidate) ||
    (BREAK_AFTER_DASH.has(lastEmitted[lastEmitted.length - 1]!) &&
      !BREAK_AFTER_DASH.has(candidate[0]!));
  const lastUnit = lastEmitted.length === 0 ? 0 : lastEmitted.charCodeAt(lastEmitted.length - 1);
  const firstUnit = candidate.charCodeAt(0);
  if ((firstUnit === 0x200b && lastUnit !== 0) || stacksNext(lastUnit, candidate.codePointAt(0)))
    return 'forbidden';
  if (marksContinueByCharacter(lastUnit || undefined) && isCombiningMark(candidate.codePointAt(0)))
    return 'forbidden';
  const holds =
    /^[!?,.:;)\]}%]/.test(candidate) &&
    !(candidate[1] === candidate[0] || candidate[1] === '.' || candidate[1] === '\u2026') &&
    !(candidate[0] === '.' && /^[0-9]$/.test(candidate[1] ?? '')) &&
    !lastEmitted.endsWith('\t') &&
    ENDS_WITH_BREAKING_SPACE.test(lastEmitted);
  if (spaceHoldsMarks && holds) return 'continues';
  if (lastUnit < 0x2e80 && firstUnit < 0x2e80) {
    if (
      marksContinueByCharacter(lastUnit || undefined) &&
      firstUnit >= 0x300 &&
      !clusterBreaksBetween(lastUnit, firstUnit)
    )
      return 'forbidden';
    return opportunity ? 'opens' : 'continues';
  }
  if (lastUnit === 0x09) return 'opens';
  const previous = lastCodePointOf(lastEmitted);
  const first = candidate.codePointAt(0)!;
  if (previous !== undefined && !clusterBreaksBetween(previous, first)) return 'forbidden';
  if (!cjkCutAllowedBetween(previous, first)) return 'kinsoku';
  if (opportunity) return 'opens';
  return previous !== undefined && cjkBreakAllowedBetween(previous, first) ? 'opens' : 'continues';
}

// One sample of each seam class: letters, digits, spaces of each kind, dashes, marks the
// space holds to, zero-width and no-break characters, combining and stacking marks, Latin-1
// letters, ideographs, kinsoku marks, a surrogate pair, and the empty string.
const SEAM_UNITS = [
  '',
  'a',
  'Z',
  '7',
  ' ',
  '\t',
  '\n',
  '\u000b',
  '\u00a0',
  '\u00e9',
  '\u0301',
  '\u02ff',
  '\u1039',
  '\u1000',
  '\u17d2',
  '\u1680',
  '\u2000',
  '\u2007',
  '\u200a',
  '\u200b',
  '\u2010',
  '\u2013',
  '\u2014',
  '\u2028',
  '\u202f',
  '\u205f',
  '\u2060',
  '\u3000',
  '\u3001',
  '\u300c',
  '\u4e2d',
  '\u3099',
  '\ufeff',
  '\ud840\udc00',
  '-',
  '.',
  ',',
  ':',
  ')',
  '%',
  '!',
  '\u2026',
];

test('lineOpenDecisionAt answers as the seam patterns for every pair of seam classes', () => {
  const words = new Set<string>();
  for (const a of SEAM_UNITS) for (const b of SEAM_UNITS) words.add(a + b);
  const texts = [...words];
  let compared = 0;
  for (const lastEmitted of texts) {
    for (const candidate of texts) {
      if (candidate === '') continue; // The line breaker never places an empty candidate.
      for (const cut of [false, true]) {
        for (const holds of [true, false]) {
          const actual = lineOpenDecisionAt(lastEmitted, candidate, cut, holds);
          const expected = lineOpenDecisionByPattern(lastEmitted, candidate, cut, holds);
          if (actual !== expected)
            throw new Error(`${JSON.stringify([lastEmitted, candidate, cut, holds])}`);
          compared += 1;
        }
      }
    }
  }
  expect(compared).toBeGreaterThan(1_000_000);
  // The mark rule itself is unchanged: a space before a comma holds to it.
  expect(spaceHoldsToMark('word ', ',', 0)).toBe(true);
});

const piece = (text: string, extra: Partial<Piece> = {}): Piece =>
  ({ text, start: 0, end: text.length, style: DEFAULT_RUN_STYLE, props: [], ...extra }) as Piece;

/** Whether placeable content follows each position, read from one full backward pass. */
function followsByTable(pieces: readonly Piece[], pageBreaksIgnored: boolean): boolean[][] {
  const out: boolean[][] = [];
  let follows = false;
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const current = pieces[index]!;
    const row = new Array<boolean>(current.text.length + 1);
    row[current.text.length] = follows;
    const takesRoom = !!(current.inlineDrawing || current.equation || current.unsupported);
    const anchor =
      current.projected === true && current.text === '\uFFFC' && !current.inlineDrawing;
    for (let at = current.text.length - 1; at >= 0; at -= 1) {
      const ch = current.text[at]!;
      row[at] = takesRoom
        ? true
        : anchor
          ? follows
          : ch === PAGE_BREAK_CHAR && pageBreaksIgnored
            ? row[at + 1]!
            : ch === '\n' || ch === PAGE_BREAK_CHAR
              ? false
              : ch !== '\t' && !isCollapsibleLineEndWhitespace(ch)
                ? true
                : row[at + 1]!;
    }
    if (takesRoom) row[current.text.length] = true;
    out[index] = row;
    follows = row[0]!;
  }
  return out;
}

test('following content agrees with a full table, across long blank runs and every piece kind', () => {
  const blanks = (n: number) => ' \t\u3000'.repeat(n);
  const cases: Piece[][] = [
    [piece('word  '), piece('  \tmore  ')],
    [piece('tail' + blanks(40)), piece(blanks(40)), piece('end')],
    [piece('tail' + blanks(40)), piece(blanks(40))],
    [piece('a \n b'), piece('  ' + PAGE_BREAK_CHAR + '  c')],
    [piece('a '), piece('\uFFFC', { projected: true }), piece(' b')],
    [piece('a '), piece('\uFFFC', { projected: true })],
    [piece('a '), piece('\uFFFC', { projected: true, inlineDrawing: {} as never }), piece(' ')],
    [piece(' '.repeat(200)), piece('x')],
    [piece(''), piece(' '), piece('')],
  ];
  for (const pieces of cases) {
    for (const ignored of [false, true]) {
      const expected = followsByTable(pieces, ignored);
      // One query function per order: the table it may build must not change an answer.
      for (const order of ['forward', 'backward'] as const) {
        const follows = placeableContentSuffixes(pieces, ignored);
        const positions: [number, number][] = [];
        expect(follows(0, -1)).toBe(false);
        expect(follows(0, 0.5)).toBe(false);
        expect(follows(0, pieces[0]!.text.length + 1)).toBe(false);
        pieces.forEach((p, index) => {
          for (let at = 0; at <= p.text.length; at += 1) positions.push([index, at]);
        });
        if (order === 'backward') positions.reverse();
        for (const [index, at] of positions)
          expect([index, at, follows(index, at)]).toEqual([index, at, expected[index]![at]!]);
      }
    }
  }
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

test('the breaker asks one line box for each placed candidate', () => {
  const text = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu '.repeat(30);
  const read = readOoxmlPart(
    `<w:p xmlns:w="${W}"><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const fixed = createFixedMeasurer(6, 14);
  const asked = new Map<string, number>();
  const measurer: TextMeasurer = {
    ...fixed,
    lineMetrics: (style, sample) => {
      if (sample !== undefined) asked.set(sample, (asked.get(sample) ?? 0) + 1);
      return fixed.lineMetrics(style, sample);
    },
  };
  const lines = breakParagraph(read.part.root, 'p', 0, 300, measurer, undefined, null);
  expect(lines.length).toBeGreaterThan(20);
  const candidates = wordBoundaries(text, true).length;
  let questions = 0;
  for (const count of asked.values()) questions += count;
  // Every candidate fits its line whole, so it is asked about once, not again when placed.
  expect(questions).toBe(candidates);
  // The placed text is the paragraph, in order, with nothing lost at the line ends.
  expect(lines.flatMap((line) => line.spans.map((span) => span.text)).join('')).toBe(text);
});
