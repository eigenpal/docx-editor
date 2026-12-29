import {
  type LineOpenDecision,
  lineOpenDecisionAt,
  opensLeaderOrDecimalAtSeam,
  wordBoundaries,
} from './cjk-line-break.ts';
import { labelOpensAtRunSeam } from './east-asia-symbol-hint.ts';
import { hintedBulletSurplus } from './hinted-bullet-reserve.ts';
import { opensAtNonJoinerSeam } from './non-joiner-break.ts';
import { measureDisplayText } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import type { TextMeasurer } from './semantic-records.ts';
import { isFormFieldPlaceholder, placeholderMeasureText } from './fixed-width-spaces.ts';
import { isSpaceShrinkWordPiece } from './space-shrink-piece.ts';

// A form field placeholder completes a word as the zeros it is measured as (`fixed-width-spaces.ts`).
const wordPiece = (piece: FieldAwarePiece): boolean =>
  isSpaceShrinkWordPiece(piece) || isFormFieldPlaceholder(piece);
const wordText = (piece: FieldAwarePiece): string => placeholderMeasureText(piece, piece.text);

// A justified word (w:jc, CT_Jc, ECMA-376 Part 1 §17.3.1.13) can end at a
// wrapping w:br (CT_Br, §17.3.3.1) or w:tab (CT_Empty, §17.3.3.32).
// A w:r boundary (CT_R, §17.3.2.25) before that character keeps the same fit.
const endsWord = (ch: string | undefined): boolean => ch === ' ' || ch === '\n' || ch === '\t';

// A w:r boundary (CT_R, ECMA-376 Part 1 §17.3.2.25) can separate punctuation from its word.
// For justified w:jc (CT_Jc, §17.3.1.13), fit both with the same space budget.
export function continuesShrinkWord(
  decision: LineOpenDecision,
  left: string,
  right: string
): boolean {
  if (decision === 'continues') return true;
  if (decision !== 'kinsoku') return false;
  // w:kinsoku (CT_OnOff, ECMA-376 Part 1 §17.3.1.16) can keep an
  // ellipsis or a period from starting a line. A dotted ending can
  // span several w:r elements (CT_R, §17.3.2.25). Count its entire
  // width when fitting justified text (w:jc, CT_Jc, §17.3.1.13).
  return (
    (/^[,.;:!?…]/u.test(right) && /[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]$/u.test(left)) ||
    (/^[.…]/u.test(right) && /[.…]$/u.test(left))
  );
}

/** Measure a complete word and stable body citations before testing its opening fragment.
 * Source-run seams retain their styles and model ranges. Cached tails make a word split
 * across many runs linear in its piece count, including tails that cannot borrow space.
 */
export function spaceShrinkWordTail(pieces: readonly FieldAwarePiece[], measurer: TextMeasurer) {
  const cache = new Map<number, number | undefined>();
  const continues = (left: FieldAwarePiece, right: FieldAwarePiece) =>
    wordPiece(left) &&
    wordPiece(right) &&
    right.text.length > 0 &&
    !labelOpensAtRunSeam(left, right) &&
    continuesShrinkWord(
      lineOpenDecisionAt(wordText(left), wordText(right), false),
      wordText(left),
      wordText(right)
    );
  return (pieceIndex: number, boundary: number): number | undefined => {
    const piece = pieces[pieceIndex]!;
    const next = pieces[pieceIndex + 1];
    if (boundary !== piece.text.length || !next || !continues(piece, next)) return undefined;
    // A break after a zero-width non-joiner ends the word, so nothing follows it.
    if (opensAtNonJoinerSeam(pieces, pieceIndex + 1)) return undefined;
    // A leader or a decimal after the space opens its own word, also when a w:r boundary
    // (CT_R, ECMA-376 Part 1 §17.3.2.25) separates its first two characters.
    if (opensLeaderOrDecimalAtSeam(pieces, pieceIndex + 1)) return undefined;
    const start = pieceIndex + 1;
    if (cache.has(start)) return cache.get(start);
    const pending: { index: number; width: number }[] = [];
    let tail: number | undefined;
    for (let index = start; index < pieces.length; index += 1) {
      if (cache.has(index)) {
        tail = cache.get(index);
        break;
      }
      const current = pieces[index]!;
      const text = wordText(current);
      // In justified text (w:jc, CT_Jc, ECMA-376 Part 1, 17.3.1.13),
      // a w:r boundary (CT_R, 17.3.2.25) must not turn a nonbreaking
      // space in w:t (CT_Text, 17.3.3.31) into a word end. Count its
      // advance with the word, even if the punctuation starts another run.
      const space = text.search(/[^\S\u00a0\u2007\u202f]/u);
      const word = space < 0 ? text : text.slice(0, space);
      if (
        !wordPiece(current) ||
        !/^[\p{Script=Latin}\p{Script=Cyrillic}\p{N}\p{P}\u00a0\u2007\u202f]+$/u.test(word) ||
        wordBoundaries(word, true).length !== 1
      ) {
        cache.set(index, undefined);
        break;
      }
      const face = styleForFontSlot(current.style, current.fontSlot);
      pending.push({
        index,
        width:
          measureDisplayText(word, face, measurer) +
          hintedBulletSurplus(current, word, face, measurer),
      });
      if (space >= 0) {
        // A tab or a text-wrapping break ends the line's last word as a space does.
        tail = endsWord(text[space]) ? 0 : undefined;
        break;
      }
      const following = pieces[index + 1];
      if (!following) {
        tail = 0;
        break;
      }
      if (wordPiece(following) && endsWord(wordText(following)[0])) {
        tail = 0;
        break;
      }
      if (!continues(current, following)) break;
    }
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const entry = pending[index]!;
      if (tail !== undefined) tail += entry.width;
      cache.set(entry.index, tail);
    }
    return cache.get(start);
  };
}
