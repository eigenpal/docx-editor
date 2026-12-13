import type { FieldAwarePiece } from './field-pieces.ts';
import { layoutRunHalfPointsOf } from './layout-run-shape.ts';
import { glyphSizeFactorOf, type ResolvedRunStyle } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { TextMeasurer } from './text-measurer.ts';

// Measured automatic marks use whole units at 300 per inch. Literal
// characters keep their fractional advances.
const MARK_UNIT_PT = 72 / 300;

/**
 * w:footnoteRef and w:endnoteRef (CT_Empty, ECMA-376 Part 1 §§17.11.13,
 * 17.11.6) share the advance of w:footnoteReference and w:endnoteReference
 * (CT_FtnEdnRef, §§17.11.14, 17.11.7). Round each character at the drawn em.
 * The reserved display for per-page numbering takes precedence.
 */
function noteAdvancePt(
  text: string,
  style: ResolvedRunStyle,
  measurer: TextMeasurer
): number | undefined {
  if (
    style.characterSpacingPt !== 0 ||
    style.horizontalScalePercent !== 100 ||
    !/^[a-zA-Z0-9*†‡§]{1,32}$/.test(text)
  )
    return undefined;
  const size = (layoutRunHalfPointsOf(style) / 2) * glyphSizeFactorOf(style);
  const em = Math.round(size / MARK_UNIT_PT);
  let units = 0;
  for (const mark of text) {
    // Measured w:numFmt (CT_NumFmt, ECMA-376 Part 1 §§17.11.17, 17.11.18)
    // asterisks round a half unit down. Digits and daggers round it up.
    const advance = (measurer.measure(mark, style) * em) / size;
    units += Math.round(advance + (mark === '*' ? -1e-5 : 1e-5));
  }
  return units > 0 ? units * MARK_UNIT_PT : undefined;
}

/**
 * Select the metrics after font itemization and before any width measurement.
 * Keep the cascade style immutable. A neighboring piece can use another face.
 */
export function sizeScriptRuns(
  pieces: readonly FieldAwarePiece[],
  measurer: TextMeasurer
): readonly FieldAwarePiece[] {
  if (!measurer.scriptMetrics) return pieces;
  let result: FieldAwarePiece[] | undefined;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    const reduced = piece.style.verticalAlign !== 'baseline';
    if (!reduced && !piece.noteNav) continue;
    const face = styleForFontSlot(piece.style, piece.fontSlot);
    const scriptMetrics = reduced ? measurer.scriptMetrics(face) : undefined;
    if (reduced ? !scriptMetrics : !measurer.hasMeasurableFont?.(face)) continue;
    const style = scriptMetrics ? { ...piece.style, scriptMetrics } : piece.style;
    const advance = piece.noteNav
      ? noteAdvancePt(
          piece.measureText ?? piece.text,
          styleForFontSlot(style, piece.fontSlot),
          measurer
        )
      : undefined;
    if (!scriptMetrics && advance === undefined) continue;
    result ??= pieces.slice();
    result[i] = { ...piece, style, ...(advance !== undefined ? { noteAdvancePt: advance } : {}) };
  }
  return result ?? pieces;
}
