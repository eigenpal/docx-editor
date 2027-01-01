import type { StyleSpanRecord } from '../layout/semantic-records.ts';
import { spanLanguage } from '../layout/script-itemization.ts';
import {
  baselineShiftPtOf,
  glyphSizeFactorOf,
  type ResolvedRunStyle,
} from '../layout/run-style.ts';
import { paintedTrackingPt } from '../layout/layout-derived-spacing.ts';
import { isRunKerningEnabled, kernsText } from '../layout/run-kerning.ts';
import { automaticTextCss } from './semantic-paint-automatic-text.ts';
import { paintedFontFamily, type PaintedFontContext } from './semantic-paint-font-family.ts';
import { HIGHLIGHT_COLOR_HEX } from './semantic-paint-highlight-colors.ts';
import { applyTextOutline } from './semantic-paint-text-outline.ts';

interface FaceContext extends PaintedFontContext {
  readonly scale: number;
}

const HEX = /^[0-9A-Fa-f]{6}$/;

/**
 * Face / box styles only — decorations are applied separately so underline and strike can
 * live on independent nested layers without sharing style/colour/thickness.
 */
export function applyRunFaceStyle(
  element: HTMLElement,
  style: ResolvedRunStyle,
  ctx: FaceContext,
  text = ''
): void {
  setFont(
    element.style,
    style,
    ctx.scale,
    paintedFontFamily(style, text, ctx),
    isRunKerningEnabled(style)
  );
  finishFace(element, style, ctx.scale);
}

function setFont(
  css: CSSStyleDeclaration,
  style: ResolvedRunStyle,
  scale: number,
  family: string | null,
  kern: boolean
): void {
  // Match the measurer's reduction for w:vertAlign (CT_VerticalAlignRun, §17.3.2.42).
  css.fontSize = `${style.fontSizePt * glyphSizeFactorOf(style) * scale}px`;
  css.fontWeight = style.bold ? 'bold' : 'normal';
  css.fontStyle = style.italic ? 'italic' : 'normal';
  if (family) css.fontFamily = family;
  css.textTransform = style.caps ? 'uppercase' : 'none';
  css.fontKerning = kern ? 'normal' : 'none';
  css.fontVariant = style.smallCaps ? 'small-caps' : 'normal';
}

function finishFace(element: HTMLElement, style: ResolvedRunStyle, scale: number): void {
  const css = element.style;
  applyTextOutline(css, style, scale);
  if (style.color && HEX.test(style.color)) css.color = `#${style.color}`;
  const highlight = style.highlight ? HIGHLIGHT_COLOR_HEX.get(style.highlight) : undefined;
  if (highlight) {
    css.backgroundColor = highlight;
    // Marked so dark mode can counter-invert it: a highlight keeps its authored colour in
    // dark mode, and the lightness inversion turns yellow into a near-black bar.
    element.dataset.highlight = style.highlight ?? '';
  } else if (style.shading && HEX.test(style.shading)) {
    // Highlight overrides character shading; only paint `w:shd` when no recognised highlight.
    css.backgroundColor = `#${style.shading}`;
    // Automatic text takes white on dark shading and black on light, over any paragraph's.
    if (!css.color) css.color = automaticTextCss(style.shading);
  }
  // Super/subscript shift with a RELATIVE offset, not `vertical-align`. Vertical alignment
  // grows the line box to contain the raised glyph, which pushes a line's selection band
  // past the line layout published and over its neighbour. A relative offset moves the
  // glyph without touching the box, so the band still tiles.
  const shiftPt = baselineShiftPtOf(style);
  if (shiftPt !== 0) {
    css.position = 'relative';
    css.top = `${-shiftPt * scale}px`;
  }
  const tracking = paintedTrackingPt(style);
  if (tracking !== 0) css.letterSpacing = `${tracking * scale}px`;
  if (style.horizontalScalePercent !== 100) {
    // `w:w` stretches glyphs horizontally, and a transform does not change the space the
    // element occupies — so the stretched glyphs, and the selection band drawn over them,
    // spilled across the following run. The reserved advance is given explicitly (layout
    // already scaled it) and the transform fills it.
    css.transformOrigin = 'left';
    css.transform = `scaleX(${style.horizontalScalePercent / 100})`;
  }
}

// Keep only detached boxes. A document can supply any number of sizes or families.
// No text, offsets, links, revisions, or other run-specific state enter the templates.
const MAX_RUN_BOXES = 64;
const runBoxes = new WeakMap<Document, Map<string, HTMLElement>>();

/**
 * Clone a common w:r box (CT_R, ECMA-376 Part 1, 17.3.2.25). Resolve the
 * w:rFonts stack (CT_Fonts, §17.3.2.26) and w:kern (CT_HpsMeasure, §17.3.2.19)
 * for this text before lookup. Faces and glyph fallback can change between paints.
 * The other font inputs are w:sz (CT_HpsMeasure, §17.3.2.38), w:b, w:i, w:caps,
 * and w:smallCaps (CT_OnOff, §17.3.2.1, §17.3.2.16, §17.3.2.5, and §17.3.2.33).
 */
export function textRunBox(
  document: Document,
  style: ResolvedRunStyle,
  ctx: FaceContext,
  text: string,
  bandHeightPt: number,
  extraLeadingPt: number
): HTMLElement {
  const family = paintedFontFamily(style, text, ctx);
  const kern = kernsText(style, text);
  // Only numbers and flags precede the one variable string. A family can contain delimiters.
  const key =
    `${ctx.scale}:${bandHeightPt}:${extraLeadingPt}:${style.fontSizePt * glyphSizeFactorOf(style)}:` +
    `${+style.bold}${+style.italic}${+style.caps}${+style.smallCaps}${+kern}:${family ?? ''}`;
  let boxes = runBoxes.get(document);
  if (!boxes) runBoxes.set(document, (boxes = new Map()));
  let template = boxes.get(key);
  if (!template) {
    template = document.createElement('span');
    setBand(template, ctx.scale, bandHeightPt, extraLeadingPt);
    setFont(template.style, style, ctx.scale, family, kern);
    if (boxes.size >= MAX_RUN_BOXES) boxes.clear();
    boxes.set(key, template);
  }
  const element = template.cloneNode(false) as HTMLElement;
  finishFace(element, style, ctx.scale);
  return element;
}

function setBand(
  element: HTMLElement,
  scale: number,
  bandHeightPt: number,
  extraLeadingPt: number
): void {
  element.className = 'layout-run layout-run-text';
  // Each run is its OWN box, aligned on the baseline.
  //
  // The browser draws a selection band to the box it finds, and a plain inline shares the
  // line box with everything else on the line — so a line mixing 8pt and 36pt highlighted
  // as one slab as tall as the largest run. An inline-block gives every run a box of its
  // own size, so the band steps with the text.
  element.style.display = 'inline-block';
  element.style.verticalAlign = 'baseline';
  // THE BAND IS THE BOX; `extraLeadingPt` IS SPACE ABOVE THE GLYPHS INSIDE IT.
  //
  // Auto/atLeast extras live BELOW the glyph band (line padding-bottom in `paintLine`).
  // Exact centering (and any other above-band) is padding-top here. Sizing the run by
  // `line-height` alone leaves CSS to split leading in half and drift off `line.baseline`.
  //
  // Growing the line-height instead of padding is wrong for selection too: the browser
  // paints the native selection to the INNER LINE BOX, so a box shorter than its own
  // line-height bled highlight into the line below.
  element.style.boxSizing = 'border-box';
  element.style.height = `${bandHeightPt * scale}px`;
  element.style.paddingTop = `${extraLeadingPt * scale}px`;
  element.style.lineHeight = `${(bandHeightPt - extraLeadingPt) * scale}px`;
}

/**
 * The run's proofing settings, for the browser's spellchecker and for assistive technology:
 * `w:lang` (ECMA-376 Part 1, 17.3.2.20, `CT_Language`) as `lang`, by the span's script, and
 * `w:noProof` (17.3.2.21, `CT_OnOff`) as `spellcheck="false"`. Both tags are checked short
 * ASCII language tags (`resolveRunStyle`).
 */
export function applyRunProofing(
  element: HTMLElement,
  span: Pick<StyleSpanRecord, 'style' | 'fontSlot' | 'text'>
): void {
  const language = spanLanguage(span.style, span.fontSlot, span.text);
  if (language !== undefined) element.setAttribute('lang', language);
  if (span.style.noProof) element.setAttribute('spellcheck', 'false');
}
