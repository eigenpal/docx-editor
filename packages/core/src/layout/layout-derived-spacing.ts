import type { ResolvedRunStyle } from './run-style.ts';

// Enumerable symbols survive shaping copies without adding public style fields.
const authoredSpacing = Symbol('authored-layout-character-spacing');
const balancedTracking = Symbol('balanced-layout-character-tracking');
const characterGrid = Symbol('document-grid-character-pitch');
interface CharacterGridPitch {
  /** The spacing each UTF-16 unit adds. */
  readonly perUnitPt: number;
  /** The units that share the pitch of one character. */
  readonly units: number;
}
type DerivedStyle = ResolvedRunStyle & {
  readonly [authoredSpacing]?: number;
  readonly [balancedTracking]?: true;
  readonly [characterGrid]?: CharacterGridPitch;
};
/** Each pitched style to the style it came from, for reads that compare unpitched widths. */
const unpitchedStyles = new WeakMap<ResolvedRunStyle, ResolvedRunStyle>();

/** Keep the first authored spacing when layout adjusts measured glyph advances. */
export function withLayoutDerivedSpacing(
  style: ResolvedRunStyle,
  spacingPt: number
): ResolvedRunStyle {
  if (!Number.isFinite(spacingPt)) throw new RangeError('Layout spacing must be finite');
  const source = (style as DerivedStyle)[authoredSpacing] ?? style.characterSpacingPt;
  return { ...style, characterSpacingPt: spacingPt, [authoredSpacing]: source } as DerivedStyle;
}

/**
 * Count the authored spacing twice, for a full-width character under
 * `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3).
 */
export function withBalancedTracking(style: ResolvedRunStyle): ResolvedRunStyle {
  return {
    ...withLayoutDerivedSpacing(style, 2 * style.characterSpacingPt),
    [balancedTracking]: true,
  } as DerivedStyle;
}

/**
 * Add the character pitch of a document grid (`w:docGrid/@w:charSpace`, CT_DocGrid, ECMA-376
 * Part 1 §17.6.5) to the spacing of `style`. A character of several UTF-16 units divides it.
 */
export function withCharacterGridPitch(
  style: ResolvedRunStyle,
  pitchPt: number,
  units = 1
): ResolvedRunStyle {
  const perUnitPt = pitchPt / units;
  const pitched = {
    ...withLayoutDerivedSpacing(style, style.characterSpacingPt + perUnitPt),
    [characterGrid]: { perUnitPt, units },
  } as DerivedStyle;
  unpitchedStyles.set(pitched, style);
  return pitched;
}

/** The style before {@link withCharacterGridPitch}, or the style itself when it has no pitch. */
export function unpitchedStyle(style: ResolvedRunStyle): ResolvedRunStyle {
  return unpitchedStyles.get(style) ?? style;
}

/** Whether the text is one character of several units, which a merged span would misplace. */
export function dividesCharacterGridPitch(style: ResolvedRunStyle): boolean {
  return ((style as DerivedStyle)[characterGrid]?.units ?? 1) > 1;
}

/**
 * The spacing paint adds after each character. Layout counts spacing once per UTF-16 unit, but a
 * browser counts it once per character, so a character of several units takes its whole pitch here.
 */
export function paintedTrackingPt(style: ResolvedRunStyle): number {
  const grid = (style as DerivedStyle)[characterGrid];
  return style.characterSpacingPt + (grid ? grid.perUnitPt * (grid.units - 1) : 0);
}

/** The spacing before any line fitting: authored, plus balanced tracking and the grid pitch. */
export function trackingBaselinePt(style: ResolvedRunStyle): number {
  return (
    ((style as DerivedStyle)[authoredSpacing] ?? style.characterSpacingPt) +
    balancedTrackingExtraPt(style) +
    ((style as DerivedStyle)[characterGrid]?.perUnitPt ?? 0)
  );
}

/** The spacing {@link withBalancedTracking} added to the authored one, or 0. */
export function balancedTrackingExtraPt(style: ResolvedRunStyle): number {
  const derived = style as DerivedStyle;
  return derived[balancedTracking] ? (derived[authoredSpacing] ?? 0) : 0;
}

/**
 * The authored character spacing (`w:rPr/w:spacing`, CT_SignedTwipsMeasure, ECMA-376 Part 1
 * §17.3.2.35) behind a style's own advance, or undefined when the advance also holds spacing
 * that layout generated to fit a line. Balanced tracking reads as its single authored value, and
 * the character pitch of a document grid is left out.
 */
export function authoredTrackingPt(style: ResolvedRunStyle): number | undefined {
  const derived = style as DerivedStyle;
  const spacing = style.characterSpacingPt;
  const source = derived[authoredSpacing];
  if (source === undefined) return spacing;
  if (spacing === 0) return source;
  const settled = derived[balancedTracking] || derived[characterGrid];
  return settled && spacing === trackingBaselinePt(style) ? source : undefined;
}

/** Editing commands must not copy a line-fitting adjustment into document properties. */
export function layoutDerivedSpacingStyleForEditing(style: ResolvedRunStyle): ResolvedRunStyle {
  const source = (style as DerivedStyle)[authoredSpacing];
  if (source === undefined) return style;
  const result = { ...style, characterSpacingPt: source } as DerivedStyle;
  delete (result as { [authoredSpacing]?: number })[authoredSpacing];
  delete (result as { [balancedTracking]?: true })[balancedTracking];
  delete (result as { [characterGrid]?: CharacterGridPitch })[characterGrid];
  return result;
}

/** Equal visual spacing must not merge runs with different authored spacing. */
export function layoutDerivedSpacingSourcesEqual(
  a: ResolvedRunStyle,
  b: ResolvedRunStyle
): boolean {
  const left = (a as DerivedStyle)[authoredSpacing] ?? a.characterSpacingPt;
  const right = (b as DerivedStyle)[authoredSpacing] ?? b.characterSpacingPt;
  const grid = (a as DerivedStyle)[characterGrid];
  const other = (b as DerivedStyle)[characterGrid];
  return (
    left === right &&
    balancedTrackingExtraPt(a) === balancedTrackingExtraPt(b) &&
    grid?.perUnitPt === other?.perUnitPt &&
    grid?.units === other?.units
  );
}
