// The complex-script face of a numbered list marker in a right-to-left paragraph.
//
// In a right-to-left paragraph (`w:bidi`, CT_OnOff, ECMA-376 Part 1 17.3.1.6), the marker
// text (`w:lvlText`, 17.9.11) resolves at the right-to-left base level. Its characters that
// resolve right to left, such as the period of `1.` or the parentheses of `(1)`, and its
// right-to-left letters, draw in the complex-script face of the marker's run properties
// (`w:rFonts/@w:cs`, 17.3.2.26). Its digits and Latin letters keep the Latin face. A bullet
// keeps its own face, so a symbol bullet still draws in its symbol font.

import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import { bidiAlgorithm } from './bidi.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import { withFontFamily, type ResolvedRunStyle } from './run-style.ts';
import { itemizeScriptFontSlots, type ScriptItem } from './script-itemization.ts';

const complexStyles = new WeakMap<ResolvedListItem, ResolvedRunStyle>();

/**
 * The style that a numbered marker's right-to-left characters draw in, or undefined when the
 * whole marker draws in `markerStyle`: a left-to-right paragraph, a bullet, a marker that
 * `w:cs` (17.3.2.7) already moved to the complex-script lane, or a lane with no face of its
 * own.
 */
export function markerComplexStyleFor(
  numFmt: string,
  markerStyle: ResolvedRunStyle,
  paragraphProperties: readonly OoxmlProperty[]
): ResolvedRunStyle | undefined {
  if (numFmt === 'bullet' || markerStyle.latinLane) return undefined;
  if (!paragraphIsRtl(paragraphProperties)) return undefined;
  const family = markerStyle.complexLane?.fontFamily;
  if (!family || family === markerStyle.fontFamily) return undefined;
  return withFontFamily(markerStyle, family);
}

/** Record the complex-script marker style of `item`; `undefined` records none. */
export function rememberMarkerComplexStyle(
  item: ResolvedListItem,
  style: ResolvedRunStyle | undefined
): void {
  if (style) complexStyles.set(item, style);
}

/** The style that the right-to-left characters of `item`'s marker draw in, if any. */
export function markerComplexStyle(item: ResolvedListItem): ResolvedRunStyle | undefined {
  return complexStyles.get(item);
}

/** One direction run of a right-to-left marker, in logical order, with its face. */
export interface RtlMarkerRun extends ScriptItem {
  readonly text: string;
  readonly style: ResolvedRunStyle;
}

/**
 * The marker text split into its direction runs at the right-to-left base level, in logical
 * order. A run at an odd level takes `complex` when it is given. Undefined when the bidi
 * algorithm fails on the text.
 */
export function rtlMarkerRuns(
  text: string,
  style: ResolvedRunStyle,
  complex?: ResolvedRunStyle
): readonly RtlMarkerRun[] | undefined {
  let items;
  try {
    items = itemizeScriptFontSlots(text, 0, bidiAlgorithm.getEmbeddingLevels(text, 'rtl'));
  } catch {
    return undefined;
  }
  return items.map((item) => ({
    ...item,
    text: text.slice(item.from, item.to),
    style: complex && item.bidiLevel % 2 === 1 ? complex : style,
  }));
}
