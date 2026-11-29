import { displayText, type ResolvedRunStyle } from './run-style.ts';
import { isHeightlessSpan, lineBandText, positionedRunMetrics } from './pending-line.ts';
import { lineBoxMetrics, textEffectLineBox } from './run-text-effect-extent.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import { styleForFontSlot, type FontSlot } from './script-itemization.ts';

/** A character that draws text: not a space, tab, break, or object placeholder. */
const TEXT_GLYPH = /[^ \t\n\r\f\v\uFFFC]/u;

/** One full-size style per script span style, so a measurer that keys on the style keeps its entry. */
const lineBoxStyles = new WeakMap<ResolvedRunStyle, ResolvedRunStyle>();

/**
 * The style that sizes the line box of a run or of a paragraph mark.
 *
 * `w:vertAlign` (CT_VerticalAlignRun, ECMA-376 17.3.2.42) repositions text as superscript or
 * subscript "without altering the font size of the run properties", and ST_VerticalAlignRun
 * (22.9.2.17) only draws the glyphs smaller. So the line box of script text is the line box of
 * the same run on the baseline at its own `w:sz`. The paragraph mark is a character with run
 * properties (CT_ParaRPr, 17.3.1.29), and the same holds for the line it sizes.
 *
 * Returns `style` itself when it is not superscript or subscript.
 */
export function lineBoxStyleOf(style: ResolvedRunStyle): ResolvedRunStyle {
  if (style.verticalAlign === 'baseline') return style;
  let fullSize = lineBoxStyles.get(style);
  if (!fullSize) {
    fullSize = { ...style, verticalAlign: 'baseline' };
    lineBoxStyles.set(style, fullSize);
  }
  return fullSize;
}

/**
 * The line box a line break (`w:br`) gives the line it ends: the full-size face box of the
 * break's run ({@link lineBoxStyleOf}). A break that stands alone on its line, after nothing
 * but spaces, also takes the room of its run's text effects (`textEffectLineBox`), as the
 * paragraph mark does on an empty line. After text, the break's effects add nothing.
 */
export function breakLineBox(
  line: {
    readonly spans: readonly Pick<StyleSpanRecord, 'text'>[];
    readonly drawings: readonly unknown[];
  },
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  style: ResolvedRunStyle
): { readonly height: number; readonly baseline: number } {
  const fullSize = lineBoxStyleOf(style);
  const alone =
    line.drawings.length === 0 &&
    line.spans.every((span) => span.text === '\n' || isHeightlessSpan(span));
  return alone ? lineBoxMetrics(measurer, fullSize) : measurer.lineMetrics(fullSize);
}

/**
 * The room that text effects take on a line that is about to close: returns the room above the
 * glyph band and stores the room below it as the line's `effectDepth`.
 *
 * A text effect takes room above and below the text (`textEffectLineBox`), and the span boxes
 * do not hold that room. Paint, the caret and hit testing place the glyph band below a line's
 * leading, so the caller counts the room above as space above the glyphs. The room below is
 * line box, which the bands of the caret, a selection and a comment mark leave out.
 *
 * Both are read from the finished line, because a word that moves to the next line takes its
 * effect with it. A line without content takes the room of `emptyLineStyle`, the paragraph
 * mark that sizes it. An `exact` pitch gives no room below. Only the line's text is compared:
 * beside an inline drawing that is taller than the text and shorter than the text with its
 * effect, each room is too large by that difference.
 */
export function textEffectRoom(
  line: {
    readonly height: number;
    readonly baseline: number;
    effectDepth?: number;
    readonly spans: readonly (Pick<StyleSpanRecord, 'noteSeparator' | 'fieldAtom'> & {
      readonly text: string;
      readonly style: ResolvedRunStyle;
      readonly fontSlot?: FontSlot;
    })[];
  },
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  emptyLineStyle: ResolvedRunStyle | undefined,
  lineRule: string
): number {
  // A line that already has a height is not sized by the mark.
  const markStyle = line.height === 0 ? emptyLineStyle : undefined;
  let glyphs = { ascent: 0, descent: 0 };
  let grown = { ascent: 0, descent: 0 };
  const count = (style: ResolvedRunStyle, text?: string): void => {
    const face = positionedRunMetrics(measurer.lineMetrics(style, text), style);
    const box = textEffectLineBox(face, style);
    glyphs = {
      ascent: Math.max(glyphs.ascent, face.baseline),
      descent: Math.max(glyphs.descent, face.height - face.baseline),
    };
    grown = {
      ascent: Math.max(grown.ascent, box.baseline),
      descent: Math.max(grown.descent, box.height - box.baseline),
    };
  };
  if (markStyle) {
    if (markStyle.textEffectExtent) count(markStyle);
  } else if (line.spans.some((span) => span.style.textEffectExtent)) {
    for (const span of line.spans) {
      if (!TEXT_GLYPH.test(span.text) || isHeightlessSpan(span)) continue;
      const style = styleForFontSlot(span.style, span.fontSlot);
      count(style, lineBandText(span, displayText(span.text, style)));
    }
  }
  // Something else set a larger ascent or descent: the effects took no room on that side.
  const taller = !markStyle && line.baseline > grown.ascent + 1e-9;
  const deeper = !markStyle && line.height - line.baseline > grown.descent + 1e-9;
  const below = lineRule === 'exact' || deeper ? 0 : grown.descent - glyphs.descent;
  if (below > 0) line.effectDepth = below;
  return taller ? 0 : Math.max(0, grown.ascent - glyphs.ascent);
}

/**
 * Grow a line that holds super- or subscript text to each script run's full-size metrics.
 *
 * A script run draws at its smaller glyph size, raised or lowered, but its line keeps the
 * run's full-size ascent above the baseline and full-size descent below it, as if the run sat
 * on the baseline at its own size ({@link lineBoxStyleOf}). Superscript and subscript count the
 * same, on every line of the paragraph, whether or not the paragraph mark is superscript or
 * subscript too. Returns how far the baseline moved down, so the caller can move the glyph
 * band with it.
 *
 * A paragraph mark never grows a line that holds content, whether its size is direct or comes
 * from its character style; only a line with nothing on it takes the mark's height, and the
 * caller sizes that line from the mark. The paragraph's run cascade is no floor either: 8pt
 * text with an 8pt superscript keeps the 8pt line under a 12pt cascade.
 */
export function growScriptLineMetrics(
  line: {
    height: number;
    baseline: number;
    readonly spans: readonly (Pick<StyleSpanRecord, 'noteSeparator' | 'fieldAtom'> & {
      readonly text: string;
      readonly style: ResolvedRunStyle;
      readonly fontSlot?: FontSlot;
    })[];
  },
  measurer: Pick<TextMeasurer, 'lineMetrics'>
): number {
  let ascent = line.baseline;
  let descent = line.height - line.baseline;
  for (const span of line.spans) {
    if (span.style.verticalAlign === 'baseline' || !TEXT_GLYPH.test(span.text)) continue;
    const metrics = lineBoxMetrics(
      measurer,
      styleForFontSlot(lineBoxStyleOf(span.style), span.fontSlot),
      lineBandText(span, span.text)
    );
    ascent = Math.max(ascent, metrics.baseline);
    descent = Math.max(descent, metrics.height - metrics.baseline);
  }
  const raised = ascent - line.baseline;
  line.baseline = ascent;
  line.height = ascent + descent;
  return raised;
}
