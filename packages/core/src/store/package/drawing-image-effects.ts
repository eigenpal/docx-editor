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
 * [-100, 100]. Strict documents use the percentage literal (ECMA-376 Part 1, 22.9.2.9).
 */
function parseLumPercent(value: string | undefined): number | null {
  const parsed = parseDrawingPercentage(value);
  return parsed === null ? null : Math.max(-100, Math.min(100, parsed / 1000));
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
