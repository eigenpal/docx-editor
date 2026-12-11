// How far a run's text effects reach above and below its face box, and the line box they give.
//
// `w14:shadow` and `w14:glow` are children of `w:rPr` (CT_RPr, ECMA-376 Part 1 17.3.2.28) in
// the extension namespace below. They are not part of ECMA-376: the standard has only the
// on/off `w:shadow` (CT_OnOff, 17.3.2.31), which has no size and does not change a line. A line
// that holds text with one of these effects is taller, so that the effect has room above and
// below the glyphs.

import type { OoxmlElement, OoxmlProperty } from '@docx-editor.dev/core/store';
import type { ResolvedRunStyle } from './run-style.ts';
import type { TextMeasurer } from './text-measurer.ts';

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const EMU_PER_POINT = 12700;
/** The largest effect length that is read: 1584 pt, as for a text outline width. */
const MAX_EFFECT_EMU = 20116800;
const MAX_EFFECT_PT = MAX_EFFECT_EMU / EMU_PER_POINT;
/** `w14:dir` counts 60000ths of a degree, clockwise from the reading direction. */
const ANGLE_UNITS_PER_DEGREE = 60000;
// The three constants below are empirical: no standard defines how far a text effect reaches.
/** The font size at which an effect length reaches its own length beyond the face box. */
const FULL_REACH_FONT_SIZE_PT = 72;
/** The reach grows with the font size to this power: 0.25 of the length at 10 pt, 0.62 at 36 pt. */
const FONT_SIZE_EXPONENT = 0.7;
/** A glow reaches three quarters of its radius. */
const GLOW_REACH = 0.75;

/**
 * The projected property names. A colon cannot stand in an XML local name, so no element of
 * the file, in any namespace, projects to one of these names by itself.
 */
export const TEXT_SHADOW_PROPERTY = 'w14:shadow';
export const TEXT_GLOW_PROPERTY = 'w14:glow';
const SHADOW_ATTRIBUTES: ReadonlySet<string> = new Set(['blurRad', 'dist', 'dir', 'sy', 'ky']);
const GLOW_ATTRIBUTES: ReadonlySet<string> = new Set(['rad']);

/**
 * The reach of a run's text effects beyond its face box, in points for text at
 * {@link FULL_REACH_FONT_SIZE_PT}. {@link textEffectLineBox} scales it to the run's size.
 * @internal
 */
export interface TextEffectExtent {
  /** The reach above the face box. */
  readonly abovePt: number;
  /** The reach below the face box. */
  readonly belowPt: number;
}

/** The part of a line record that text effects set. */
export interface LineEffectRoom {
  /**
   * The room that text effects take BELOW the glyph band, inside the line box. Absent when
   * there is none, and under an `exact` pitch, which gives an effect no room.
   *
   * The room above the glyphs is part of `leading`. The glyph band of a line is thus its box
   * less `leading`, `trailingSpacing` and this room: {@link depthBelowGlyphs} adds the last two.
   * Unlike `trailingSpacing`, this room is line box: it does not hang past a page's foot.
   */
  readonly effectDepth?: number;
  /**
   * The part of `leading` that is room of text effects ABOVE the glyph band. Absent when
   * there is none, and under an `exact` pitch. A device grid counts it with the ascent.
   */
  readonly effectRise?: number;
}

/**
 * The text-effect fields of a line, to copy into another line record.
 * @internal
 */
export function lineEffectRoom(line: LineEffectRoom): LineEffectRoom {
  return {
    ...(line.effectDepth ? { effectDepth: line.effectDepth } : {}),
    ...(line.effectRise ? { effectRise: line.effectRise } : {}),
  };
}

/** The part of a line's box below its glyph band: line-spacing depth plus text-effect room. */
export function depthBelowGlyphs(line: {
  readonly trailingSpacing?: number;
  readonly effectDepth?: number;
}): number {
  return Math.max(0, line.trailingSpacing ?? 0) + Math.max(0, line.effectDepth ?? 0);
}

/**
 * Fits the text-effect rooms of a line into its box after line spacing applied: the room
 * above stays within `leading`, and the room below within the box under the glyph band.
 * A multiple below single shortens the line, so the rooms shrink before the glyphs do.
 * `naturalHeight` is the line box before spacing, which holds the glyph band and both rooms.
 * @internal
 */
export function fitTextEffectRoom(
  line: {
    readonly height: number;
    readonly leading: number;
    readonly trailingSpacing: number;
    effectRise?: number;
    effectDepth?: number;
  },
  naturalHeight: number
): void {
  const rise = line.effectRise ?? 0;
  const depth = line.effectDepth ?? 0;
  if (rise === 0 && depth === 0) return;
  const band = naturalHeight - rise - depth;
  const fitRise = Math.min(rise, Math.max(0, line.leading));
  const below = line.height - line.leading - Math.max(0, line.trailingSpacing) - band;
  const fitDepth = Math.min(depth, below);
  if (fitRise > 0) line.effectRise = fitRise;
  else delete line.effectRise;
  if (fitDepth > 0) line.effectDepth = fitDepth;
  else delete line.effectDepth;
}

function projection(
  localName: string,
  node: OoxmlElement,
  names: ReadonlySet<string>
): OoxmlProperty {
  // Only allowlisted attribute names become keys, and {@link resolveTextShadowExtent} and
  // {@link resolveTextGlowExtent} bound every value.
  const attributes: Record<string, string> = {};
  for (const attribute of node.attributes) {
    if (attribute.namespaceUri === W14 && names.has(attribute.localName)) {
      attributes[attribute.localName] = attribute.value;
    }
  }
  return { localName, attributes };
}

/**
 * Read-only projection of a `w14:shadow` or `w14:glow` child of `w:rPr`: the lengths that set
 * the line box. Null for any other element, so the `w:` on/off `shadow` is not read here.
 */
export function runTextEffectProperty(node: OoxmlElement): OoxmlProperty | null {
  if (node.namespaceUri !== W14) return null;
  if (node.localName === 'shadow') return projection(TEXT_SHADOW_PROPERTY, node, SHADOW_ATTRIBUTES);
  if (node.localName === 'glow') return projection(TEXT_GLOW_PROPERTY, node, GLOW_ATTRIBUTES);
  return null;
}

/** An EMU length in points, capped; 0 when absent; null when it is not a non-negative integer. */
function effectLengthPt(value: string | undefined): number | null {
  if (value === undefined) return 0;
  if (!/^\d{1,15}$/.test(value)) return null;
  return Math.min(Number(value), MAX_EFFECT_EMU) / EMU_PER_POINT;
}

/**
 * The vertical reach of a `w14:shadow`: its blur radius on both sides, moved down by the
 * vertical part of its offset. A shadow that points down reaches further below the text and
 * less far above it; one that points sideways reaches the same on both sides.
 *
 * Undefined, which keeps the plain line box, for a shadow without blur and offset, for a value
 * that is not a non-negative integer, and for a shadow whose vertical scale (`w14:sy`) is not
 * stated as 100% or that has a vertical skew (`w14:ky`): the reach of a scaled or skewed shadow
 * is not modelled. An absent blur, offset or direction counts as 0.
 */
export function resolveTextShadowExtent(property: OoxmlProperty): TextEffectExtent | undefined {
  const attributes = property.attributes ?? {};
  const blur = effectLengthPt(attributes.blurRad);
  const distance = effectLengthPt(attributes.dist);
  if (blur === null || distance === null) return undefined;
  if (attributes.sy !== '100000') return undefined;
  if (attributes.ky !== undefined && attributes.ky !== '0') return undefined;
  const direction = attributes.dir ?? '0';
  if (!/^\d{1,8}$/.test(direction)) return undefined;
  const degrees = (Number(direction) / ANGLE_UNITS_PER_DEGREE) % 360;
  // Rounded so that a shadow that points exactly sideways has no vertical part.
  const down = Math.round(distance * Math.sin((degrees * Math.PI) / 180) * 1e6) / 1e6;
  const abovePt = Math.max(0, blur - down);
  const belowPt = Math.max(0, blur + down);
  return abovePt > 0 || belowPt > 0 ? { abovePt, belowPt } : undefined;
}

/** The vertical reach of a `w14:glow`: the same above and below. Undefined without a radius. */
export function resolveTextGlowExtent(property: OoxmlProperty): TextEffectExtent | undefined {
  const radius = effectLengthPt(property.attributes?.rad);
  if (!radius) return undefined;
  return { abovePt: radius * GLOW_REACH, belowPt: radius * GLOW_REACH };
}

/** The reach of a run with both effects: the shadow is cast by the glowing text, so they add. */
export function combinedTextEffectExtent(
  shadow: TextEffectExtent | undefined,
  glow: TextEffectExtent | undefined
): TextEffectExtent | undefined {
  if (!shadow || !glow) return shadow ?? glow;
  return Object.freeze({
    abovePt: shadow.abovePt + glow.abovePt,
    belowPt: shadow.belowPt + glow.belowPt,
  });
}

/** The room a style's text effects take above and below its text, in points at its size. */
function textEffectReach(
  style: Pick<ResolvedRunStyle, 'textEffectExtent' | 'fontSizePt'> | undefined
): { readonly above: number; readonly below: number } | undefined {
  const extent = style?.textEffectExtent;
  if (!extent || !(style.fontSizePt > 0)) return undefined;
  const reach = Math.pow(style.fontSizePt / FULL_REACH_FONT_SIZE_PT, FONT_SIZE_EXPONENT);
  const above = Math.min(extent.abovePt * reach, MAX_EFFECT_PT);
  const below = Math.min(extent.belowPt * reach, MAX_EFFECT_PT);
  return above > 0 || below > 0 ? { above, below } : undefined;
}

/**
 * The line box of text in `style`: its face box `metrics`, plus the room its text effects take
 * above and below. Returns `metrics` itself for a style without an effect.
 *
 * The reach depends on the run's own font size (`w:sz`, 17.3.2.38), also for superscript and
 * subscript, which keep the line box of the full size (17.3.2.42).
 *
 * This is a line box only. The caret and the glyphs keep the face box; callers that place
 * something at the glyphs must not use it. A line publishes the room above its glyphs in
 * `leading` and {@link LineEffectRoom.effectRise}, and the room below them in
 * {@link LineEffectRoom.effectDepth}.
 * @internal
 */
export function textEffectLineBox(
  metrics: { readonly height: number; readonly baseline: number },
  style: Pick<ResolvedRunStyle, 'textEffectExtent' | 'fontSizePt'> | undefined
): { readonly height: number; readonly baseline: number } {
  const reach = textEffectReach(style);
  if (!reach) return metrics;
  return {
    height: metrics.height + reach.above + reach.below,
    baseline: metrics.baseline + reach.above,
  };
}

/** {@link textEffectLineBox} of the face box the measurer answers for `style` and `text`. */
export function lineBoxMetrics(
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  style: ResolvedRunStyle,
  text?: string
): { readonly height: number; readonly baseline: number } {
  return textEffectLineBox(measurer.lineMetrics(style, text), style);
}
