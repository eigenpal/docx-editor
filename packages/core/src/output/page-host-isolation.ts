import { DEFAULT_CANVAS_FONT_STACK } from '../layout/canvas-measurer.ts';

/**
 * Inherited text properties that change how a glyph paints or how far it advances, each
 * set to the value layout measures with. Layout reads run formatting only from the
 * document: bold and italic apply only when the style hierarchy applies them (ECMA-376
 * Part 1, 17.3.2.1 `w:b` and Part 1, 17.3.2.16 `w:i`, both `CT_OnOff`). Caps and small caps
 * work the same way (Part 1, 17.3.2.5 `w:caps` and Part 1, 17.3.2.33 `w:smallCaps`, both
 * `CT_OnOff`), and character spacing is 0 unless the document sets it (Part 1, 17.3.2.35
 * `w:spacing`, `CT_SignedTwipsMeasure`). A host value left to inherit therefore moves paint
 * away from the geometry.
 *
 * Not reset: `font-family` and `direction` (set by {@link isolatePageFromHost}), `color`
 * (the page states its own colour token for dark mode and print), `font-size` and
 * `white-space` (lines and the chrome inside a page set their own; runs pin it, see
 * {@link MEASURED_TEXT_PROPERTIES}), and `font-kerning`
 * (each run sets it).
 *
 * @internal
 */
export const INHERITED_TEXT_RESET: readonly (readonly [property: string, value: string])[] = [
  ['font-weight', '400'],
  ['font-style', 'normal'],
  ['font-stretch', 'normal'],
  ['font-variant', 'normal'],
  ['font-feature-settings', 'normal'],
  ['font-variation-settings', 'normal'],
  ['font-size-adjust', 'none'],
  ['font-optical-sizing', 'auto'],
  ['font-synthesis', 'weight style small-caps'],
  ['letter-spacing', '0'],
  ['word-spacing', '0'],
  ['text-transform', 'none'],
  ['text-indent', '0'],
  // `start`, not `left`: a bidi run is a fixed-width box with its own `rtl` direction.
  ['text-align', 'start'],
  ['text-shadow', 'none'],
  ['text-emphasis', 'none'],
  ['text-underline-offset', 'auto'],
  ['text-underline-position', 'auto'],
  ['writing-mode', 'horizontal-tb'],
  ['text-orientation', 'mixed'],
  ['line-height', 'normal'],
  ['tab-size', '8'],
  ['text-size-adjust', '100%'],
  ['-webkit-text-size-adjust', '100%'],
  ['-webkit-text-fill-color', 'currentcolor'],
  ['-webkit-text-stroke-width', '0'],
];

/**
 * Give an element the text settings layout measures with, whatever its host page declares.
 * Values that painted content sets lower down (a bold run, a line height, character
 * spacing) still win, because they apply to descendants.
 */
export function resetInheritedText(style: CSSStyleDeclaration): void {
  for (const [property, value] of INHERITED_TEXT_RESET) style.setProperty(property, value);
}

/**
 * Text properties that change where a glyph lands, which every element that holds measured
 * text states itself. A host rule that selects such an element directly (`span { letter-spacing:
 * 1px }`, `* { word-spacing: 2px }`) beats anything the element inherits, so the page reset
 * alone cannot stop it. Left out: properties that change only the ink (`text-shadow`, the
 * `-webkit-text-*` paint properties); `line-height`, which each text element either sets
 * itself or takes from the box it sits in; `tab-size`, because a tab paints as a clipped box
 * of its measured width; and the mobile text inflation and vertical orientation settings,
 * which the page reset and the pinned `writing-mode` already cover.
 */
const NOT_PINNED = new Set([
  'line-height',
  'tab-size',
  'text-size-adjust',
  '-webkit-text-size-adjust',
  'text-orientation',
  'text-shadow',
  'text-emphasis',
  'text-underline-offset',
  'text-underline-position',
  '-webkit-text-fill-color',
  '-webkit-text-stroke-width',
]);

/** @internal */
export const MEASURED_TEXT_PROPERTIES: readonly (readonly [property: string, value: string])[] = [
  ...INHERITED_TEXT_RESET.filter(([property]) => !NOT_PINNED.has(property)),
  // The page's rendering mode (see {@link isolatePageFromHost}): another mode changes kerning
  // and ligatures, and so the advances.
  ['text-rendering', 'geometricPrecision'],
  // The line's: each run is its own box, so a collapsing host value dropped the run's trailing
  // space and moved every later run on the line back by one space advance.
  ['white-space', 'pre'],
];

/**
 * What an element inside a measured-text element takes from its parent: the measured
 * properties, and the face, size, kerning, and line height its parent sets. Not `direction`:
 * a run states its own, and an inline value would override a `dir` attribute.
 */
const INHERITED_BY_TEXT_PARTS: readonly string[] = [
  ...MEASURED_TEXT_PROPERTIES.map(([property]) => property),
  'font-family',
  'font-size',
  'font-kerning',
  'line-height',
];
const INHERITED_TEXT_CSS = INHERITED_BY_TEXT_PARTS.map((name) => `${name}: inherit; `).join('');

// A run writes its weight, style, case, and small caps itself: Part 1, 17.3.2.1 `w:b`,
// 17.3.2.16 `w:i`, 17.3.2.5 `w:caps`, and 17.3.2.33 `w:smallCaps`.
const WRITTEN_BY_RUN = new Set(['font-weight', 'font-style', 'font-variant', 'text-transform']);
const PINNED_TEXT_CSS = MEASURED_TEXT_PROPERTIES.filter(([name]) => !WRITTEN_BY_RUN.has(name))
  .map(([name, value]) => `${name}: ${value}; `)
  .join('');

/**
 * Give a painted run the value layout measured with for each other
 * {@link MEASURED_TEXT_PROPERTIES} entry it does not set itself. Inline, so a host rule that
 * selects the run cannot change its advance: a run without `w:spacing` advances with no
 * extra character spacing (ECMA-376 Part 1, 17.3.2.35, `CT_SignedTwipsMeasure`), whatever
 * `span { letter-spacing: 1px }` declares. One `cssText` write ahead of the run's own
 * declarations, which therefore win: a write per property made paint measurably slower.
 */
export function pinMeasuredText(style: CSSStyleDeclaration): void {
  style.cssText = PINNED_TEXT_CSS + style.cssText;
}

/**
 * Give a box that lays out measured runs (a line, a list marker, a tab leader) the block
 * settings that move its inline content. A host `div` rule reaches the box itself: its
 * `text-indent` or `text-align` moved every run on a line. The runs pin the rest.
 */
export function pinTextBox(style: CSSStyleDeclaration): void {
  style.textIndent = '0';
  style.textAlign = 'start';
  style.writingMode = 'horizontal-tb';
}

/**
 * Make an element inside a measured-text element take each text property it does not set
 * itself from its parent, not from a host rule that selects it. Decoration layers, letter-gap
 * and line-end glyphs, and equation parts carry text the outer element measured.
 */
export function inheritMeasuredText(style: CSSStyleDeclaration): void {
  style.cssText = INHERITED_TEXT_CSS + style.cssText;
}

/**
 * Keep the host page's inherited text settings out of a painted page. Layout measured and
 * placed everything already, so anything the page inherits can only move paint away from
 * the geometry every overlay (caret, selection, revision bands, strikes) is drawn from.
 */
export function isolatePageFromHost(element: HTMLElement): void {
  // Inline, not in the stylesheet: the engine paints pages for hosts that never add the
  // adapters' surface class, and an inline value also beats host rules on the page itself.
  // An inherited host weight painted every normal run bold, and highlights and the caret
  // landed up to tens of pixels left of their words.
  resetInheritedText(element.style);
  // The measurer's own fallback stack, so an unstyled run — or one whose declared family
  // the platform cannot resolve — RENDERS in the same face it was MEASURED in. Left to
  // inherit, the page picked up the host UI font, and every measured overlay drifted along
  // the line against the painted glyphs.
  element.style.fontFamily = DEFAULT_CANVAS_FONT_STACK;
  // Layout places each glyph at its unhinted advance. Chromium on Linux rounds a web font's
  // hinted advances to whole pixels, so painted text drifted along the line, up to several
  // pixels past the caret, selection and highlights. Geometric precision paints the advances
  // layout measured.
  element.style.textRendering = 'geometricPrecision';
  // Layout resolves bidi itself and paints each line as runs in visual order from its left
  // edge, so the page needs a left-to-right inline base whatever the host page declares.
  // An inherited `rtl` reversed every line's runs and shifted every mixed-direction offset.
  element.style.direction = 'ltr';
}
