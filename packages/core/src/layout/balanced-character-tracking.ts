// Character spacing with balanced single-byte and double-byte widths.
//
// With `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3), the
// authored character spacing of a run (`w:rPr/w:spacing`, CT_SignedTwipsMeasure, §17.3.2.35)
// counts twice after each full-width character, in every compatibility mode:
//
// - Han, Hiragana and Katakana, full-width Latin letters, digits and punctuation, and CJK
//   punctuation such as `、` and `。` take it twice.
// - Hangul, ASCII, half-width kana, the ellipsis, Greek and Cyrillic take it once.
// - Spaces are not in this class. `balanced-space-widths.ts` owns U+0020, and the ideographic
//   space keeps its single spacing.
//
// Unlike the balanced space width, the document defaults (`w:rPrDefault`) do not turn this off.
//
// The doubled spacing is a derived style on a piece of its own, so line fitting, alignment,
// caret placement, table AutoFit and paint read one advance. Source text, offsets and the
// authored spacing never change.
import type { CjkParagraphTypography } from './cjk-typography.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { fieldResultMayCut, followsInSource, isFieldResultText } from './field-result-text.ts';
import { fitTextGroupOf } from './fit-text-groups.ts';
import { segmentGraphemes } from './grapheme.ts';
import { withBalancedTracking } from './layout-derived-spacing.ts';
import type { ResolvedRunStyle } from './run-style.ts';

/**
 * One full-width character: CJK punctuation without the ideographic space, kana without the
 * combining sound marks, Han, and full-width forms. Half-width forms (U+FF61 on) are out.
 */
const FULL_WIDTH =
  /[\u3001-\u3003\u3005-\u3029\u3030-\u303d\u3041-\u3096\u309b-\u30ff\u31f0-\u31ff\u2e80-\u2fdf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60]/;
const STARTS_WITH_MARK = /^[\p{M}\u200d]/u;

const doubledStyles = new WeakMap<ResolvedRunStyle, ResolvedRunStyle>();

function doubledStyle(style: ResolvedRunStyle): ResolvedRunStyle {
  let doubled = doubledStyles.get(style);
  if (!doubled) doubledStyles.set(style, (doubled = withBalancedTracking(style)));
  return doubled;
}

function mayDouble(piece: FieldAwarePiece): boolean {
  return (
    piece.style.characterSpacingPt !== 0 &&
    (piece.fieldAtom ? isFieldResultText(piece) && fieldResultMayCut(piece) : !piece.projected) &&
    (piece.projected === true || piece.end - piece.start === piece.text.length) &&
    piece.measureText === undefined &&
    !piece.equation &&
    !piece.inlineDrawing &&
    !piece.positionalTab &&
    !piece.style.hidden &&
    // A fitted group computes its own spacing.
    fitTextGroupOf(piece) === undefined &&
    FULL_WIDTH.test(piece.text)
  );
}

/**
 * Ranges of equal spacing, cut only between grapheme clusters so a mark never leaves its base.
 * Measurement adds the spacing once per UTF-16 unit, so a cluster of several units (a base with
 * a combining mark, a supplementary ideograph) already counts it more than once and stays as is.
 */
function trackingRanges(
  text: string,
  markFollows: boolean
): { readonly to: number; readonly doubled: boolean }[] {
  const ranges: { to: number; doubled: boolean }[] = [];
  for (const cluster of segmentGraphemes(text)) {
    const doubled =
      cluster.text.length === 1 &&
      FULL_WIDTH.test(cluster.text) &&
      !(markFollows && cluster.utf16To === text.length);
    const last = ranges.at(-1);
    if (last && last.doubled === doubled) last.to = cluster.utf16To;
    else ranges.push({ to: cluster.utf16To, doubled });
  }
  return ranges;
}

/**
 * Give full-width characters twice their authored character spacing, on pieces of their own.
 * Pieces are returned as they are when the document does not balance widths or no full-width
 * character has character spacing.
 */
export function doubleBalancedTracking(
  pieces: FieldAwarePiece[],
  typography: CjkParagraphTypography
): FieldAwarePiece[] {
  if (typography.settings?.balancedWidths !== true) return pieces;
  let out: FieldAwarePiece[] | null = null;
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (!mayDouble(piece)) {
      out?.push(piece);
      continue;
    }
    out ??= pieces.slice(0, index);
    const next = pieces[index + 1];
    const markFollows =
      next !== undefined && STARTS_WITH_MARK.test(next.text) && followsInSource(piece, next);
    let from = 0;
    for (const { to, doubled } of trackingRanges(piece.text, markFollows)) {
      out.push({
        ...piece,
        style: doubled ? doubledStyle(piece.style) : piece.style,
        text: piece.text.slice(from, to),
        // A slice of an atomic field result keeps the whole atom range.
        start: piece.projected ? piece.start : piece.start + from,
        end: piece.projected ? piece.end : piece.start + to,
      });
      from = to;
    }
  }
  return out ?? pieces;
}
