import type { PaintContext } from './semantic-paint.ts';
import { BREAK_LABEL_SIZE_PT } from './semantic-break-marks.ts';
import { equationChildren } from '../layout/equation-ink.ts';
import type { EquationGeometry } from '../layout/equation-layout.ts';
import {
  DEFAULT_RUN_STYLE,
  glyphSizeFactorOf,
  type ResolvedRunStyle,
} from '../layout/run-style.ts';
import type { ParagraphFragmentRecord } from '../layout/semantic-records.ts';

/**
 * Firefox can report the requested font size even when it paints larger glyphs.
 * A unit line height follows the used size. Measure outside the editable story,
 * without adding any text, and use layout pixels so a host transform cancels out.
 */
export function fontSizeProbe(document: Document): HTMLElement {
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.dataset.docxFontProbe = '';
  const css = probe.style;
  css.all = 'initial';
  css.position = 'absolute';
  css.top = css.left = '0';
  css.visibility = 'hidden';
  css.pointerEvents = 'none';
  css.fontSize = '1px';
  css.lineHeight = '1';
  css.minHeight = '1lh';
  // Firefox assigns separate minimums to language groups. A run can have
  // a different language from its host (w:lang, CT_Language, ECMA-376 Part 1
  // §17.3.2.20). A single flex row reports the largest floor in one read.
  // Use fixed representatives so document content cannot grow the probe.
  css.display = 'flex';
  for (const language of FONT_LANGUAGE_GROUPS) {
    const sample = document.createElement('span');
    sample.lang = language;
    sample.style.all = 'initial';
    sample.style.visibility = 'hidden';
    sample.style.fontSize = '1px';
    sample.style.lineHeight = '1';
    sample.style.height = '1lh';
    probe.append(sample);
  }
  css.width = '1px';
  return probe;
}

const FONT_LANGUAGE_GROUPS =
  'en ar el he ja ko th hy bn iu ru hi am ka gu pa km kn ml or si ta te bo zh-CN zh-HK zh-TW x-unicode x-math'.split(
    ' '
  );

export function readMinimumFont(probe: HTMLElement): number {
  const view = probe.ownerDocument.defaultView;
  return minimumFontPx(view ? parseFloat(view.getComputedStyle(probe).height) : 0);
}

export function minimumFontPx(height: number): number {
  // At fractional browser zoom a 16 px minimum can measure 15.984375 px.
  // Round up so the browser never enlarges the smallest glyph a second time.
  return height > 1 && Number.isFinite(height) ? Math.ceil(height) : 0;
}

// Standalone paints can share a host and repaint several times in one frame.
// Keep no DOM nodes or permanent observers in a standalone consumer's document.
const frameMinimums = new WeakMap<Document, number>();
export function measureMinimumFont(document: Document): number {
  const view = document.defaultView;
  if (!document.body || !view) return 0;
  const cached = frameMinimums.get(document);
  if (cached !== undefined) return cached;
  const probe = fontSizeProbe(document);
  document.body.append(probe);
  try {
    const minimum = readMinimumFont(probe);
    if (view.requestAnimationFrame) {
      frameMinimums.set(document, minimum);
      view.requestAnimationFrame(() => frameMinimums.delete(document));
    }
    return minimum;
  } finally {
    probe.remove();
  }
}

function glyphSize(style: ResolvedRunStyle): number {
  return style.fontSizePt * glyphSizeFactorOf(style);
}

function equationSize(node: EquationGeometry): number {
  if (node.kind === 'text' || node.kind === 'fallback') return node.fontSizePt;
  let smallest = Infinity;
  for (const child of equationChildren(node)) smallest = Math.min(smallest, equationSize(child));
  return smallest;
}

// The smallest positive w:sz is a half point (ST_HpsMeasure, §17.18.42).
// Bound the scale even with malformed geometry, while preserving the smallest
// script the layout can emit. Equation scripts already round to half points.
const MIN_GLYPH_PT =
  0.5 * glyphSizeFactorOf({ ...DEFAULT_RUN_STYLE, fontSizePt: 0.5, verticalAlign: 'superscript' });

/**
 * Paint an affected w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) at a resolution
 * where the browser accepts every glyph size. Scale the complete fragment back
 * about its own origin. This keeps advances, baselines, inline objects and native
 * selection in the same coordinates as the page, including at fractional zoom.
 * A w:drawing (CT_Drawing, §17.3.3.9) with wp:inline (CT_Inline, §20.4.2.8)
 * and its text advance must move together during composition.
 *
 * Use the face that paint selects for w:sz and w:szCs (CT_HpsMeasure,
 * §§17.3.2.38 and 17.3.2.39), including the reduction for w:vertAlign
 * (CT_VerticalAlignRun, §17.3.2.42). The document and editor controls keep
 * their own sizes.
 */
export function paragraphPaintFactor(
  fragment: ParagraphFragmentRecord,
  ctx: PaintContext & { readonly minimumFontPx?: number },
  hintSizePt?: number
): number {
  const { scale, minimumFontPx } = ctx;
  if (!minimumFontPx || !(scale > 0)) return 1;
  let smallest = hintSizePt && hintSizePt > 0 ? hintSizePt : Infinity;
  if (ctx.showParagraphMarks || fragment.markRevisions?.length)
    smallest = Math.min(smallest, fragment.paragraphMarkSizePt ?? Infinity);
  const breaks = !ctx.inertLinks && ctx.breakMarks;
  if (breaks && fragment.paragraphEnd && breaks.sectionBreaks.has(fragment.paragraphId))
    smallest = Math.min(smallest, BREAK_LABEL_SIZE_PT);
  if (fragment.marker) smallest = Math.min(smallest, glyphSize(fragment.marker.style));
  for (const line of fragment.lines) {
    if (breaks && line.breakAfter) smallest = Math.min(smallest, BREAK_LABEL_SIZE_PT);
    if (!line.spans.length)
      smallest = Math.min(smallest, (fragment.emptyParagraphStyle ?? DEFAULT_RUN_STYLE).fontSizePt);
    for (const span of line.spans) {
      const size = span.equation ? equationSize(span.equation.geometry) : glyphSize(span.style);
      if (size > 0) smallest = Math.min(smallest, size);
    }
  }
  // Use a whole number of paint pixels per screen pixel. CSS rounds border
  // and focus-ring widths to device pixels before applying the transform.
  const requestedPx = scale * Math.max(MIN_GLYPH_PT, smallest);
  return requestedPx < minimumFontPx ? Math.ceil(minimumFontPx / requestedPx) : 1;
}
