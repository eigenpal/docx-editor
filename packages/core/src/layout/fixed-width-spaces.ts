// Fixed-width spaces in run text (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31).
//
// EN SPACE (U+2002), EM SPACE (U+2003) and FOUR-PER-EM SPACE (U+2005) are white space for line
// breaking, as U+0020 is:
//
// - A line can end after a run of them, and never before it. The run stays on the line of the
//   word before it and hangs past the text edge when it does not fit. It is never cut, also
//   when it opens a line and is wider than that line.
// - At a line end the run takes no part in the aligned width (`w:jc`, CT_Jc, §17.3.1.13 and
//   ST_Jc, §17.18.44): a centered or right-aligned line places its visible text, and a
//   justified line ends its last word at the text edge.
// - A paragraph that ends with them keeps the line of its last word as its last line.
// - They keep their own advance. Justification does not stretch them.
//
// The other fixed-width spaces (U+2000, U+2001, U+2004, U+2006 to U+200A) are not handled here.
//
// One exception. A text form field (FORMTEXT, §17.16.5.22; `w:fldChar`, CT_FldChar, §17.16.18)
// shows a run of U+2002 as its empty result. The U+2002 run that opens the result of such a
// field is a placeholder, not white space: it takes room on its line, it counts in the aligned
// width, it sets the line height, and no line ends before, inside, or after it. Each of its
// characters takes the advance of the digit zero (`placeholderMeasureText`). A U+2002 later
// in the same result is ordinary white space. The same holds for a text form field in a
// `w:fldSimple` (CT_SimpleField, §17.16.19).
//
// Limits: any other field result that layout shows as one unit keeps its spaces inside that
// unit, a run that shapes against the text of a neighbouring run (a joining script) is not cut,
// and a text form field inside the result of another field has no placeholder.
//
// This module isolates each run in a piece of its own, so the rules for a run of spaces between
// two source runs apply to it unchanged. Source text and model offsets never change.

import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import { STARTS_WITH_BREAKING_SPACE } from './cjk-line-break.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import type { StyleSpanRecord } from './semantic-records.ts';

const EN_SPACE = 0x2002;
const EM_SPACE = 0x2003;
const FOUR_PER_EM_SPACE = 0x2005;
// The line-break and white-space rules read text. A placeholder must read as text that takes
// room and allows no line end on either side, and U+00A0 is that text: the rules see it in
// place of the placeholder (`placeholderSeam`, `whiteSpaceTextOf`). The source text stays.
const NO_BREAK_SPACE = '\u00a0';

/** On a result piece from the paragraph walk: its text is placeholder text. */
const placeholderText = Symbol('form-field-placeholder-text');
/** On a placeholder piece or span: the model offset where that run of spaces starts. */
const placeholder = Symbol('form-field-placeholder');
/** On the piece after a placeholder: the model offset of the seam between the two. */
const followsPlaceholder = Symbol('follows-form-field-placeholder');
type Marked = {
  readonly [placeholderText]?: true;
  readonly [placeholder]?: number;
  readonly [followsPlaceholder]?: number;
};

/**
 * A FORMTEXT result piece for the paragraph walk, with its placeholder text in a marked piece
 * of its own. `field.placeholderEnd` is the model offset where the placeholder ends so far: the
 * result start at first, then the end of each piece that holds only U+2002. A later piece that
 * holds only U+2002 is placeholder text too when it continues a U+2002 run that follows U+0020. The mark says only
 * that the whole piece is placeholder text, so it stays true when a later pass cuts the piece
 * or moves its offsets. No pass joins the piece to a neighbour: a field result piece is never
 * merged (`coalesceBidiPieces`).
 */
export function withFormTextPlaceholder(
  field: { placeholderEnd?: number; resultEndsWithSpace?: boolean },
  piece: FieldAwarePiece
): FieldAwarePiece[] {
  const { text, start } = piece;
  if (field.placeholderEnd === undefined || text.length === 0) return [piece];
  const afterSpace = field.resultEndsWithSpace === true;
  const literal = piece.end - start === text.length && isRunOf(text, isEnSpace);
  // The U+2002 run that follows U+0020 continues over pieces of one U+2002 each.
  field.resultEndsWithSpace = text.endsWith(' ') || (literal && afterSpace);
  if (field.placeholderEnd !== start) {
    // A later run of U+2002 right after U+0020 is placeholder text too: it takes room and line
    // height, and it opens the next line when it does not fit. After other text it stays
    // line-end white space.
    return literal && afterSpace
      ? [{ ...piece, [placeholderText]: true } as FieldAwarePiece]
      : [piece];
  }
  let length = 0;
  // A piece that is not its own text one to one (a positional tab) ends the placeholder.
  if (piece.end - start === text.length) {
    while (length < text.length && text.charCodeAt(length) === EN_SPACE) length += 1;
  }
  field.placeholderEnd = length > 0 && length === text.length ? piece.end : -1;
  if (length === 0) return [piece];
  const marked = { ...piece, [placeholderText]: true } as FieldAwarePiece;
  if (length === text.length) return [marked];
  return [
    { ...marked, text: text.slice(0, length), end: start + length },
    { ...piece, text: text.slice(length), start: start + length },
  ];
}

/**
 * {@link withFormTextPlaceholder} for the result of a `w:fldSimple` text form field: the pieces
 * from `first` on, whose result starts at model offset `resultStart`. A result that layout shows
 * as one unit is a placeholder when all its text is U+2002.
 */
export function markSimpleFormTextResult(
  pieces: FieldAwarePiece[],
  first: number,
  resultStart: number
): void {
  const field = { placeholderEnd: resultStart };
  for (const piece of pieces.splice(first)) {
    if (piece.end - piece.start === piece.text.length) {
      pieces.push(...withFormTextPlaceholder(field, piece));
    } else {
      const whole = field.placeholderEnd === piece.start && isRunOf(piece.text, isEnSpace);
      field.placeholderEnd = whole ? piece.end : -1;
      pieces.push(whole ? ({ ...piece, [placeholderText]: true } as FieldAwarePiece) : piece);
    }
  }
}

const isEnSpace = (unit: number): boolean => unit === EN_SPACE;

function isRunOf(text: string, accepts: (unit: number) => boolean): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (!accepts(text.charCodeAt(index))) return false;
  }
  return text.length > 0;
}

function isFixedWidthSpace(unit: number): boolean {
  return unit === EN_SPACE || unit === EM_SPACE || unit === FOUR_PER_EM_SPACE;
}

/** Whether `text` holds only U+2002, U+2003 and U+2005, and at least one of them. */
export function isFixedWidthSpaceRun(text: string): boolean {
  return isRunOf(text, isFixedWidthSpace);
}

function holdsFixedWidthSpace(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (isFixedWidthSpace(text.charCodeAt(index))) return true;
  }
  return false;
}

/**
 * Literal text that maps one to one to its model range. A piece that shapes against the text of
 * a neighbouring run stays whole: its parts would read that neighbour across the cut.
 */
function isLiteralText(piece: FieldAwarePiece): boolean {
  return (
    piece.measureText === undefined &&
    !piece.inlineDrawing &&
    !piece.equation &&
    !piece.breakKind &&
    !piece.noteSeparator &&
    !piece.noteNav &&
    !piece.unsupported &&
    !piece.anchoredAtom &&
    !isLayoutOwnedPiece(piece) &&
    piece.style.shaping?.context === undefined
  );
}

/**
 * A blank FORMDROPDOWN selection (ECMA-376 Part 1, 17.16.5.21)
 * reserves its width and line height. Both a saved result and the selected
 * w:listEntry (CT_String, 17.16.25) in w:ddList (CT_FFDDList, 17.16.9)
 * can supply those spaces. Keep the choice in one field atom.
 */
function isBlankDropdown(piece: FieldAwarePiece): boolean {
  return (
    piece.fieldAtom?.formControl?.kind === 'dropdown' &&
    isRunOf(piece.text, (unit) => unit === 0x20 || unit === EN_SPACE)
  );
}

/**
 * Give each run of U+2002, U+2003 and U+2005 a piece of its own. Mark blank
 * dropdown choices and leading U+2002 in text fields as placeholders.
 *
 * Returns `pieces` itself when no piece holds such a space.
 */
export function isolateFixedWidthSpaces(
  pieces: readonly FieldAwarePiece[]
): readonly FieldAwarePiece[] {
  if (!pieces.some((piece) => holdsFixedWidthSpace(piece.text) || isBlankDropdown(piece)))
    return pieces;
  const out: FieldAwarePiece[] = [];
  const push = (piece: FieldAwarePiece, isPlaceholder: boolean): void => {
    const previous = out[out.length - 1];
    // The seam after a placeholder is no line end. Text that is not shown (hidden text) can
    // stand between the two pieces: it leaves a gap in the offsets and no seam of its own.
    const follows =
      previous !== undefined && isFormFieldPlaceholder(previous) && previous.end <= piece.start;
    out.push(
      isPlaceholder || follows
        ? ({
            ...piece,
            ...(isPlaceholder ? { [placeholder]: piece.start } : {}),
            ...(follows ? { [followsPlaceholder]: piece.start } : {}),
          } as FieldAwarePiece)
        : piece
    );
  };
  for (const piece of pieces) {
    const { text } = piece;
    if (isBlankDropdown(piece)) {
      push(piece, true);
      continue;
    }
    if (!holdsFixedWidthSpace(text)) {
      push(piece, false);
      continue;
    }
    const marked = (piece as Marked)[placeholderText] === true;
    if (marked || !isLiteralText(piece)) {
      push(piece, marked);
      continue;
    }
    let from = 0;
    while (from < text.length) {
      const spaces = isFixedWidthSpace(text.charCodeAt(from));
      let to = from + 1;
      while (to < text.length && isFixedWidthSpace(text.charCodeAt(to)) === spaces) to += 1;
      push(
        from === 0 && to === text.length
          ? piece
          : {
              ...piece,
              text: text.slice(from, to),
              start: piece.start + from,
              end: piece.start + to,
            },
        false
      );
      from = to;
    }
  }
  return out;
}

/** Whether a piece or span holds a text field placeholder or a blank dropdown choice. */
export function isFormFieldPlaceholder(value: object): boolean {
  return (value as Marked)[placeholder] !== undefined;
}

/**
 * The text a placeholder is measured as: each U+2002 of the empty result of a text form field
 * (FORMTEXT, ECMA-376 Part 1, 17.16.5.22) takes the advance of the digit zero in the run's
 * face, which is wider than an en space in most sans-serif faces. Paint still draws `text`.
 * Other text is measured as it is.
 */
export function placeholderMeasureText(owner: object, text: string): string {
  return isFormFieldPlaceholder(owner) ? text.replace(/\u2002/g, '0') : text;
}

/** The marker a span cut from `piece` carries, so line alignment can find a placeholder. */
export function formFieldPlaceholderMarker(piece: object): { readonly [placeholder]?: number } {
  const start = (piece as Marked)[placeholder];
  return start === undefined ? {} : { [placeholder]: start };
}

/**
 * The two sides of the seam before a candidate of `piece`, as the line-break rules read them:
 * a placeholder reads as no-break spaces, so no line ends before or after it unless a breaking
 * space or a tab stands on the other side. Undefined when the seam touches no placeholder.
 *
 * The markers hold model offsets, so a part that a later pass cut from a marked piece reads
 * its own seam: inside the placeholder for a later part of it, and an ordinary seam for a
 * later part of the piece after it. A field result that layout shows as one unit keeps one
 * offset for all its parts: when it follows a placeholder, each part reads the seam after it.
 */
export function placeholderSeam(
  piece: FieldAwarePiece,
  consumed: number,
  lastEmitted: string,
  candidate: string
): { readonly lastEmitted: string; readonly candidate: string } | undefined {
  const at = piece.start + consumed;
  const start = (piece as Marked)[placeholder];
  const follows = (piece as Marked)[followsPlaceholder] === at;
  if (start === undefined && !follows) return undefined;
  return {
    lastEmitted: follows || (start !== undefined && at > start) ? NO_BREAK_SPACE : lastEmitted,
    candidate: start === undefined ? candidate : NO_BREAK_SPACE,
  };
}

/**
 * Whether no line can end before `piece`, whatever text comes before it: it is a placeholder,
 * or it follows one and does not open with a breaking space. For a pass that decides breaks
 * without the text before a piece (the table AutoFit minimum).
 */
export function continuesPlaceholderUnit(piece: FieldAwarePiece): boolean {
  if (isFormFieldPlaceholder(piece)) return true;
  const seam = placeholderSeam(piece, 0, '', piece.text);
  return seam !== undefined && !STARTS_WITH_BREAKING_SPACE.test(seam.candidate);
}

/** Whether the whole piece is a run of fixed-width spaces that hangs at a line end. */
export function hangsWhole(piece: FieldAwarePiece): boolean {
  return isFixedWidthSpaceRun(piece.text) && !isFormFieldPlaceholder(piece);
}

/** `text` as the white-space rules read it: a placeholder reads as a no-break space. */
export function whiteSpaceTextOf(owner: object, text: string): string {
  return text.length > 0 && isFormFieldPlaceholder(owner) ? NO_BREAK_SPACE : text;
}

/**
 * Mark the fixed-width spaces that end a line as line-end white space, with the other
 * line-end spaces (U+0020, U+3000) around them, so alignment places the text before them.
 * Spans that already hang, and lines that end without a fixed-width space, stay as they are.
 * A placeholder is not white space.
 */
export function hangTrailingFixedWidthSpaces(
  spans: readonly StyleSpanRecord[]
): readonly StyleSpanRecord[] {
  // A break that closes the line stands after the spaces and takes no room.
  let end = spans.length;
  while (end > 0 && spans[end - 1]!.box.width === 0 && isBreak(spans[end - 1]!.text)) end -= 1;
  let start = end;
  let found = false;
  while (start > 0) {
    const span = spans[start - 1]!;
    if (isFormFieldPlaceholder(span)) break;
    const fixed = isFixedWidthSpaceRun(span.text);
    if (!fixed && !isRunOf(span.text, isOtherLineEndSpace)) break;
    found ||= fixed && !span.lineEndWhitespace;
    start -= 1;
  }
  // A line of spaces only has no text to place: it stays as it is.
  if (!found || start === 0) return spans;
  return spans.map((span, index) =>
    index < start || index >= end || span.lineEndWhitespace
      ? span
      : { ...span, lineEndWhitespace: true as const }
  );
}

const isBreak = (text: string): boolean => text === '\n' || text === PAGE_BREAK_CHAR;

/** U+0020, U+3000, and the zero-width space that hangs with them. */
const isOtherLineEndSpace = (unit: number): boolean =>
  unit === 0x20 || unit === 0x3000 || unit === 0x200b;
