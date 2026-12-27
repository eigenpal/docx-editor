// What a Google Docs copy writes in its own way, for the external-HTML projection.

import { rPrXml } from './clipboard-html-run-xml.ts';
import {
  applyRunCss,
  parseInlineStyle,
  tagOf,
  type HtmlParaProps,
} from './clipboard-html-styles.ts';

// Without the `style` that Google Docs writes, the `<b>` is bold text and stays inline.
export const GOOGLE_DOCS_WRAPPER = 'b[id^="docs-internal-guid-"][style*="normal"]';

/** True when the clipboard holds a copy from Google Docs, not a web page that quotes one. */
export function isGoogleDocsCopy(body: Element): boolean {
  return Array.from(body.children).some((child) => child.matches(GOOGLE_DOCS_WRAPPER));
}

/**
 * Google Docs writes an empty paragraph as a bare `<br>` beside its blocks. It maps to an empty
 * `w:p` (`CT_P`, ECMA-376 Part 1 §17.3.1.22), not to a `w:br` (`CT_Br`, §17.3.3.1).
 */
export function isGoogleDocsEmptyParagraph(element: Element): boolean {
  return tagOf(element) === 'br' && element.closest(GOOGLE_DOCS_WRAPPER) !== null;
}

/** A page break is an empty box in the text. It maps to `w:br w:type="page"` (§17.3.3.1). */
export function isGoogleDocsPageBreak(
  element: Element,
  style: ReadonlyMap<string, string>
): boolean {
  return (
    tagOf(element) === 'span' &&
    element.childNodes.length === 0 &&
    style.get('display') === 'inline-block' &&
    style.get('position') === 'relative'
  );
}

/**
 * A horizontal line is `<p style="..."><hr></p>`. An HTML parser closes the paragraph before the
 * line, which leaves an empty `<p>` on each side of the `<hr>` that is not a paragraph.
 */
export function isGoogleDocsRuleRemnant(element: Element): boolean {
  if (tagOf(element) !== 'p' || element.childNodes.length > 0) return false;
  return isRule(element.nextElementSibling) || isRule(element.previousElementSibling);
}

/** The paragraph that held the line, when the parser moved the line out of it. */
export function googleDocsRuleParagraph(rule: Element): Element | null {
  const before = rule.previousElementSibling;
  return before !== null && isGoogleDocsRuleRemnant(before) ? before : null;
}

function isRule(element: Element | null): boolean {
  return element !== null && tagOf(element) === 'hr';
}

/** A horizontal line as an empty paragraph with a bottom border (`w:pBdr`, §17.3.1.24). */
export function withRuleBorder(para: HtmlParaProps): HtmlParaProps {
  return { ...para, borders: { bottom: { val: 'single', szEighthPoints: 8, color: 'A0A0A0' } } };
}

/** Google Docs multiplies its line spacing by 1.2 for CSS: `1.15` is `line-height:1.38`. */
export function applyGoogleDocsLineSpacing(para: HtmlParaProps): void {
  if (para.lineRule !== 'auto' || para.lineTwentieths === undefined) return;
  para.lineTwentieths = Math.round(para.lineTwentieths / 1.2);
}

/**
 * The look of a list marker, which Google Docs states on the `<li>`. It becomes the format of the
 * paragraph mark (`CT_ParaRPr`, §17.3.1.29), which the marker takes.
 */
export function googleDocsMarkerRunXml(item: Element): string {
  const { font, bold, italic, color, szHalfPoints } = applyRunCss({}, parseInlineStyle(item));
  return rPrXml({ font, bold, italic, color, szHalfPoints }).replace(/^<w:rPr>|<\/w:rPr>$/g, '');
}
