import { sameFontFamily } from '../store/package/default-font-faces.ts';
import type { FontSubstitution } from './font-resource.ts';
import { layoutRunHalfPointsOf } from './layout-run-shape.ts';
import { glyphSizeFactorOf, type ResolvedRunStyle } from './run-style.ts';

// The single-spaced line box of an authored family that hosts rarely have.
//
// With no face of its own, a run measures its line on whatever face the fallback picks, and
// that face's ascent and descent move every line and every page break. The authored face's
// box is a property of the family, so it is recorded here and kept whatever face draws the
// glyphs, the way a packaged plan's `lineMetrics` keeps it for its substitute. Widths are not
// recorded: they need the face, and a face that is not metric-compatible would trade one
// error for another. Values are ascent, descent and leading in 2048ths of an em.
// The same box applies to all four faces of each family.
const LINE_BOXES = new Map(
  [
    recordedFamily('Garamond', 1765, 539),
    // ECMA-376 Part 1 §17.8.2 permits preserving the physical metrics of w:rFonts
    // (CT_Fonts, §17.3.2.26). For automatic w:spacing (CT_Spacing, §17.3.1.33),
    // this face has a one-em glyph band plus one fifth of an em above it.
    recordedFamily('Helvetica', 1577, 471, 2048 / 5),
    recordedFamily('Segoe UI', 2210, 514),
  ].map((record) => [record.family.toLowerCase(), record] as const)
);

/** A line box as em ratios, the shape of a font substitution's `lineMetrics`. */
export interface LineBoxEm {
  readonly heightEm: number;
  readonly baselineEm: number;
}

function lineBoxEm(ascent: number, descent: number, gap: number): LineBoxEm {
  return Object.freeze({
    heightEm: (ascent + descent + gap) / 2048,
    baselineEm: (ascent + gap) / 2048,
  });
}

function recordedFamily(family: string, ascent: number, descent: number, gap = 0) {
  const glyphs = lineBoxEm(ascent, descent, 0);
  return Object.freeze({ family, glyphs, em: gap ? lineBoxEm(ascent, descent, gap) : glyphs });
}

/** The authored metrics for a recorded family name. */
export function recordedLineBoxFamily(family: string | null | undefined) {
  return family ? LINE_BOXES.get(family.trim().toLowerCase()) : undefined;
}

/** A synthesized weight or style still uses the supplied family's own metrics. */
function recordedSubstitute(requested: string, resolved: string) {
  const recorded = recordedLineBoxFamily(requested);
  return recorded && !sameFontFamily(requested, resolved) ? recorded : undefined;
}

export function substituteLineBox(requested: string, resolved: string): LineBoxEm | undefined {
  return recordedSubstitute(requested, resolved)?.em;
}

/**
 * `box` without the external leading, when it is the recorded box of `requested`
 * (`w:noLeading`, CT_OnOff, ECMA-376 Part 4 §14.8.3.29). Another box does not state its
 * leading, so it stays whole.
 */
export function withoutRecordedGap(requested: string, box: LineBoxEm): LineBoxEm {
  const recorded = recordedLineBoxFamily(requested);
  return recorded &&
    box.heightEm === recorded.em.heightEm &&
    box.baselineEm === recorded.em.baselineEm
    ? recorded.glyphs
    : box;
}

/**
 * ECMA-376 Part 1 §17.8.2 permits matching the physical characteristics of w:rFonts
 * (CT_Fonts, §17.3.2.26). Select w:t (CT_Text, §17.3.3.31) from ascent to descent.
 * Extra leading affects paragraph layout only. Explicit metrics take precedence.
 * @internal
 */
export function substituteGlyphBox(
  substitution: FontSubstitution | null
): FontSubstitution['lineMetrics'] {
  if (!substitution) return undefined;
  return (
    substitution.lineMetrics ??
    recordedSubstitute(substitution.requested.family, substitution.resolved.family)?.glyphs
  );
}

/**
 * The authored family's line box at the run's size, or undefined when the family is not
 * recorded. Only for a run whose family resolved to no face: a face the host supplied for
 * the family carries its own box.
 */
export function authoredLineBox(
  style: ResolvedRunStyle
): { readonly height: number; readonly baseline: number } | undefined {
  const recorded = recordedLineBoxFamily(style.fontFamily);
  if (!recorded) return undefined;
  const sizePt = (layoutRunHalfPointsOf(style) / 2) * glyphSizeFactorOf(style);
  const box = style.noLeading ? recorded.glyphs : recorded.em;
  return { height: box.heightEm * sizePt, baseline: box.baselineEm * sizePt };
}
