import type { FieldAwarePiece } from './field-pieces.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import type { StyleSpanRecord } from './semantic-records.ts';
import {
  isFixedWidthSpaceRun,
  isFormFieldPlaceholder,
  whiteSpaceTextOf,
} from './fixed-width-spaces.ts';
import { withoutLineEndWhitespace, withoutTrailingSpaces } from './trailing-spaces.ts';
import { measuredWidth } from './optional-hyphen-joining.ts';
import type { TextMeasurer } from './semantic-records.ts';
import type { FontSlot } from './script-itemization.ts';
import { isRunKerningEnabled } from './run-kerning.ts';
import { runStylesEqual, type ResolvedRunStyle } from './run-style.ts';
import { breaksAtCharacters } from './cjk-typography.ts';
import { OVERFLOW_TOLERANCE_PT } from './paragraph-alignment-tolerance.ts';
import { measureInlineDrawing } from './drawing-layout.ts';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import type { PendingLine } from './pending-line.ts';

/**
 * Spaces that may hang/clip at a line end instead of wrapping onto a new line: U+0020, U+3000,
 * and the fixed-width spaces of `fixed-width-spaces.ts`. Zero-width spaces among them hang too,
 * but zero-width spaces alone are not spaces. The placeholder of an empty text form field is
 * not white space: ask {@link isLineEndSpaceSpan} for a span, and check
 * `isFormFieldPlaceholder` for a piece.
 */
export function isCollapsibleLineEndWhitespace(text: string): boolean {
  // Most w:t candidates (CT_Text, ECMA-376 Part 1 §17.3.3.31) start with
  // an ASCII letter or digit. Only U+0020 can hang among ASCII characters.
  if (text.charCodeAt(0) < 128 && text[0] !== ' ') return false;
  let space = false;
  for (const char of text) {
    if (char === ' ' || char === '\u3000' || isFixedWidthSpaceRun(char)) space = true;
    else if (char !== '\u200b') return false;
  }
  return space;
}

/**
 * {@link isCollapsibleLineEndWhitespace} for a placed span. The placeholder of an empty text
 * form field is not white space.
 */
export function isLineEndSpaceSpan(span: Pick<StyleSpanRecord, 'text'>): boolean {
  return isCollapsibleLineEndWhitespace(whiteSpaceTextOf(span, span.text));
}

/**
 * Whether the space that opens `pieces[index]` is the trailing space of the word before the
 * ignored page breaks in front of it. A table cell lays its text out as though the breaks
 * were absent, and then the word and its space are one candidate with one style, so the
 * space hangs only when it overflows, not because it ends the paragraph.
 */
export function endsWordAcrossIgnoredBreaks(
  pieces: readonly { readonly text: string; readonly style: object }[],
  index: number,
  candidate: string,
  lastEmitted: string
): boolean {
  if (candidate !== ' ' || !/\S$/u.test(lastEmitted)) return false;
  let before = index - 1;
  while (pieces[before]?.text === PAGE_BREAK_CHAR) before--;
  return before < index - 1 && pieces[before]?.style === pieces[index]!.style;
}

interface ClippedWordEnd {
  readonly length: number;
  readonly visibleWidth: number;
  readonly width: number;
}

/**
 * The room a line-end space is fitted against. Line-end spaces hang where they cannot fit,
 * also at the end of a passage beside a wrapping object (`wp:wrapSquare`, ECMA-376 Part 1,
 * 20.4.2.17), where the line has no room left (`available` is 0). There they still stay on
 * the line that they end and never move to a line of their own. A line with room keeps it:
 * punctuation that hangs past the margin does not widen the room for the space after it.
 */
export function hangingRoom(hangs: boolean, available: number, lineWidth: number): number {
  return hangs && available <= 0 ? Math.max(0, lineWidth) : available;
}

/** Whether a piece `fitWidth` wide crosses the line end, fitted against {@link hangingRoom}. */
export function crosses(
  hangs: boolean,
  line: { readonly width: number },
  fitWidth: number,
  available: number
): boolean {
  return line.width + fitWidth > hangingRoom(hangs, available, line.width) + OVERFLOW_TOLERANCE_PT;
}

/**
 * {@link crosses} for the pieces of one paragraph. The U+0020 spaces (`w:t`, CT_Text, ECMA-376
 * Part 1 §17.3.3.31) that end a paragraph directly after a `wp:inline` drawing (CT_Inline,
 * §20.4.2.8, in `w:drawing`, CT_Drawing, §17.3.3.9) stay on the drawing's line when the
 * drawing alone is wider than that line. The drawing is in line with the text "like a character
 * glyph", so the spaces hang after it as they hang after a word. Every other candidate past
 * the line end crosses it.
 *
 * With `endSpacesWrapAfterDrawing` (`wideDrawingWrapsAlone`), the spaces after a drawing that
 * opens the paragraph cross the line end too. `wrapsSpace` names them: such a space keeps its
 * advance on the next line. A line that a float narrows (`lineWhole`) keeps its spaces.
 */
export function lineEndCrossing(
  pieces: readonly FieldAwarePiece[],
  flow: ParagraphFlowOptions | undefined,
  lineWhole: () => boolean
) {
  let tail: DrawingEndSpaces | undefined;
  // Read once and only for a line with a drawing, so a long run of spaces stays linear.
  const endSpaces = () => (tail ??= drawingEndSpacesOf(pieces));
  const wraps =
    flow?.endSpacesWrapAfterDrawing === true &&
    !flow.startOffset &&
    !flow.spaceShrink &&
    !flow.firstLineMarkerAscent &&
    !flow.firstLineMinimumBaseline;
  const wrapsSpace = (
    index: number,
    line: Pick<PendingLine, 'drawings'>,
    available: number
  ): boolean =>
    wraps &&
    line.drawings.length === 1 &&
    // The drawing is the first piece, so nothing stands before it on its line.
    endSpaces().from === 1 &&
    index >= 1 &&
    endSpaces().drawingWidth > available + OVERFLOW_TOLERANCE_PT &&
    lineWhole();
  const crossesLineEnd = (
    index: number,
    hangs: boolean,
    line: Pick<PendingLine, 'width' | 'drawings'>,
    fitWidth: number,
    available: number
  ): boolean => {
    if (!crosses(hangs, line, fitWidth, available)) return false;
    if (!hangs || line.drawings.length === 0) return true;
    const { from, drawingWidth } = endSpaces();
    return (
      index < from ||
      drawingWidth <= available + OVERFLOW_TOLERANCE_PT ||
      wrapsSpace(index, line, available)
    );
  };
  return { crosses: crossesLineEnd, wrapsSpace };
}

interface DrawingEndSpaces {
  /** The first piece of the paragraph-end spaces; no piece reaches it when there are none. */
  readonly from: number;
  readonly drawingWidth: number;
}

/** The U+0020 spaces that end `pieces` directly after a `wp:inline` drawing. */
function drawingEndSpacesOf(pieces: readonly FieldAwarePiece[]): DrawingEndSpaces {
  for (let at = pieces.length - 1; at >= 0; at--) {
    const piece = pieces[at]!;
    const projection = piece.inlineDrawing?.projection;
    if (projection) {
      // Only `wp:inline` has a `wp:docPr` id. Legacy VML and embedded objects have none.
      if (projection.docPrId === null) break;
      return { from: at + 1, drawingWidth: measureInlineDrawing(projection).totalWidth };
    }
    if (isLayoutOwnedPiece(piece) || withoutTrailingSpaces(piece.text).length > 0) break;
  }
  return { from: Infinity, drawingWidth: 0 };
}

/** The advance of a word without its trailing spaces; undefined when it has none, or no ink. */
export function wordInkWidth(text: string, measure: (text: string) => number): number | undefined {
  const ink = withoutLineEndWhitespace(text);
  return ink.length === 0 || ink.length === text.length ? undefined : measure(ink);
}

/**
 * Keep the last word when only its trailing spaces or final gap cross the margin.
 * w:spacing (CT_SignedTwipsMeasure, ECMA-376 Part 1 §17.3.2.35) adds space
 * before the next character. After the last visible glyph, only the unused part
 * of a positive gap can fall outside the line. Keep all interior advances.
 */
export function clipWordEnd(
  text: string,
  width: number,
  remaining: number,
  measure: (text: string) => number,
  finalSpacing: number
): ClippedWordEnd | undefined {
  if (width <= remaining + OVERFLOW_TOLERANCE_PT) return undefined;
  // U+3000 participates in kinsoku groups; leave those authored groups to the CJK breaker.
  // A zero-width space after a space hangs with it.
  const length = withoutLineEndWhitespace(text).length;
  if (length === 0 || (length === text.length && finalSpacing <= 0)) return undefined;
  const visibleWidth = length === text.length ? width : measure(text.slice(0, length));
  if (visibleWidth > remaining + OVERFLOW_TOLERANCE_PT) {
    if (remaining <= 0 || visibleWidth - finalSpacing > remaining + OVERFLOW_TOLERANCE_PT)
      return undefined;
    return { length, visibleWidth: remaining, width: remaining };
  }
  return { length, visibleWidth, width: Math.max(visibleWidth, remaining) };
}

/** Only the fill receives the clipping flag; alignment still sees the whole visible word. */
export function appendWordEnd(
  spans: StyleSpanRecord[],
  span: StyleSpanRecord,
  clipped: ClippedWordEnd | undefined
): void {
  if (!clipped || clipped.length === span.text.length) {
    spans.push(span);
    return;
  }
  const split = span.range.start + clipped.length;
  spans.push(
    {
      ...span,
      text: span.text.slice(0, clipped.length),
      range: { ...span.range, end: split },
      box: { ...span.box, width: clipped.visibleWidth },
    },
    {
      ...span,
      text: span.text.slice(clipped.length),
      range: { ...span.range, start: split },
      box: {
        ...span.box,
        x: span.box.x + clipped.visibleWidth,
        width: Math.max(0, span.box.width - clipped.visibleWidth),
      },
      lineEndWhitespace: true,
    }
  );
}

/**
 * Justification (w:jc, CT_Jc, ECMA-376 Part 1 §17.3.1.13, ST_Jc §17.18.44)
 * moved the last word to the right edge. Keep all its trailing U+0020 positions
 * in w:t (CT_Text, §17.3.3.31) at that edge, including the word's own space.
 * Count back from the end because justification can split earlier text spans.
 */
export function clipJustifiedSpaces(
  spans: readonly StyleSpanRecord[],
  tailCount: number,
  edge: number
): readonly StyleSpanRecord[] {
  const index = spans.length - tailCount - 1;
  const word = spans[index];
  if (!word || tailCount <= 0) return spans;
  const result = spans.slice(0, index);
  const length = withoutTrailingSpaces(word.text).length;
  if (
    length &&
    length < word.text.length &&
    word.range.end - word.range.start === word.text.length &&
    !word.projected
  ) {
    const width = Math.max(0, edge - word.box.x);
    const fitted = { ...word, box: { ...word.box, width } };
    appendWordEnd(result, fitted, { length, width, visibleWidth: width });
  } else result.push(word);
  for (let i = index + 1; i < spans.length; i++) {
    const span = spans[i]!;
    if (span.box.width && !isLineEndSpaceSpan(span)) return spans;
    result.push({
      ...span,
      box: { ...span.box, x: edge, width: 0 },
      ...(span.text.endsWith(' ') ? { lineEndWhitespace: true } : {}),
    });
  }
  return result;
}

/**
 * Whether the spaces that end a paragraph take room on its last line instead of hanging. They
 * hang only when their run has the paragraph's direction, which is also where alignment puts
 * them (`bidi-trailing-spaces.ts`).
 */
function endSpacesTakeRoom(style: StyleSpanRecord['style'], paragraphRtl: boolean): boolean {
  const direction = style.shaping?.runDirection;
  return direction !== undefined && (direction === 'rtl') !== paragraphRtl;
}

/**
 * The paragraph-end spaces after a candidate that ends at `offset` in `pieces[index]`.
 * `takesRoom`: only spaces follow, and the candidate's own run keeps them on the line, so they
 * neither hang nor clip. `room`: the advance of the following spaces that take room, which the
 * last word must fit together with, or the line keeps a word that wraps. Both are off when
 * anything else follows the candidate. Where spaces take room as characters
 * (`breaksAtCharacters`), they are placed on their own, so the last word needs no room for them.
 */
export function paragraphEndSpacesOf<
  P extends {
    readonly text: string;
    readonly style: StyleSpanRecord['style'];
    readonly fontSlot?: FontSlot;
  },
>(
  pieces: readonly P[],
  paragraphRtl: boolean,
  measurer: TextMeasurer,
  typography: Parameters<typeof breaksAtCharacters>[0]
): (index: number, offset: number, candidate: string, lineWidth: number) => EndSpaces {
  const placedAsCharacters = breaksAtCharacters(typography);
  // The paragraph's last visible character, found once: only spaces follow a position at or
  // past it, so each candidate's test is a comparison and a long space run stays linear.
  let lastIndex = -1;
  let lastOffset = -1;
  for (let at = pieces.length - 1; at >= 0 && lastIndex < 0; at--) {
    const text = pieces[at]!.text;
    for (let i = text.length - 1; i >= 0; i--) {
      const char = text[i];
      if (
        isFormFieldPlaceholder(pieces[at]!) ||
        (char !== ' ' && char !== '\u3000' && char !== '\u200b' && !isFixedWidthSpaceRun(char!))
      ) {
        lastIndex = at;
        lastOffset = i;
        break;
      }
    }
  }
  return (index, offset, candidate, lineWidth) => {
    if (index < lastIndex || (index === lastIndex && offset <= lastOffset)) return NO_END_SPACES;
    const takesRoom = endSpacesTakeRoom(pieces[index]!.style, paragraphRtl);
    // Only the last word needs the room; a space candidate is itself one of the spaces.
    if (isCollapsibleLineEndWhitespace(candidate)) return takesRoom ? TAKES_ROOM : NO_END_SPACES;
    if (placedAsCharacters) return NO_END_SPACES;
    let room = 0;
    for (let at = index; at < pieces.length; at++) {
      const text = at === index ? pieces[at]!.text.slice(offset) : pieces[at]!.text;
      if (text.length > 0 && endSpacesTakeRoom(pieces[at]!.style, paragraphRtl))
        room += measuredWidth(text, pieces[at]!.style, pieces[at]!.fontSlot, measurer);
    }
    // Spaces wider than a whole line hang on any line, so they ask the last word for nothing.
    return { takesRoom, room: room < lineWidth ? room : 0 };
  };
}

interface EndSpaces {
  readonly takesRoom: boolean;
  readonly room: number;
}

const TAKES_ROOM = { takesRoom: true, room: 0 } as const;
const NO_END_SPACES = { takesRoom: false, room: 0 } as const;

/**
 * Adjust adjacent text on this line only. Inside a run the previous word supplies
 * its trailing space. At a run boundary check the preceding span's style first.
 */
export function pairKern(
  previous: string | StyleSpanRecord,
  next: string,
  style: ResolvedRunStyle,
  measure: (text: string) => number,
  piece: FieldAwarePiece
): number {
  if (typeof previous === 'string') return spaceKern(previous, next, style, measure);
  if (piece.fontSlot || piece.measureText !== undefined || isLayoutOwnedPiece(piece)) return 0;
  return punctuationKern(previous, next, style, measure);
}

/**
 * The kerning pair between a word's trailing space and the first letter of the next word of
 * the same run, in points (negative tightens). Words are measured one at a time, so a pair
 * whose first glyph is a space never reaches the shaper. In a
 * `w:kern` run at 48pt bold, the space before an "A" advances by the font's space-A pair.
 * Zero when the run does not kern.
 */
function spaceKern(
  previous: string,
  next: string,
  style: ResolvedRunStyle,
  measure: (text: string) => number
): number {
  if (!previous.endsWith(' ') || next.length === 0 || !isRunKerningEnabled(style)) return 0;
  const first = String.fromCodePoint(next.codePointAt(0)!);
  return measure(` ${first}`) - measure(' ') - measure(first);
}

/**
 * ECMA-376 Part 1, w:r (CT_R, §17.3.2.25) and w:kern (CT_HpsMeasure, §17.3.2.19).
 * A run boundary need not change the typeface or kerning threshold. For matching
 * Latin runs on one line, preserve the pair adjustment before a punctuation mark.
 * Measure only the adjacent characters, never the whole preceding span.
 */
function punctuationKern(
  previous: StyleSpanRecord,
  next: string,
  style: ResolvedRunStyle,
  measure: (text: string) => number
): number {
  if (!/^[.,:;]/.test(next) || !isRunKerningEnabled(style)) return 0;
  const letter = previous.text.at(-1);
  if (
    !letter ||
    !/[a-zA-Z]/.test(letter) ||
    previous.fontSlot ||
    previous.equation ||
    style.shaping?.direction === 'rtl' ||
    style.border ||
    !runStylesEqual(previous.style, style)
  )
    return 0;
  const mark = next[0]!;
  const adjustment = measure(letter + mark) - measure(letter) - measure(mark);
  return adjustment < 0 && -adjustment < previous.box.width ? adjustment : 0;
}
