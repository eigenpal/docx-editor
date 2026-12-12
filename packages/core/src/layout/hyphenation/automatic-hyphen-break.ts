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
// The hyphen is a layout-owned span with an empty model range at the break. It carries
// `optionalHyphenBreak`, so paint and export draw it as the hyphen of an optional hyphen
// break, and the text, the offsets, copy, and search do not change.

import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import {
  paragraphSuppressesAutoHyphens,
  type AutoHyphenationSettings,
} from '../auto-hyphenation.ts';
import { automaticTextSpan } from '../cjk-automatic-spacing.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { whiteSpaceTextOf } from '../fixed-width-spaces.ts';
import { OVERFLOW_TOLERANCE_PT } from '../paragraph-alignment-tolerance.ts';
import { inlineObjectStarts, spaceShrinkFit } from '../paragraph-space-shrink.ts';
import { VISIBLE_OPTIONAL_HYPHEN } from '../optional-hyphen-break.ts';
import { growLineMetricsForText, lineBandText, type PendingLine } from '../pending-line.ts';
import { runTextLanguage } from '../run-proofing.ts';
import { displayText } from '../run-style.ts';
import { styleForFontSlot } from '../script-itemization.ts';
import type { StyleSpanRecord, TextMeasurer } from '../semantic-records.ts';
import type { SpaceShrinkRule } from '../space-shrink-rule.ts';
import { hyphenatorForLanguage } from './hyphenation-languages.ts';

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

/** What the line loop knows about the word that does not fit at the end of `line`. */
interface LineEndHyphenation {
  readonly hyphenation: ParagraphHyphenation | undefined;
  /** How the line may shrink its spaces to keep a first part, when it may. */
  readonly spaceShrink: SpaceShrinkRule | undefined;
  readonly line: PendingLine;
  /** The lines of the paragraph that are already closed. */
  readonly lines: readonly PendingLine[];
  readonly pieces: readonly FieldAwarePiece[];
  readonly pieceIndex: number;
  /** The word is `pieces[pieceIndex].text` from `consumed` to `boundary`, with its spaces. */
  readonly consumed: number;
  readonly boundary: number;
  readonly paragraphId: string;
  readonly measurer: TextMeasurer;
  /** Where the line starts, the room of the whole line, and the room left before the word. */
  readonly lineOrigin: number;
  readonly available: number;
  readonly room: number;
  /** The gap before the word: a run border's room or automatic spacing. */
  readonly gap: number;
}

/**
 * Hyphenate the word that does not fit at the end of `line`: place its first part and a hyphen
 * on the line, and return the length of that part. The caller closes the line and places the
 * rest. 0 when the word stays whole. `at.available` is the room of the whole line, and `at.gap`
 * the room before the word that a run border or automatic spacing takes.
 */
export type LineEndHyphenator = (
  line: PendingLine,
  pieceIndex: number,
  consumed: number,
  boundary: number,
  at: { readonly origin: number; readonly available: number; readonly gap: number }
) => number;

/** The `LineEndHyphenator` of one paragraph with the flow options `flow`. */
export function lineEndHyphenator(
  flow: { readonly hyphenation?: ParagraphHyphenation; readonly spaceShrink?: SpaceShrinkRule },
  lines: readonly PendingLine[],
  pieces: readonly FieldAwarePiece[],
  paragraphId: string,
  measurer: TextMeasurer
): LineEndHyphenator {
  const { hyphenation } = flow;
  if (!hyphenation) return () => 0;
  // Rules for every alignment compress the line themselves; their lines keep the plain test.
  const spaceShrink = flow.spaceShrink?.everyAlignment ? undefined : flow.spaceShrink;
  return (line, pieceIndex, consumed, boundary, { origin: lineOrigin, available, gap }) =>
    hyphenateAtLineEnd({
      ...{ hyphenation, spaceShrink, line, lines, pieces, pieceIndex, consumed, boundary },
      ...{ paragraphId, measurer, lineOrigin, available, gap, room: available - line.width - gap },
    });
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
 * Where the word with a letter at `at` starts in `piece`. The rest of a word that broke on the
 * line before starts before the line. Null when the word holds digits or an optional hyphen,
 * or starts in the run before: those words keep their own breaks.
 */
function wordStartOf(piece: FieldAwarePiece, before: FieldAwarePiece | undefined, at: number) {
  let start = at;
  while (start > 0 && LETTER_OR_MARK.test(piece.text[start - 1]!)) start -= 1;
  const previous = start > 0 ? piece.text[start - 1] : before?.text.at(-1);
  return previous !== undefined && CONTINUES_WORD.test(previous) ? null : start;
}

function hyphenateAtLineEnd(request: LineEndHyphenation): number {
  const { hyphenation, pieces, pieceIndex, consumed, boundary, measurer } = request;
  if (!hyphenation || request.room < hyphenation.zonePt) return 0;
  if (
    hyphenation.consecutiveLimit > 0 &&
    hyphenatedLinesBefore(request.lines) >= hyphenation.consecutiveLimit
  )
    return 0;
  const piece = pieces[pieceIndex]!;
  if (piece.style.shaping?.direction === 'rtl') return 0;
  // A word that continues in the next run is not hyphenated. A note reference mark ends the word,
  // and so does a space at the end of this run.
  const candidate = piece.text.slice(consumed, boundary);
  const next = boundary === piece.text.length ? pieces[pieceIndex + 1] : undefined;
  if (
    next &&
    !next.noteNav &&
    CONTINUES_WORD.test(next.text) &&
    CONTINUES_WORD.test(candidate.at(-1) ?? '')
  )
    return 0;
  const letters = wordLetters(candidate);
  const wordStart = letters && wordStartOf(piece, pieces[pieceIndex - 1], consumed + letters[0]);
  if (!letters || wordStart === null) return 0;
  // The points come from the whole word, also when its first part is on the line before.
  const word = piece.text.slice(wordStart, consumed + letters[1]);
  // Letters in another normal form than the patterns could break at the wrong place.
  if (word.normalize('NFC') !== word || DIGIT.test(word)) return 0;
  if (
    hyphenation.keepCapitals &&
    (!LOWERCASE.test(word) || piece.style.caps || piece.style.smallCaps)
  )
    return 0;
  const hyphenator = hyphenatorForLanguage(
    runTextLanguage(piece.props) ?? hyphenation.defaultLanguage
  );
  const points = hyphenator?.points(word) ?? [];
  if (points.length === 0) return 0;
  const face = styleForFontSlot(piece.style, piece.fontSlot);
  const measure = (text: string) => measurer.measure(displayText(text, face), face);
  const room = request.room + OVERFLOW_TOLERANCE_PT;
  // A word that fits is not hyphenated: the line loop also asks on a new line before it cuts a word.
  if (measure(candidate.trimEnd()) <= room) return 0;
  const hyphenWidth = measure(VISIBLE_OPTIONAL_HYPHEN);
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (word.length - points[index]! < MIN_LETTERS_AFTER_HYPHEN) continue;
    const length = wordStart + points[index]! - consumed;
    if (length <= letters[0]) break;
    const width = measure(candidate.slice(0, length));
    if (width + hyphenWidth > room && !shrinksToFit(request, candidate.slice(0, length), face))
      continue;
    appendHyphenatedPart(request, length, width, hyphenWidth);
    return length;
  }
  return 0;
}

/** Whether the line can shrink its spaces to keep `part` and a hyphen after it. */
function shrinksToFit(
  request: LineEndHyphenation,
  part: string,
  face: ReturnType<typeof styleForFontSlot>
): boolean {
  const { line, spaceShrink } = request;
  if (!spaceShrink) return false;
  const fit = spaceShrinkFit(
    line.spans,
    request.measurer,
    {
      text: part + VISIBLE_OPTIONAL_HYPHEN,
      style: face,
      lineWidth: line.width + request.gap,
      available: request.available,
      wordEnds: true,
      objects: inlineObjectStarts(line.drawings),
    },
    spaceShrink
  );
  if (fit !== 'inside') return false;
  line.borrowedSpace = true;
  return true;
}

/** Put the first `length` units of the word on the line, then the hyphen after them. */
function appendHyphenatedPart(
  request: LineEndHyphenation,
  length: number,
  width: number,
  hyphenWidth: number
): void {
  const { line, measurer, paragraphId } = request;
  const piece = request.pieces[request.pieceIndex]!;
  const face = styleForFontSlot(piece.style, piece.fontSlot);
  const text = piece.text.slice(request.consumed, request.consumed + length);
  const start = piece.start + request.consumed;
  const metrics = measurer.lineMetrics(face, lineBandText(piece, displayText(text, face)));
  const range = { paragraphId, start, end: start + length };
  line.width += request.gap;
  const x = request.lineOrigin + line.width;
  line.spans.push(
    automaticTextSpan(piece, range, text, piece.style, x, width, metrics.height, request.gap, false)
  );
  const hyphenRange = { paragraphId, start: range.end, end: range.end };
  const hyphen = automaticTextSpan(
    piece,
    hyphenRange,
    VISIBLE_OPTIONAL_HYPHEN,
    piece.style,
    x + width,
    hyphenWidth,
    metrics.height,
    0,
    true
  );
  line.spans.push({ ...hyphen, optionalHyphenBreak: true });
  line.width += width + hyphenWidth;
  growLineMetricsForText(line, metrics, whiteSpaceTextOf(piece, text), face);
  line.end = range.end;
}
