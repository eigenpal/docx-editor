// Whether an admitted face must be measured by the browser that paints it.

import {
  trustedFontTableTags,
  trustedFontVariationAxes,
  type ResolvedFont,
} from './font-resource.ts';
import {
  browserMeasuredFaceReason,
  type BrowserMeasuredFaceReason,
} from './font-variation-axes.ts';

const reasons = new WeakMap<ResolvedFont, BrowserMeasuredFaceReason | null>();

/**
 * Why the browser, and not the shaper, must measure `font`, or null when shaping measures it as
 * the browser paints it. Read from admission metadata once per face, with no table rescan.
 */
export function browserMeasuredFaceOf(font: ResolvedFont): BrowserMeasuredFaceReason | null {
  let reason = reasons.get(font);
  if (reason === undefined) {
    reason = browserMeasuredFaceReason(
      trustedFontTableTags(font),
      trustedFontVariationAxes(font),
      font.request
    );
    reasons.set(font, reason);
  }
  return reason;
}
