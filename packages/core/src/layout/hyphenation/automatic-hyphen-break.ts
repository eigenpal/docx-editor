// Automatic hyphenation at the end of a line.
//
// With `w:autoHyphenation` on (ECMA-376 Part 1, §17.15.1.10, `CT_OnOff`), a word that does not
// fit at the end of a line may break at a hyphenation point of its language (`w:lang`,
// §17.3.2.20, `CT_Language`). The line then ends with a hyphen. A word is not hyphenated when:
//
// - its paragraph has `w:suppressAutoHyphens` (§17.3.1.34);
// - no patterns are bundled or loaded for its language (`hyphenation-languages.ts`);
// - the room left on the line is less than `w:hyphenationZone` (§17.15.1.53, 18 pt by default);
// - the lines before already end with `w:consecutiveHyphenLimit` hyphens (§17.15.1.22);
// - it has no lowercase letter, or its run shows capitals, and `w:doNotHyphenateCaps` is on
//   (§17.15.1.37).
//
// The part of a word that moves to the next line keeps at least three letters, also when the
// patterns of the language allow two. On a justified line that may shrink its spaces
// (`SpaceShrinkRule`), a first part fits when the spaces can make room for it.
//
// A word can cross runs that differ only in color or underline (`paint-run-words.ts`). It breaks
// where the same word in one run breaks, and each part keeps the style of its own run. The break
// can then be in a run that is already on the line: the letters after it move to the next line.
//
// The hyphen is a layout-owned span with an empty model range at the break. It carries
// `optionalHyphenBreak`, so paint and export draw it as the hyphen of an optional hyphen
// break, and the text, the offsets, copy, and search do not change.

import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import {
  paragraphSuppressesAutoHyphens,
  type AutoHyphenationSettings,
} from '../auto-hyphenation.ts';
import { automaticTextSpan, withAutomaticTextSpacing } from '../cjk-automatic-spacing.ts';
import type { CjkParagraphBreaks } from '../cjk-paragraph-breaks.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { whiteSpaceTextOf } from '../fixed-width-spaces.ts';
import { OVERFLOW_TOLERANCE_PT } from '../paragraph-alignment-tolerance.ts';
import { inlineObjectStarts, spaceShrinkFit } from '../paragraph-space-shrink.ts';
import { VISIBLE_OPTIONAL_HYPHEN } from '../optional-hyphen-break.ts';
import { growLineMetricsForText, lineBandText, type PendingLine } from '../pending-line.ts';
import { runTextLanguage } from '../run-proofing.ts';
import { displayText } from '../run-style.ts';
import { styleForFontSlot } from '../script-itemization.ts';
import type { StyleSpanRecord } from '../semantic-records.ts';
import type { SpaceShrinkRule } from '../space-shrink-rule.ts';
import {
  carryPartialWord,
  wordStartOf,
  type WordCarryContext,
  type WordStart,
} from '../word-carry.ts';
import { hyphenatorForLanguage } from './hyphenation-languages.ts';
import {
  paintSeams,
  wordPassageX,
  wordTextReader,
  type PaintSeams,
  type WordPassageX,
  type WordText,
  type WordTextReader,
} from './paint-run-words.ts';

/** Whether `span` is the hyphen that an automatic hyphenation break draws at a line end. */
export function isAutomaticHyphenSpan(span: StyleSpanRecord): boolean {
  return span.optionalHyphenBreak === true && span.range.start === span.range.end;
}

/** The hyphenation rules of one paragraph, or undefined when it keeps its words whole. */
export interface ParagraphHyphenation {
  /** The least room, in points, that a line must have left before a word hyphenates. */
  readonly zonePt: number;
  /** The most lines in a row that may end with a hyphen; 0 for no limit. */
  readonly consecutiveLimit: number;
  /** Words in capitals stay whole (`w:doNotHyphenateCaps`). */
  readonly keepCapitals: boolean;
  /** The language of text whose `w:lang` names none, when the host sets one. */
  readonly defaultLanguage?: string;
}

/** `w:hyphenationZone` when the document sets none: 360 twips (§17.15.1.53). */
const DEFAULT_ZONE_PT = 18;
/** The fewest letters of a word that move to the next line after a hyphen. */
const MIN_LETTERS_AFTER_HYPHEN = 3;
const LETTER = /\p{L}/u;
const LOWERCASE = /\p{Ll}/u;
/** A letter, a mark, a digit, or an optional hyphen continues a word into the next run. */
const CONTINUES_WORD = /^[\p{L}\p{M}\p{N}­]/u;
/** Text after the letters of a word that keeps the word whole: more letters or digits. */
const WORD_TEXT = /[\p{L}\p{M}\p{N}]/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;
const DIGIT = /\p{N}/u;

/** The hyphenation rules for a paragraph with the cascaded paragraph properties `props`. */
export function paragraphHyphenation(
  settings: AutoHyphenationSettings | undefined,
  props: readonly OoxmlProperty[]
): ParagraphHyphenation | undefined {
  if (settings?.autoHyphenation !== true || paragraphSuppressesAutoHyphens(props)) return undefined;
  return {
    zonePt: settings.hyphenationZonePt ?? DEFAULT_ZONE_PT,
    consecutiveLimit: settings.consecutiveHyphenLimit ?? 0,
    keepCapitals: settings.doNotHyphenateCaps === true,
    ...(settings.defaultLanguage ? { defaultLanguage: settings.defaultLanguage } : {}),
  };
}

/** The text that does not fit at the end of the line, and where the line loop stands. */
export interface LineEndCandidate {
  /** The text is `pieces[pieceIndex].text` from `consumed` to `boundary`, with its spaces. */
  readonly pieceIndex: number;
  readonly consumed: number;
  readonly boundary: number;
  /** Where the word opened on the line, when an earlier run holds its first letters. */
  readonly opened: WordStart | undefined;
  /** The gap before the text: a run border's room or automatic spacing. */
  readonly gap: number;
  /** The room that the text takes, with `gap` and without the spaces that hang after it. */
  readonly width: number;
}

/**
 * The break that was made: how many units of the candidate stay on the closed line, and where
 * the rest of the word starts on the open line. `fits` when the spaces can shrink for the whole
 * candidate and the word breaks in a later run: the caller places the candidate. Null when the
 * word stays whole.
 */
export type LineEndHyphenation =
  { readonly placed: number; readonly start: WordStart } | 'fits' | null;

/** The words of one paragraph at the ends of its lines. */
export interface LineEndHyphenator {
  /** Hyphenate the word that does not fit at the end of the line, and close the line there. */
  readonly hyphenate: (
    context: WordCarryContext,
    candidate: LineEndCandidate
  ) => LineEndHyphenation;
  readonly passageX: WordPassageX;
  /**
   * The room to look for when a word moves with `candidate`. Beside a float, a word that goes on
   * after a paint change also needs the room of its later runs, as the same word in one run does.
   * `opensLine` says that the word already opens its line.
   */
  readonly movedWidth: (
    context: WordCarryContext,
    candidate: MovedCandidate,
    opensLine: boolean
  ) => number;
}

/** The text that moves with its word: its place in the pieces, as in `LineEndCandidate`. */
export interface MovedCandidate {
  readonly pieceIndex: number;
  readonly consumed: number;
  readonly boundary: number;
  /** The room that the text takes without the spaces that hang after it, and with them. */
  readonly ink: number;
  readonly natural: number;
}

/** What stays the same for each line end of one paragraph. */
interface HyphenatedParagraph {
  readonly hyphenation: ParagraphHyphenation;
  /** How a line may shrink its spaces to keep a first part, when it may. */
  readonly spaceShrink: SpaceShrinkRule | undefined;
  /** The lines of the paragraph that are already closed. */
  readonly lines: readonly PendingLine[];
  readonly pieces: readonly FieldAwarePiece[];
  readonly paragraphId: string;
  readonly joins: PaintSeams;
  readonly wordText: WordTextReader;
}

/** The `LineEndHyphenator` of one paragraph with the flow options `flow`. */
export function lineEndHyphenator(
  flow: { readonly hyphenation?: ParagraphHyphenation; readonly spaceShrink?: SpaceShrinkRule },
  lines: readonly PendingLine[],
  pieces: readonly FieldAwarePiece[],
  paragraphId: string,
  sourceBoundaries: ReadonlySet<number> | undefined,
  breaks: CjkParagraphBreaks | null | undefined
): LineEndHyphenator {
  const { hyphenation } = flow;
  if (!hyphenation)
    return {
      hyphenate: () => null,
      passageX: (_line, pen) => pen,
      movedWidth: (_context, { ink }) => ink,
    };
  const joins = paintSeams(pieces, sourceBoundaries);
  const paragraph: HyphenatedParagraph = {
    ...{ hyphenation, lines, pieces, paragraphId, joins },
    // Rules for every alignment compress the line themselves; their lines keep the plain test.
    spaceShrink: flow.spaceShrink?.everyAlignment ? undefined : flow.spaceShrink,
    wordText: wordTextReader(pieces, joins, breaks),
  };
  return {
    hyphenate: (context, candidate) => hyphenateAtLineEnd(paragraph, context, candidate),
    passageX: wordPassageX(pieces, joins),
    movedWidth: (context, candidate, opensLine) =>
      movedWordWidth(paragraph, context, candidate, opensLine),
  };
}

/** The patterns for the language of `piece`, or null when there are none. */
function hyphenatorOf(piece: FieldAwarePiece, { defaultLanguage }: ParagraphHyphenation) {
  return hyphenatorForLanguage(runTextLanguage(piece.props) ?? defaultLanguage);
}

/** `LineEndHyphenator.movedWidth` for a paragraph that hyphenates. */
function movedWordWidth(
  paragraph: HyphenatedParagraph,
  context: WordCarryContext,
  { pieceIndex, consumed, boundary, ink, natural }: MovedCandidate,
  opensLine: boolean
): number {
  const { joins } = paragraph;
  const piece = paragraph.pieces[pieceIndex]!;
  const continues = consumed === 0 && joins(pieceIndex);
  if (!continues && !(boundary === piece.text.length && joins(pieceIndex + 1))) return ink;
  if (!context.besideFloat() || !hyphenatorOf(piece, paragraph.hyphenation)) return ink;
  const word = paragraph.wordText(pieceIndex, consumed, boundary);
  if (!word) return ink;
  const from = piece.start + consumed - word.start;
  // A word with an optional hyphen, or with a run that sets more than its paint, moves by run.
  if (lettersStart(word, from) === null) return ink;
  const later = word.text.slice(from + boundary - consumed, word.end);
  // On an empty line, a word looks for a passage that also holds the spaces after it.
  const rest = opensLine ? later : later.trimEnd();
  const base = opensLine ? natural : ink;
  if (!rest) return base;
  const face = styleForFontSlot(piece.style, piece.fontSlot);
  return base + context.measurer.measure(displayText(rest, face), face);
}

/** How many lines just before this one end with a hyphen. */
function hyphenatedLinesBefore(lines: readonly PendingLine[]): number {
  let count = 0;
  while (count < lines.length && lines[lines.length - 1 - count]!.spans.at(-1)?.optionalHyphenBreak)
    count += 1;
  return count;
}

/**
 * The letters of the word that opens `candidate`, as `[start, end)`. Punctuation before the
 * letters, such as an opening quote, stays with the first part. Null when no letters open the
 * word, or when letters or digits follow the first run of letters.
 */
function wordLetters(candidate: string): readonly [number, number] | null {
  let start = 0;
  while (start < candidate.length && !LETTER.test(candidate[start]!)) start += 1;
  let end = start;
  while (end < candidate.length && WORD_TEXT.test(candidate[end]!)) end += 1;
  return start === end || WORD_TEXT.test(candidate.slice(end)) ? null : [start, end];
}

/**
 * Where the word with a letter at `at` starts in `word.text`. The rest of a word that broke on
 * the line before starts before the line. Null when the word holds digits or an optional hyphen,
 * or starts in a run that sets more than its paint: those words keep their own breaks.
 */
function lettersStart(word: WordText, at: number): number | null {
  let start = at;
  while (start > 0 && LETTER_OR_MARK.test(word.text[start - 1]!)) start -= 1;
  const previous = start > 0 ? word.text[start - 1] : word.before?.text.at(-1);
  return previous !== undefined && CONTINUES_WORD.test(previous) ? null : start;
}

/** The spans of a word that opened in an earlier run, when they hold its text up to `end`. */
function placedLetters(
  line: PendingLine,
  opened: WordStart | undefined,
  end: number
): readonly StyleSpanRecord[] | null {
  const spans = opened ? line.spans.slice(opened.span) : [];
  let at = spans[0]?.range.start ?? end;
  for (const { range, text, projected } of spans) {
    if (projected || range.start !== at || range.end - range.start !== text.length) return null;
    at = range.end;
  }
  return at === end ? spans : null;
}

function hyphenateAtLineEnd(
  paragraph: HyphenatedParagraph,
  context: WordCarryContext,
  candidate: LineEndCandidate
): LineEndHyphenation {
  const { hyphenation, pieces } = paragraph;
  const { measurer } = context;
  const { pieceIndex, consumed, boundary, gap } = candidate;
  const line = context.line();
  const piece = pieces[pieceIndex]!;
  if (piece.style.shaping?.direction === 'rtl') return null;
  const available = context.lineAvailable();
  const pen = line.width + gap;
  const placed = placedLetters(line, candidate.opened, piece.start + consumed);
  if (!placed) return null;
  // The room is measured from where the word opened, also when that is in an earlier run.
  const opening = placed[0] ? placed[0].box.x - context.lineOrigin() : pen;
  if (available - opening < hyphenation.zonePt) return null;
  if (
    hyphenation.consecutiveLimit > 0 &&
    hyphenatedLinesBefore(paragraph.lines) >= hyphenation.consecutiveLimit
  )
    return null;
  const hyphenator = hyphenatorOf(piece, hyphenation);
  if (!hyphenator) return null;
  const word = paragraph.wordText(pieceIndex, consumed, boundary);
  if (!word) return null;
  const from = piece.start + consumed - word.start;
  const open = (placed[0]?.range.start ?? piece.start + consumed) - word.start;
  if (open < 0) return null;
  // A word that continues in the next run is not hyphenated. A note reference mark ends the word,
  // and so does a space at the end of this run.
  const text = word.text.slice(open, word.end);
  if (
    word.next &&
    !word.next.noteNav &&
    CONTINUES_WORD.test(word.next.text) &&
    CONTINUES_WORD.test(text.at(-1) ?? '')
  )
    return null;
  const letters = wordLetters(text);
  const start = letters && lettersStart(word, open + letters[0]);
  if (!letters || start === null) return null;
  // The rest of a word that a cut at a character divided is cut again, also in a later run.
  const previous = paragraph.lines.at(-1);
  if (previous && word.start + start < line.start && !previous.spans.at(-1)?.optionalHyphenBreak)
    return null;
  // The points come from the whole word, also when its first part is on the line before.
  const whole = word.text.slice(start, open + letters[1]);
  // Letters in another normal form than the patterns could break at the wrong place.
  if (whole.normalize('NFC') !== whole || DIGIT.test(whole)) return null;
  if (
    hyphenation.keepCapitals &&
    (!LOWERCASE.test(whole) || piece.style.caps || piece.style.smallCaps)
  )
    return null;
  const points = hyphenator.points(whole);
  if (points.length === 0) return null;
  const face = styleForFontSlot(piece.style, piece.fontSlot);
  const measure = (value: string) => measurer.measure(displayText(value, face), face);
  /** The advance of the word from where it opened to `end`, on the line and after the pen. */
  const widthTo = (end: number): number => {
    if (end > from) return pen - opening + measure(word.text.slice(from, end));
    const span = placed.find(({ range }) => range.end - word.start >= end)!;
    const units = end + word.start - span.range.start;
    const kept = units === span.text.length ? span.box.width : measure(span.text.slice(0, units));
    return span.box.x - placed[0]!.box.x + kept;
  };
  const room = available - opening + OVERFLOW_TOLERANCE_PT;
  // A word that fits is not hyphenated: the line loop also asks on a new line before it cuts a word.
  if (widthTo(open + text.trimEnd().length) <= room) return null;
  const candidateEnd = from + boundary - consumed;
  const rest = word.text.slice(candidateEnd, word.end).trimEnd();
  const placedWidth = line.width - (candidate.opened?.width ?? line.width);
  const wordWidth = placedWidth + candidate.width + (rest ? measure(rest) : 0);
  // The word moves whole into a later `wp:wrapSquare` passage (§20.4.2.17, `CT_WrapSquare`) of
  // the line that holds its ink.
  if (context.tryAdvanceToNextPassage(wordWidth)) return null;
  const hyphenWidth = measure(VISIBLE_OPTIONAL_HYPHEN);
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (whole.length - points[index]! < MIN_LETTERS_AFTER_HYPHEN) continue;
    const end = start + points[index]!;
    if (end - open <= letters[0]) break;
    const width = widthTo(end);
    if (width + hyphenWidth > room) {
      const part = {
        text: word.text.slice(open, end) + VISIBLE_OPTIONAL_HYPHEN,
        style: face,
        lineWidth: opening,
        available,
        wordEnds: true,
        objects: inlineObjectStarts(line.drawings),
      };
      const before = placed.length > 0 ? line.spans.slice(0, -placed.length) : line.spans;
      // The line can shrink its spaces to keep the part and a hyphen after it.
      if (
        !paragraph.spaceShrink ||
        spaceShrinkFit(before, measurer, part, paragraph.spaceShrink) !== 'inside'
      )
        continue;
      line.borrowedSpace = true;
    }
    if (end > candidateEnd) return 'fits';
    if (end <= from) {
      const pendingWidth = measure(word.text.slice(from, word.end).trimEnd());
      return {
        placed: 0,
        start: breakPlacedWord(context, placed, word.start + end, pendingWidth, hyphenWidth),
      };
    }
    appendFirstPart(paragraph, context, candidate, end - from, hyphenWidth);
    context.closeLine();
    return { placed: end - from, start: wordStartOf(context.line()) };
  }
  return null;
}

/** Put the hyphen of the break after `kept`, the last letters that stay on the line. */
function appendHyphen(
  context: WordCarryContext,
  line: PendingLine,
  kept: StyleSpanRecord,
  width: number
): void {
  const at = kept.range.end;
  line.spans.push({
    ...withAutomaticTextSpacing(kept, 0),
    range: { ...kept.range, start: at, end: at },
    text: VISIBLE_OPTIONAL_HYPHEN,
    box: { ...kept.box, x: context.lineOrigin() + line.width, width },
    projected: true,
    optionalHyphenBreak: true,
  });
  line.width += width;
}

/** Put the first `length` units of the candidate on the line, then the hyphen after them. */
function appendFirstPart(
  paragraph: HyphenatedParagraph,
  context: WordCarryContext,
  candidate: LineEndCandidate,
  length: number,
  hyphenWidth: number
): void {
  const { measurer } = context;
  const { consumed, gap } = candidate;
  const line = context.line();
  const piece = paragraph.pieces[candidate.pieceIndex]!;
  const face = styleForFontSlot(piece.style, piece.fontSlot);
  const text = piece.text.slice(consumed, consumed + length);
  const start = piece.start + consumed;
  const range = { paragraphId: paragraph.paragraphId, start, end: start + length };
  const width = measurer.measure(displayText(text, face), face);
  const metrics = measurer.lineMetrics(face, lineBandText(piece, displayText(text, face)));
  line.width += gap;
  const x = context.lineOrigin() + line.width;
  const { height } = metrics;
  const span = automaticTextSpan(piece, range, text, piece.style, x, width, height, gap, false);
  line.spans.push(span);
  line.width += width;
  appendHyphen(context, line, span, hyphenWidth);
  growLineMetricsForText(line, metrics, whiteSpaceTextOf(piece, text), face);
  line.end = range.end;
}

/**
 * Break a word at the model offset `at`, inside or after its letters that are already on the
 * line. The letters after `at` move to the next line with their own styles and ranges, and the
 * caller places the candidate, `pendingWidth` wide with the rest of the word, after them.
 */
function breakPlacedWord(
  context: WordCarryContext,
  placed: readonly StyleSpanRecord[],
  at: number,
  pendingWidth: number,
  hyphenWidth: number
): WordStart {
  const line = context.line();
  const offset = placed.findIndex(({ range }) => range.end >= at);
  const index = line.spans.length - placed.length + offset;
  let kept = placed[offset]!;
  if (kept.range.end > at) {
    const face = styleForFontSlot(kept.style, kept.fontSlot);
    const units = at - kept.range.start;
    const slice = (text: string, x: number, start: number): StyleSpanRecord => ({
      ...kept,
      range: { ...kept.range, start, end: start + text.length },
      text,
      box: { ...kept.box, x, width: context.measurer.measure(displayText(text, face), face) },
    });
    const left = slice(kept.text.slice(0, units), kept.box.x, kept.range.start);
    const right = slice(kept.text.slice(units), kept.box.x + left.box.width, at);
    line.spans.splice(index, 1, left, withAutomaticTextSpacing(right, 0));
    kept = left;
  }
  return carryPartialWord(
    {
      ...context,
      // The rest of the word goes to the next line, never to a later passage of this one. A
      // narrow passage there can hyphenate it again before it moves below the float.
      tryAdvanceToNextPassage: () => false,
      ensurePlacementWidth: () => true,
      closeLine: () => {
        appendHyphen(context, line, kept, hyphenWidth);
        context.closeLine();
      },
    },
    {
      span: index + 1,
      width: kept.box.x + kept.box.width - context.lineOrigin(),
      end: at,
      height: line.height,
      baseline: line.baseline,
    },
    pendingWidth
  );
}
