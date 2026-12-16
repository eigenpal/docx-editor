/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { ShapedRun } from '@docx-editor.dev/core/layout';
import { number as n, roundedCoordinate } from './context.ts';
import { PDF_PAINT_GRID_PT } from './baseline-grid.ts';
import type { EmbeddedFace } from './fonts.ts';

/**
 * Drawn size of a run in half points, after any superscript or subscript reduction.
 *
 * A resolved w:vertAlign (CT_VerticalAlignRun, ECMA-376 Part 1 §17.3.2.42)
 * carries the same reduction as layout. Round in w:sz units (CT_HpsMeasure,
 * §17.3.2.38) before snapping to the output grid, also for fallback faces.
 */
export function reducedHalfPoints(fontSizePt: number, factor: number): number {
  const authored = Math.max(1, Math.round(fontSizePt * 2));
  return factor === 1 ? authored : Math.max(1, Math.round(authored * factor));
}

export function paintedSize(points: number): number {
  return roundedCoordinate(Math.max(1, Math.round(points / PDF_PAINT_GRID_PT)) * PDF_PAINT_GRID_PT);
}

/**
 * ECMA-376 Part 1 §17.3.2.43 w:w (CT_TextScale, ST_TextScale §17.18.95)
 * scales glyphs. It does not scale w:spacing (§17.3.2.35, CT_SignedTwipsMeasure).
 * For the text matrix, round the face's average width to device units, then
 * truncate its scaled width. Keep the shaped pen advances at full precision.
 * A missing metric or a width below one unit keeps the authored ratio.
 */
export function paintedGlyphScale(
  font: Pick<EmbeddedFace['font'], 'OS/2' | 'unitsPerEm'>,
  sizePt: number,
  percent: number
): number {
  if (percent === 100) return 1;
  const average = font['OS/2']?.xAvgCharWidth;
  if (!average || average <= 0 || !(font.unitsPerEm > 0)) return percent / 100;
  const em = Math.round(sizePt / PDF_PAINT_GRID_PT);
  const width = Math.round((em * average) / font.unitsPerEm);
  const scaled = Math.floor((width * percent) / 100);
  return Number.isSafeInteger(scaled) && scaled > 0 ? scaled / width : percent / 100;
}

/** Largest `TJ` adjustment the writer's number formatter accepts. */
const MAX_TJ_ADJUSTMENT = 1_000_000;

// null starts a new matrix. undefined omits the adjustment. An explicit
// zero still writes a number when two different positions round together.
function adjustmentAt(pen: number, x: number, unit: number): number | undefined | null {
  const adjustment = (1000 * (pen - x)) / unit;
  if (!Number.isFinite(adjustment) || Math.abs(adjustment) > MAX_TJ_ADJUSTMENT) return null;
  return x === pen ? undefined : roundedCoordinate(adjustment);
}

export interface GlyphSteps {
  advances: number[];
  adjustments: (number | null | undefined)[];
}

/**
 * Replay the viewer's pen at a different origin. Even a translation can change
 * the last digit of a TJ adjustment. Reuse the text only if every number,
 * including the distinction between an omitted adjustment and zero, is identical.
 */
export function sameGlyphSteps(
  steps: GlyphSteps,
  offsets: readonly number[],
  x: number,
  unit: number
): boolean {
  let pen = x + offsets[0]!;
  for (let i = 1; i < offsets.length; i++) {
    pen += steps.advances[i - 1]!;
    const written = adjustmentAt(pen, x + offsets[i]!, unit);
    if (written === null || written !== steps.adjustments[i]) return false;
    if (written !== undefined) pen -= (written / 1000) * unit;
  }
  return true;
}

/**
 * Collects consecutive glyphs on one baseline into a single `Tm` and one `TJ` array.
 *
 * A glyph per `Tm` writes an absolute text matrix — about 40 bytes — for every character on
 * the page. `TJ` carries the same positions in about 10: the viewer advances the pen by the
 * width this PDF declares for the code, and each number in the array nudges it by the
 * remainder. On a 521-page document that is the difference between 9.6 kB and 2.6 kB of
 * content stream per page.
 *
 * The positions are identical, not approximated. An adjustment moves the pen by
 * `-value / 1000 * size * horizontal`, so for a glyph that must land at `next` after one
 * declared at `x` with width `w` (1/1000 em), the value is
 * `1000 * (x - next) / (size * horizontal) + w`. Anything that changes how the pen advances
 * — a new face, a new size, a different baseline — ends the batch.
 */
export function createGlyphBatch(out: string[], horizontal: number, record?: GlyphSteps) {
  let face: EmbeddedFace | null = null;
  let size = 0;
  let baselineY = 0;
  let startX = 0;
  let penX = 0;
  let parts: string[] = [];
  // Synthetic style: skew (c), vertical scale (d) and a baseline rise, all paint only.
  let skew = 0;
  let vertical = 1;
  let rise = 0;
  const flush = (): string | undefined => {
    if (parts.length === 0) return;
    const show =
      parts.length === 1 && parts[0]!.startsWith('<') ? `${parts[0]} Tj` : `[${parts.join('')}] TJ`;
    out.push(
      `${n(horizontal)} 0 ${n(skew * vertical)} ${n(vertical)} ${n(startX)} ${n(baselineY + rise)} Tm ${show}`
    );
    parts = [];
    face = null;
    return show;
  };
  return {
    flush,
    /** Change the synthetic matrix; the next glyph starts a new batch when it changes. */
    matrix(nextSkew: number, nextVertical: number, nextRise: number): void {
      if (nextSkew === skew && nextVertical === vertical && nextRise === rise) return;
      flush();
      skew = nextSkew;
      vertical = nextVertical;
      rise = nextRise;
    },
    add(nextFace: EmbeddedFace, nextSize: number, gx: number, gy: number, code: string): void {
      const unit = nextSize * horizontal;
      const continues = face === nextFace && size === nextSize && baselineY === gy && unit !== 0;
      // An adjustment is a multiple of the em, so a tiny size turns an ordinary gap into a
      // number the writer refuses. Start a new batch instead: the absolute matrix says the
      // same thing, whatever the size.
      const written = continues ? adjustmentAt(penX, gx, unit) : null;
      if (written === null) {
        flush();
        face = nextFace;
        size = nextSize;
        baselineY = gy;
        startX = gx;
        penX = gx;
      } else if (written !== undefined) {
        // Positive moves the pen LEFT, so a glyph that must start further right than the
        // previous advance left it takes a negative number.
        parts.push(String(written));
        // Follow the pen the VIEWER will have, which is the one the WRITTEN number produces.
        // Tracking the intended position instead lets the rounding in each number accumulate
        // along the line rather than being absorbed by the next one.
        penX -= (written / 1000) * unit;
      }
      parts.push(`<${code}>`);
      const advance = (nextFace.declaredWidth(code) / 1000) * unit;
      if (record) {
        record.advances.push(advance);
        record.adjustments.push(written);
      }
      penX += advance;
    },
  };
}

/**
 * Sum unrounded advances in glyph order. Rounding each advance before summing
 * would accumulate errors across the line. Index the result for clusters that
 * paint out of order or skip glyphs.
 */
export function penOrigins(run: ShapedRun): readonly number[] | undefined {
  const advances = run.exactAdvancesX;
  if (!advances || advances.length !== run.glyphs.length) return undefined;
  const origins: number[] = [];
  let pen = 0;
  for (const advance of advances) {
    origins.push(pen);
    pen += advance;
  }
  return origins;
}

const completeRuns = new WeakSet<ShapedRun>();

/**
 * A cluster can draw one w:t character with several glyphs (CT_Text,
 * ECMA-376 Part 1 §17.3.3.31). Omit an incomplete cluster as a unit.
 * Keep its advances so the next cluster stays at its layout position.
 */
export function missingClusters(run: ShapedRun) {
  if (completeRuns.has(run)) return undefined;
  if (!run.glyphs.some((glyph) => glyph.id === 0)) {
    if (Object.isFrozen(run) && Object.isFrozen(run.glyphs) && run.glyphs.every(Object.isFrozen))
      completeRuns.add(run);
    return undefined;
  }
  const missing = new Set<ShapedRun['clusters'][number]>();
  for (const cluster of run.clusters) {
    for (let i = cluster.glyphStart; i < cluster.glyphEnd; i++) {
      if (run.glyphs[i]!.id === 0) {
        missing.add(cluster);
        break;
      }
    }
  }
  return missing;
}
