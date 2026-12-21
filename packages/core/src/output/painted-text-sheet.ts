// One engine stylesheet that keeps host rules which select painted elements directly
// (`span { letter-spacing: 1px }`, `a { padding: 0 4px }`, `div { text-indent: 2em }`) off
// the text layout measured. Inherited host styles are reset on each page
// (`isolatePageFromHost`); a rule that selects the element itself beats anything inherited,
// so the elements on a line's inline path state their own values here.
//
// A stylesheet, not inline style: a few dozen inline declarations on every run doubled the
// cost of building a page and stop the browser from sharing computed styles between runs.
// Values a run sets inline (its character spacing, a justify gap, its band height) still win,
// because inline style beats any stylesheet rule that is not `!important`.
//
// Each selector starts with `:is(#docx-host-guard#docx-host-guard, .docx-page)`. No element
// has that id, so the `.docx-page` branch matches, and the selector takes the two-id
// specificity of the other branch: a host rule needs two ids, or `!important`, to win.
//
// Run formatting comes from the document only: no extra character spacing without `w:spacing`
// (ECMA-376 Part 1, 17.3.2.35, `CT_SignedTwipsMeasure`).

import { DEFAULT_CANVAS_FONT_STACK } from '../layout/canvas-measurer.ts';

const PAGE = ':is(#docx-host-guard#docx-host-guard, .docx-page)';

/** Each selector under a painted page, as a list: no complex selectors inside `:is()`. */
const under = (selectors: readonly string[]): string =>
  selectors.map((selector) => `${PAGE} ${selector}`).join(', ');

/**
 * Elements that hold text layout measured, by position rather than by editing identity, so
 * zero-width spans and the text of group text boxes (painted without model offsets) match:
 * each span on a line or in a link on it, and the list marker and tab leader glyphs. Engine
 * furniture (`data-docx-marker`: break marks, spacers, run borders, content-control chrome)
 * keeps its own rules; the list marker box carries the attribute, but its glyph is text.
 * Every selector ends in a type, so the browser tests only spans against these rules.
 */
const HOLDERS = [
  '.docx-line > span:not([data-docx-marker])',
  '.docx-line > .docx-hyperlink > span:not([data-docx-marker])',
  '.docx-list-marker > span',
  '.docx-tab-leader > span',
];
const MEASURED = under(HOLDERS);

// Inline drawings (w:drawing, CT_Drawing, ECMA-376 Part 1 §17.3.3.9,
// wp:inline, CT_Inline, §20.4.2.8) keep their document bounds. Inside them,
// the label and host controls use screen pixels, including the browser minimum.
// Restore the whole placeholder card once, or just the slot on other hosts.
const SCALED_CONTROLS = under([
  '[data-docx-scaled] .docx-drawing-placeholder-card',
  '[data-docx-scaled] [data-docx-customized]:not(.docx-drawing-placeholder-card) > .docx-unsupported-slot',
]);

/**
 * Spans inside a measured element: decoration layers, letter-gap and line-end glyphs, and
 * equation parts. Furniture and the slots a host fills for an unsupported element keep their
 * own rules.
 */
const NOT_FURNITURE =
  ':where(:not([data-docx-marker], [data-docx-marker]:not(.docx-list-marker) *,' +
  ' .docx-unsupported-slot, .docx-unsupported-slot *))';
const PARTS = under(HOLDERS.map((selector) => `${selector} span${NOT_FURNITURE}`));

/** Boxes that lay out runs, and inline elements between runs that hold no measured text. */
const BOXES = under(['.docx-line', '.docx-list-marker', '.docx-tab-leader']);
const INLINE = under([
  '.docx-line > .docx-hyperlink',
  '.docx-line > .docx-inline-drawing-advance',
  '.docx-line > .docx-wrap-advance',
]);

/** Text properties that move a glyph, at the values layout measured with. */
const TEXT =
  'letter-spacing: 0; word-spacing: 0; font-stretch: normal; font-feature-settings: normal;' +
  ' font-variation-settings: normal; font-size-adjust: none; font-optical-sizing: auto;' +
  ' font-synthesis: weight style small-caps; text-indent: 0; text-align: start;' +
  ' writing-mode: horizontal-tb; text-rendering: geometricPrecision; white-space: pre;' +
  // The measurer's fallback face, for a run with no resolved family. A run with one sets it
  // inline, which wins. An engine constant: no document data reaches this sheet.
  ` font-family: ${DEFAULT_CANVAS_FONT_STACK};`;

/** Box properties at their initial values: they do not inherit, so a host rule sets them directly. */
const BOX =
  'margin: 0; padding: 0; border-style: none; float: none; min-width: auto; max-width: none;' +
  ' min-height: auto; max-height: none;';

const INHERIT =
  'letter-spacing: inherit; word-spacing: inherit; font-stretch: inherit;' +
  ' font-feature-settings: inherit; font-variation-settings: inherit; font-size-adjust: inherit;' +
  ' font-optical-sizing: inherit; font-synthesis: inherit; text-indent: inherit;' +
  ' text-align: inherit; writing-mode: inherit; text-rendering: inherit; white-space: inherit;' +
  ' font-family: inherit; font-size: inherit; font-weight: inherit; font-style: inherit;' +
  ' font-variant: inherit; text-transform: inherit; font-kerning: inherit; line-height: inherit;';

/**
 * The rules, in cascade order. A run nested in a field result matches `PARTS`, and takes the
 * measured values from the field result around it, which matches `MEASURED`.
 *
 * @internal
 */
export const PAINTED_TEXT_CSS = [
  `${BOXES} { text-indent: 0; text-align: start; writing-mode: horizontal-tb; ${BOX} }`,
  `${INLINE} { ${INHERIT} vertical-align: baseline; ${BOX} }`,
  `${PARTS} { ${INHERIT} vertical-align: baseline; ${BOX} }`,
  `${MEASURED} { ${TEXT} vertical-align: baseline; ${BOX} }`,
  `${SCALED_CONTROLS} { --docx-screen-pixel: 1px; position: absolute; inset: 0 auto auto 0;
    width: calc(100% / var(--docx-paint-factor)); height: calc(100% / var(--docx-paint-factor));
    transform-origin: 0 0; transform: scale(var(--docx-paint-factor)); }`,
  // Furniture text on the editing surface: generated content, not a text node beside an
  // editable line (`setFurnitureText`). `attr()` shows the value as plain text. It takes the
  // text values of the element it belongs to, so a host rule on `::before` cannot move it.
  `${PAGE} [data-docx-marker-text]::before { content: attr(data-docx-marker-text); ${INHERIT} ${BOX} }`,
  // Equation text parts place their baseline at layout's published `node.baseline`, not at the
  // CSS half-leading midpoint (`line-height`), so faces with a non-zero `hhea.lineGap` and
  // trimmed boxes align with rules and stretched glyphs (`m:oMath`, ISO/IEC 29500-1 22.1.2.77).
  `${PAGE} .docx-equation-text::before, ${PAGE} .docx-equation-fallback:not([data-docx-customized])::before { content: ''; display: inline-block; ${BOX} width: 0; height: var(--docx-eq-baseline, 0px); vertical-align: baseline; }`,
  // A host component that replaces a fallback has no strut and lays out on the fallback's line
  // height, over the inline `line-height: 0` that the strut needs.
  `${PAGE} .docx-equation-fallback[data-docx-customized] { line-height: var(--docx-eq-height) !important; }`,
].join('\n');

const adopted = new WeakMap<object, CSSStyleSheet | HTMLStyleElement>();

type SheetRoot = (Document | ShadowRoot) & { adoptedStyleSheets?: CSSStyleSheet[] };

/**
 * Adopt the painted-text rules into the document, or shadow root, that paints into
 * `container`. Each paint checks again, so a host that replaces `adoptedStyleSheets`, or a
 * surface painted before it moved into a shadow root, gets the rules back on the next paint.
 * Constructed sheets need no `unsafe-inline` style policy; a root without them gets a
 * `<style>` element instead.
 */
export function adoptPaintedTextSheet(container: Node): void {
  const document = container.ownerDocument;
  if (!document) return;
  adoptInto(document as SheetRoot);
  const root = container.getRootNode();
  // nodeType 11 with a host: a shadow root, whose rules the document's sheets do not reach.
  if (root.nodeType === 11 && (root as ShadowRoot).host) adoptInto(root as SheetRoot);
}

function adoptInto(root: SheetRoot): void {
  const existing = adopted.get(root);
  const sheets = root.adoptedStyleSheets;
  // Present when the root still adopts the sheet, or still holds the fallback `<style>`.
  if (existing) {
    const present =
      'cssRules' in existing ? sheets?.includes(existing) : root.contains(existing as Node);
    if (present) return;
  }
  const document = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const Sheet = document?.defaultView?.CSSStyleSheet;
  if (Sheet && Array.isArray(sheets)) {
    const sheet = existing && 'cssRules' in existing ? existing : new Sheet();
    if (sheet !== existing) sheet.replaceSync(PAINTED_TEXT_CSS);
    root.adoptedStyleSheets = [...sheets, sheet];
    adopted.set(root, sheet);
    return;
  }
  if (!document) return;
  const style = document.createElement('style');
  style.dataset.docxPaintedText = '';
  style.textContent = PAINTED_TEXT_CSS; // SAFE: engine constant, no document data.
  (root.nodeType === 9 ? (document.head ?? document.documentElement) : root).append(style);
  adopted.set(root, style);
}
