// Words that cross runs which differ only in their paint.
//
// `w:color` (ECMA-376 Part 1, §17.3.2.6, `CT_Color`) and `w:u` (§17.3.2.40, `CT_Underline`) do
// not change glyphs or advances, so a word keeps its hyphenation points when one of them changes
// inside it. The runs keep their own pieces, styles, and model ranges: this module only reads the
// text beside a run boundary. A boundary that changes anything else ends the readable word.

import { pieceSourceKey } from '../bidi-piece-coalescing.ts';
import type { CjkParagraphBreaks } from '../cjk-paragraph-breaks.ts';
import { wordBoundaries } from '../cjk-line-break.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import type { ScanlineInterval } from '../drawing-wrap.ts';
import { fitTextGroupOf } from '../fit-text-groups.ts';
import { OVERFLOW_TOLERANCE_PT } from '../paragraph-alignment-tolerance.ts';
import type { PendingLine } from '../pending-line.ts';
import { runStylesEqual } from '../run-style.ts';

/** The run properties that change only the paint of a glyph. */
const PAINT_PROPERTIES: ReadonlySet<string> = new Set(['color', 'u']);
/** The most runs of one word that layout reads. A word with more runs is not hyphenated. */
const MAX_WORD_PIECES = 64;
const LATIN_END = /\p{Script=Latin}$/u;
const LATIN_START = /^\p{Script=Latin}/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;

/** The text around a line-end candidate, with one unit for each model character. */
export interface WordText {
  readonly text: string;
  /** The model offset of `text[0]`. */
  readonly start: number;
  /** Where the candidate ends in `text`, with the rest of its word from later runs. */
  readonly end: number;
  /** The piece before `text`, and the piece after it when `end` closes a piece. */
  readonly before: FieldAwarePiece | undefined;
  readonly next: FieldAwarePiece | undefined;
}

/** Reads the text around `pieces[pieceIndex].text.slice(consumed, boundary)`, or null. */
export type WordTextReader = (
  pieceIndex: number,
  consumed: number,
  boundary: number
) => WordText | null;

/** The piece's metadata without its paint, or null for a piece that is not plain text. */
function layoutKey(piece: FieldAwarePiece): string | null {
  if (fitTextGroupOf(piece) !== undefined) return null;
  const props = piece.props.filter((property) => !PAINT_PROPERTIES.has(property.localName));
  return pieceSourceKey({ ...piece, props });
}

function differOnlyInPaint(left: FieldAwarePiece, right: FieldAwarePiece): boolean {
  const key = layoutKey(left);
  return (
    key !== null &&
    key === layoutKey(right) &&
    runStylesEqual(left.style, {
      ...right.style,
      color: left.style.color,
      underline: left.style.underline,
    })
  );
}

/** Whether one word runs from `pieces[index - 1]` into `pieces[index]`. */
export type PaintSeams = (index: number) => boolean;

/** The `PaintSeams` of one paragraph. */
export function paintSeams(
  pieces: readonly FieldAwarePiece[],
  sourceBoundaries: ReadonlySet<number> | undefined
): PaintSeams {
  const joined = new Map<number, boolean>();
  return (index) => {
    const left = pieces[index - 1];
    const right = pieces[index];
    if (!left || !right) return false;
    let answer = joined.get(index);
    if (answer === undefined) {
      answer =
        left.end === right.start &&
        LATIN_END.test(left.text.slice(-2)) &&
        LATIN_START.test(right.text) &&
        !sourceBoundaries?.has(right.start) &&
        differOnlyInPaint(left, right);
      joined.set(index, answer);
    }
    return answer;
  };
}

/**
 * Where a pen at `pen` looks for the passage it stands in, among the `passages` that floating
 * objects leave on its line.
 */
export type WordPassageX = (
  line: PendingLine,
  pen: number,
  passages: readonly ScanlineInterval[]
) => number;

/**
 * The `WordPassageX` of one paragraph.
 *
 * A passage beside a float (`wp:wrapSquare`, §20.4.2.17, `CT_WrapSquare`) can end exactly where
 * a run ends. The pen is then in no passage and moves past the float, which is right between two
 * words. Inside a word that only changes its paint, the pen must stay, so that the word breaks
 * where the same word in one run breaks. The pen then looks from the last letters on the line.
 */
export function wordPassageX(pieces: readonly FieldAwarePiece[], joins: PaintSeams): WordPassageX {
  let indexes: ReadonlyMap<number, number> | undefined;
  return (line, pen, passages) => {
    const last = line.spans.at(-1);
    if (!last || last.range.end !== line.end) return pen;
    const { x, width } = last.box;
    if (Math.abs(x + width - pen) > OVERFLOW_TOLERANCE_PT) return pen;
    const passage = passages.find(
      ({ start, end }) => x >= start - OVERFLOW_TOLERANCE_PT && x < end
    );
    if (!passage || pen < passage.end - 0.000_001) return pen;
    indexes ??= new Map(pieces.map((piece, index) => [piece.start, index]));
    const index = indexes.get(line.end);
    return index !== undefined && joins(index) ? x : pen;
  };
}

/** The `WordTextReader` of one paragraph. It asks about a run boundary only at a line end. */
export function wordTextReader(
  pieces: readonly FieldAwarePiece[],
  joins: PaintSeams,
  breaks: CjkParagraphBreaks | null | undefined
): WordTextReader {
  return (pieceIndex, consumed, boundary) => {
    const piece = pieces[pieceIndex]!;
    let { text, start } = piece;
    let end = boundary;
    let first = pieceIndex;
    let last = pieceIndex;
    // The rest of the word, to the first place where its last run may end a line.
    let closes = boundary === piece.text.length;
    while (closes && joins(last + 1)) {
      if ((last += 1) - pieceIndex >= MAX_WORD_PIECES) return null;
      const right = pieces[last]!;
      const to = (breaks?.boundaries(right) ?? wordBoundaries(right.text, true))[0]!;
      text += right.text.slice(0, to);
      end += to;
      closes = to === right.text.length;
    }
    // The start of the word, also when it is on this line or on the line before.
    let at = consumed;
    while (at > 0 && LETTER_OR_MARK.test(piece.text[at - 1]!)) at -= 1;
    while (at === 0 && joins(first)) {
      if (pieceIndex - (first -= 1) >= MAX_WORD_PIECES) return null;
      const left = pieces[first]!;
      const from = left.text.lastIndexOf(' ') + 1;
      const head = left.text.slice(from);
      text = head + text;
      start = left.start + from;
      end += head.length;
      at = from;
    }
    return {
      text,
      start,
      end,
      before: start === pieces[first]!.start ? pieces[first - 1] : undefined,
      next: closes ? pieces[last + 1] : undefined,
    };
  };
}
