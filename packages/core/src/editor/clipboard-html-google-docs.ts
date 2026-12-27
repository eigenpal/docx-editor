// What a Google Docs copy writes in its own way, for the external-HTML projection.

import { rPrXml } from './clipboard-html-run-xml.ts';
import {
  applyRunCss,
  cssPaddingPt,
  parseCssLengthPt,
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

const MAX_INDENT_TWIPS = 31_680;

function indentTwips(points: number): number {
  return Math.min(MAX_INDENT_TWIPS, Math.max(0, Math.round(points * 20)));
}

/**
 * The indent of a paragraph (`w:ind`, `CT_Ind`, §17.3.1.12). A paragraph in a list takes the
 * indent of its item, `list`. A hanging indent needs a correction, because Google Docs states the
 * margin of the FIRST line and puts the hang in the padding:
 * `margin-left:36pt;text-indent:-36pt;padding:0 0 0 36pt` is a left indent of 72 points. `w:left`
 * holds the indent of the other lines. When the paragraph has a border, the padding is the border
 * space instead, and the margin means the same.
 */
export function applyGoogleDocsIndent(
  para: HtmlParaProps,
  style: ReadonlyMap<string, string>,
  list: HtmlParaProps
): void {
  if (list.numPr !== undefined) {
    para.indLeftTwips = list.indLeftTwips;
    para.indRightTwips = list.indRightTwips;
    para.firstLineTwips = list.firstLineTwips;
    return;
  }
  const hang = -(para.firstLineTwips ?? 0);
  if (hang <= 0) return;
  const edge = para.bidi ? 'right' : 'left';
  const side = para.bidi ? 'indRightTwips' : 'indLeftTwips';
  // The margin of the first line is negative when the line starts in the page margin.
  const margin = parseCssLengthPt(style.get(`margin-${edge}`) ?? '') ?? 0;
  para[side] = indentTwips(margin + hang / 20);
  const border = para.borders?.[edge];
  if (border?.spacePt === undefined || cssPaddingPt(style)[edge] !== hang / 20) return;
  para.borders = { ...para.borders, [edge]: { ...border, spacePt: undefined } };
}

/** What one list level adds to the indent: `<ul style="padding-inline-start:48px">`. */
const LIST_LEVEL_INDENT_PT = 36;
/** The distance from the marker to the text when the item states no other. */
const LIST_HANG_PT = 18;

/**
 * The indent of a list item that is not the default of its level. The `margin` moves the marker
 * and the text. The `padding` moves the text away from its marker. Nothing stated leaves the
 * indent to the numbering level (`w:lvl/w:pPr`, §17.9.22).
 */
export function googleDocsListIndent(item: Element, ilvl: number): HtmlParaProps {
  const style = parseInlineStyle(item);
  const rtl = item.getAttribute('dir')?.trim().toLowerCase() === 'rtl';
  const length = (name: string): number => parseCssLengthPt(style.get(name) ?? '') ?? 0;
  const [start, end] = rtl ? (['right', 'left'] as const) : (['left', 'right'] as const);
  const margin = length(`margin-${start}`);
  const padding = length(`padding-${start}`);
  const para: HtmlParaProps = {};
  if (margin !== 0 || padding !== 0) {
    para[rtl ? 'indRightTwips' : 'indLeftTwips'] = indentTwips(
      LIST_LEVEL_INDENT_PT * (ilvl + 1) + margin + padding
    );
  }
  if (padding !== 0) para.firstLineTwips = -indentTwips(LIST_HANG_PT + padding);
  const trailing = length(`margin-${end}`);
  if (trailing > 0) para[rtl ? 'indLeftTwips' : 'indRightTwips'] = indentTwips(trailing);
  return para;
}

/**
 * The look of a list marker, which Google Docs states on the `<li>`. It becomes the format of the
 * paragraph mark (`CT_ParaRPr`, §17.3.1.29), which the marker takes.
 */
export function googleDocsMarkerRunXml(item: Element): string {
  const { font, bold, italic, color, szHalfPoints } = applyRunCss({}, parseInlineStyle(item));
  return rPrXml({ font, bold, italic, color, szHalfPoints }).replace(/^<w:rPr>|<\/w:rPr>$/g, '');
}
