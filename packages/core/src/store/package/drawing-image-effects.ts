import { schemaAttributeValue } from './ooxml-drawing-rules.ts';
import { parseDrawingPercentage } from './drawing-shape-readers.ts';
import { DRAWINGML_MAIN_NAMESPACE_URI, type OoxmlElement } from './ooxml-tree.ts';

/** Picture color adjustments shared by projection, layout, and paint.
 * @public
 */
export interface DrawingImageEffects {
  /** Fixed alpha multiplier for raster painting; omitted means opaque. */
  readonly opacity?: number;
  readonly grayscale: boolean;
  readonly brightness: number;
  readonly contrast: number;
  readonly bilevel?: number;
}

/**
 * ST_FixedPercentage in 1/1000 %: `70001` and `70.001%` read as `70.001`, clamped to
 * [-100, 100]. Strict documents use the percentage literal (ECMA-376 Part 1, 22.9.2.3).
 */
function parseLumPercent(value: string | undefined): number | null {
  const parsed = parseDrawingPercentage(value);
  return parsed === null ? null : Math.max(-100, Math.min(100, parsed / 1000));
}

/**
 * A canvas must preserve the whole image. a:blip (CT_Blip, ECMA-376 Part 1
 * §20.1.8.13) can repeat effects in order. The renderer has one opacity
 * and one color operation. For example, it cannot apply a:alphaRepl
 * (CT_AlphaReplaceEffect, §20.1.8.8) by multiplying the existing alpha.
 */
export function supportedCanvasEffects(blip: OoxmlElement): boolean {
  let opacity = false;
  let color = false;
  for (const effect of blip.children) {
    if (effect.kind === 'textValue') continue;
    if (effect.namespaceUri !== DRAWINGML_MAIN_NAMESPACE_URI) return false;
    if (effect.localName === 'extLst') {
      // a:extLst (CT_OfficeArtExtensionList, §20.1.2.2.15) can add image layers.
      for (const extension of effect.children) {
        if (extension.kind === 'textValue') continue;
        if (
          extension.children.some(
            (part) => part.kind !== 'textValue' && part.localName !== 'useLocalDpi'
          )
        )
          return false;
      }
      continue;
    }
    const percent = (name: string, minimum: number, optional = false) => {
      const raw = schemaAttributeValue(effect.attributes, name);
      if (raw === undefined) return optional;
      const value = parseDrawingPercentage(raw);
      return value !== null && value >= minimum && value <= 100_000;
    };
    // a:alphaModFix (CT_AlphaModulateFixedEffect, §20.1.8.6) accepts more than
    // 100% (ST_PositivePercentage, §22.9.2.11). A layer opacity cannot.
    if (effect.localName === 'alphaModFix') {
      if (opacity || !percent('amt', 0, true)) return false;
      opacity = true;
      continue;
    }
    if (color) return false;
    color = true;
    // a:grayscl (CT_GrayscaleEffect, §20.1.8.34), a:biLevel (CT_BiLevelEffect,
    // §20.1.8.11), and a:lum (CT_LuminanceEffect, §20.1.8.42).
    if (effect.localName === 'grayscl') continue;
    if (effect.localName === 'biLevel' && percent('thresh', 0)) continue;
    if (
      effect.localName === 'lum' &&
      percent('bright', -100_000, true) &&
      percent('contrast', -100_000, true)
    )
      continue;
    return false;
  }
  return true;
}

/** Bounded picture colour modes; projection never rewrites source media. */
export function readBlipEffects(blip: OoxmlElement): DrawingImageEffects {
  let opacity: number | undefined;
  let grayscale = false;
  let brightness = 0;
  let contrast = 0;
  let bilevel: number | undefined;
  for (const child of blip.children) {
    if (child.kind !== 'generic' || child.namespaceUri !== DRAWINGML_MAIN_NAMESPACE_URI) continue;
    if (child.localName === 'alphaModFix') {
      // `ST_PositivePercentage`: an integer, or a percentage literal in Strict documents.
      const value = parseDrawingPercentage(schemaAttributeValue(child.attributes, 'amt')) ?? NaN;
      if (Number.isInteger(value) && value >= 0 && value <= 100_000) opacity = value / 100_000;
    } else if (child.localName === 'biLevel') {
      // `ST_PositiveFixedPercentage`: an integer, or a percentage literal in Strict documents.
      const value = parseDrawingPercentage(schemaAttributeValue(child.attributes, 'thresh')) ?? NaN;
      if (Number.isInteger(value) && value >= 0 && value <= 100_000) bilevel = value / 100_000;
    } else if (child.localName === 'grayscl') {
      grayscale = true;
    } else if (child.localName === 'lum') {
      const bright = parseLumPercent(schemaAttributeValue(child.attributes, 'bright'));
      const contrastRaw = parseLumPercent(schemaAttributeValue(child.attributes, 'contrast'));
      if (bright !== null) brightness = bright;
      if (contrastRaw !== null) contrast = contrastRaw;
    }
  }
  return Object.freeze({
    ...(opacity === undefined ? {} : { opacity }),
    grayscale,
    brightness,
    contrast,
    ...(bilevel === undefined ? {} : { bilevel }),
  });
}
