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
export function createGlyphBatch(out: string[], horizontal: number) {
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
  const flush = (): void => {
    if (parts.length === 0) return;
    const show =
      parts.length === 1 && parts[0]!.startsWith('<') ? `${parts[0]} Tj` : `[${parts.join('')}] TJ`;
    out.push(
      `${n(horizontal)} 0 ${n(skew * vertical)} ${n(vertical)} ${n(startX)} ${n(baselineY + rise)} Tm ${show}`
    );
    parts = [];
    face = null;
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
      const adjustment = continues ? (1000 * (penX - gx)) / unit : Number.NaN;
      if (!Number.isFinite(adjustment) || Math.abs(adjustment) > MAX_TJ_ADJUSTMENT) {
        flush();
        face = nextFace;
        size = nextSize;
        baselineY = gy;
        startX = gx;
        penX = gx;
      } else if (gx !== penX) {
        // Positive moves the pen LEFT, so a glyph that must start further right than the
        // previous advance left it takes a negative number.
        const written = roundedCoordinate(adjustment);
        parts.push(String(written));
        // Follow the pen the VIEWER will have, which is the one the WRITTEN number produces.
        // Tracking the intended position instead lets the rounding in each number accumulate
        // along the line rather than being absorbed by the next one.
        penX -= (written / 1000) * unit;
      }
      parts.push(`<${code}>`);
      penX += (nextFace.declaredWidth(code) / 1000) * unit;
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

/**
 * A cluster can draw one w:t character with several glyphs (CT_Text,
 * ECMA-376 Part 1 §17.3.3.31). Omit an incomplete cluster as a unit.
 * Keep its advances so the next cluster stays at its layout position.
 */
export function missingClusters(run: ShapedRun) {
  if (!run.glyphs.some((glyph) => glyph.id === 0)) return undefined;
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
