// Underline and strike paint for runs: ST_Underline to CSS, and nested layers when both apply.
import type { ResolvedRunStyle } from '@docx-editor.dev/core/layout';

const HEX = /^[0-9A-Fa-f]{6}$/;

/** ST_Underline to the nearest CSS decoration style. */
// MAPS, not object literals. These are indexed by a value that came out of a document, so
// an object literal would answer `constructor` and `__proto__` with something inherited —
// `?? 'solid'` never fires for `constructor`, because a function is not nullish.
const UNDERLINE_STYLE = new Map<string, string>(
  Object.entries({
    single: 'solid',
    words: 'solid',
    thick: 'solid',
    double: 'double',
    dotted: 'dotted',
    dottedHeavy: 'dotted',
    dash: 'dashed',
    dashedHeavy: 'dashed',
    dashLong: 'dashed',
    dashLongHeavy: 'dashed',
    dotDash: 'dashed',
    dashDotHeavy: 'dashed',
    dotDotDash: 'dashed',
    dashDotDotHeavy: 'dashed',
    wave: 'wavy',
    wavyHeavy: 'wavy',
    wavyDouble: 'wavy',
  })
);

export type StrikeKind = 'none' | 'single' | 'double';

export interface UnderlineDecoration {
  readonly cssStyle: string;
  /** Validated RRGGBB, or null when the underline follows the text colour. */
  readonly color: string | null;
  readonly heavy: boolean;
}

/** `w:dstrike` wins when both strike toggles are present: a run paints one strike style. */
function strikeKindOf(style: ResolvedRunStyle): StrikeKind {
  if (style.doubleStrike) return 'double';
  if (style.strike) return 'single';
  return 'none';
}

function underlineHeavy(variant: string): boolean {
  return variant === 'thick' || variant.endsWith('Heavy');
}

export function underlineDecorationOf(style: ResolvedRunStyle): UnderlineDecoration | null {
  if (!style.underline) return null;
  const color =
    style.underline.color && HEX.test(style.underline.color) ? style.underline.color : null;
  return {
    cssStyle: UNDERLINE_STYLE.get(style.underline.variant) ?? 'solid',
    color,
    heavy: underlineHeavy(style.underline.variant),
  };
}

/**
 * Apply one CSS text-decoration family to an element.
 *
 * Underline and strike must never share a single `text-decoration-*` declaration when their
 * style, colour or thickness differ — CSS applies those properties to every line on the
 * element. Callers nest independent layers when both families are present.
 */
function applyTextDecoration(
  css: CSSStyleDeclaration,
  line: 'underline' | 'line-through',
  decorationStyle: string,
  options: { color?: string | null; heavy?: boolean; scale: number }
): void {
  css.textDecorationLine = line;
  css.textDecorationStyle = decorationStyle;
  if (options.color) css.textDecorationColor = `#${options.color}`;
  if (options.heavy) {
    // `ST_Underline` thick / *Heavy underlines are about twice a single rule. Floor scales with
    // paint zoom so a 200% surface does not keep a 100%-thin heavy line.
    css.textDecorationThickness = `max(${2 * options.scale}px, 0.12em)`;
  }
}

function applyStrikeDecoration(css: CSSStyleDeclaration, strike: StrikeKind, scale: number): void {
  if (strike === 'none') return;
  applyTextDecoration(css, 'line-through', strike === 'double' ? 'double' : 'solid', { scale });
}

function applyUnderlineDecoration(
  css: CSSStyleDeclaration,
  underline: UnderlineDecoration,
  scale: number
): void {
  applyTextDecoration(css, 'underline', underline.cssStyle, {
    color: underline.color,
    heavy: underline.heavy,
    scale,
  });
}

/**
 * Underline a tab's reserved ADVANCE, not its invisible `\t` glyph.
 *
 * Form blanks are often authored as `w:u` on a bare `w:tab` (thick/single). The rule runs
 * across the distance to the stop. CSS `text-decoration` on a clipped `\t` paints no
 * visible ink over that width, so the advance box itself carries a bottom border instead.
 * `wavy` is not a border style — fall back to solid rather than inventing a wave path.
 */
export function applyTabAdvanceUnderline(
  css: CSSStyleDeclaration,
  underline: UnderlineDecoration,
  scale: number
): void {
  const color = underline.color ? `#${underline.color}` : 'currentColor';
  // Plain px widths — `max()` is fine on `text-decoration-thickness` but happy-dom (and
  // some engines) drop it on `border-*-width`, which would erase the whole form blank.
  css.borderBottomWidth = `${(underline.heavy ? 2 : 1) * scale}px`;
  css.borderBottomStyle = underline.cssStyle === 'wavy' ? 'solid' : underline.cssStyle;
  css.borderBottomColor = color;
}

/**
 * Mount glyph text under the correct decoration layer(s).
 *
 * The outer layout-run keeps geometry, model range, highlight and shading. When underline
 * and strike both apply, nested inert spans each own one decoration family so CSS cannot
 * leak `text-decoration-style` / colour / thickness across them.
 *
 * Tab advances apply underline via {@link applyTabAdvanceUnderline} on the outer run; this
 * path must not also set `text-decoration` on `\t` or the two mechanisms fight.
 *
 * Returns the element that holds the text.
 */
export function mountRunText(
  document: Document,
  run: HTMLElement,
  text: string,
  style: ResolvedRunStyle,
  scale: number,
  revisedGroup = false
): HTMLElement {
  const underline = text === '\t' ? null : underlineDecorationOf(style);
  const strike = strikeKindOf(style);
  let host: HTMLElement = run;

  // A saved w:proofErr (CT_ProofErr, §17.13.8.1) owns the outer underline.
  // Keep w:u (CT_Underline, §17.3.2.40) and w:strike / w:dstrike
  // (CT_OnOff, §§17.3.2.37, 17.3.2.9) on their own text layer.
  const error = run.dataset.docxProofError;
  if (error && (run.dataset.revisionKind || revisedGroup)) {
    // All Markup keeps the revision rule on the outer run. Give the saved
    // proofing rule its own text layer, even on a tracked insertion.
    host = document.createElement('span');
    host.dataset.docxProofLayer = error;
    run.append(host);
  }
  if (error && (underline || strike !== 'none')) {
    const inner = document.createElement('span');
    host.append(inner);
    host = inner;
  }
  if (underline && strike !== 'none') {
    const underlineLayer = document.createElement('span');
    underlineLayer.dataset.docxDeco = 'underline';
    applyUnderlineDecoration(underlineLayer.style, underline, scale);
    const strikeLayer = document.createElement('span');
    strikeLayer.dataset.docxDeco = 'strike';
    applyStrikeDecoration(strikeLayer.style, strike, scale);
    underlineLayer.append(strikeLayer);
    host.append(underlineLayer);
    host = strikeLayer;
  } else if (underline) {
    applyUnderlineDecoration(host.style, underline, scale);
  } else if (strike !== 'none') {
    applyStrikeDecoration(host.style, strike, scale);
  }

  host.textContent = text; // SAFE: textContent, never innerHTML
  return host;
}
