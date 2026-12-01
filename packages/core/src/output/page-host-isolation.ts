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
 * `white-space` (lines and the chrome inside a page set their own), and `font-kerning`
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
