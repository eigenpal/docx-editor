import type { FieldAwarePiece } from './field-pieces.ts';
import { isFormFieldPlaceholder } from './fixed-width-spaces.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';

/** Text with a stable measured advance that can complete a space-compressed word. */
export function isSpaceShrinkWordPiece(piece: FieldAwarePiece): boolean {
  const field = piece.fieldAtom;
  if (
    piece.positionalTab ||
    piece.measureText !== undefined ||
    piece.inlineDrawing ||
    piece.anchoredAtom ||
    piece.advance ||
    piece.equation ||
    piece.noteSeparator ||
    // Form fields and page-number fields change after the line is decided.
    (field && !field.fixedResult)
  )
    return false;
  if (piece.projected) {
    // Body citations keep their atomic range, even when their display has several digits.
    // A field shown by its saved result (a cross-reference number) has a fixed width too.
    // Reserved page-local marks retain their existing policy.
    return (
      (piece.noteNav?.direction === 'to-note' ||
        (piece.noteNav === undefined && field?.fixedResult === true)) &&
      piece.end - piece.start === 1 &&
      piece.text.length > 0 &&
      !/\s/u.test(piece.text)
    );
  }
  return field === undefined && piece.end - piece.start === piece.text.length;
}

/**
 * Whether the empty result of a text form field completes the paragraph's last word: U+2002
 * text in a FORMTEXT field (ECMA-376 Part 1 §17.16.5.22) with `w:ffData` (CT_FFData,
 * §17.16.17). It takes the room of one zero for each space and never changes after the line is
 * decided. Dropdown choices, results that layout shows as one unit, and U+2002 outside such a
 * field are not included.
 */
export function isTextFieldPlaceholderPiece(piece: FieldAwarePiece): boolean {
  return (
    isFormFieldPlaceholder(piece) &&
    piece.fieldAtom?.formField === true &&
    piece.fieldAtom.formControl === undefined &&
    piece.measureText === undefined &&
    !isLayoutOwnedPiece(piece)
  );
}
