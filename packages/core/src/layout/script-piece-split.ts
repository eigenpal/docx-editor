// Split the pieces of a left-to-right paragraph where the script of their text changes.
//
// A left-to-right paragraph without right-to-left content takes no bidi resolution, so its
// pieces carry no shaping record. The shaper then reads the script of each piece from its own
// text (`shapeLayoutStyleRun`). A piece that mixes Latin and Tamil text must split at the script
// change first, or the Latin text would shape with the Tamil script rules, or the reverse.
import { classifyFontSlot, hasComplexScriptText } from '../store/package/font-slot-classes.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { itemizeScriptFontSlots } from './script-itemization.ts';

/** Plain text whose model offsets are its own characters, which a split cannot misplace. */
const isPlainText = (piece: FieldAwarePiece): boolean =>
  !piece.projected &&
  !piece.inlineDrawing &&
  !piece.anchoredAtom &&
  !piece.equation &&
  !piece.positionalTab &&
  !piece.breakKind &&
  !piece.fieldAtom &&
  !piece.noteNav &&
  !piece.unsupported &&
  !piece.advance &&
  piece.measureText === undefined &&
  piece.glyphOffsetPt === undefined &&
  piece.end - piece.start === piece.text.length;

/**
 * The pieces with each plain piece split at the script changes of its text. Common characters
 * (spaces, digits, punctuation) stay with the script before them, as script itemization
 * resolves them. Returns `pieces` itself when no piece splits.
 */
export function splitPiecesByScript(
  pieces: readonly FieldAwarePiece[]
): readonly FieldAwarePiece[] {
  let result: FieldAwarePiece[] | undefined;
  pieces.forEach((piece, index) => {
    const parts = isPlainText(piece) && hasComplexScriptText(piece.text) ? scriptParts(piece) : [];
    if (parts.length < 2) {
      result?.push(piece);
      return;
    }
    result ??= pieces.slice(0, index);
    for (const { from, to } of parts) {
      result.push({
        ...piece,
        text: piece.text.slice(from, to),
        start: piece.start + from,
        end: piece.start + to,
      });
    }
  });
  return result ?? pieces;
}

/**
 * The `[from, to)` ranges of one script in a piece's text.
 *
 * A character outside the slot table (a modifier letter, Georgian) counts as Common here, so it
 * stays with its neighbour and never stops the split of the rest of the piece. The text is
 * replaced unit for unit, so the offsets do not move.
 */
function scriptParts(piece: FieldAwarePiece): { from: number; to: number }[] {
  let text = '';
  for (const character of piece.text) {
    text +=
      classifyFontSlot(character.codePointAt(0)!) === undefined
        ? ' '.repeat(character.length)
        : character;
  }
  const items = itemizeScriptFontSlots(text, 0, {
    paragraphs: [{ start: 0, end: text.length, level: 0 }],
    levels: new Uint8Array(text.length),
  });
  const parts: { from: number; to: number; script: string }[] = [];
  for (const item of items) {
    const last = parts[parts.length - 1];
    if (last && last.script === item.script) last.to = item.to;
    else parts.push({ from: item.from, to: item.to, script: item.script });
  }
  return parts;
}
