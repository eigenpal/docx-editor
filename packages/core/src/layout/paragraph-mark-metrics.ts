import { PAGE_BREAK_CHAR, type OoxmlNode } from '@docx-editor.dev/core/store';
import { DRAWING, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { displayText, type ResolvedRunStyle } from './run-style.ts';
import {
  growLineMetrics,
  isHeightlessSpan,
  lineBandText,
  positionedRunMetrics,
} from './pending-line.ts';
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
 * The line box a line break (`w:br`, CT_Br, ECMA-376 17.3.3.1) adds to the line it ends.
 *
 * After text or an inline picture that gave the line height, the break adds nothing: the line
 * keeps the box of that content, so a larger run that holds the break does not raise a text
 * line, and a picture line ended by a break gets no text descent. On any other line the break
 * adds the full-size face box of its run ({@link lineBoxStyleOf}). A break that stands alone on its line, after nothing
 * but spaces, also takes the room of its run's text effects (`textEffectLineBox`), as the
 * paragraph mark does on an empty line. The break span on a sized line is no taller than that
 * line, because paint and the character fill band read span heights for the glyph band.
 *
 * A page or column break (`w:type` `page` or `column`) passes `ownBox`: on a line that its
 * content has not sized, it adds the plain box of its run. After such content it adds nothing.
 */
export function breakLineBox(
  line: {
    readonly height: number;
    readonly spans: readonly Pick<StyleSpanRecord, 'text'>[];
    readonly drawings: readonly unknown[];
  },
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  style: ResolvedRunStyle,
  ownBox = false
): { readonly height: number; readonly baseline: number } {
  const blank = (span: Pick<StyleSpanRecord, 'text'>) =>
    span.text === '\n' || isHeightlessSpan(span);
  const sizedByContent =
    line.height > 0 &&
    (line.drawings.length > 0 ||
      line.spans.some((span) => !blank(span) && span.text !== PAGE_BREAK_CHAR));
  if (sizedByContent) return NO_BOX;
  if (ownBox) return measurer.lineMetrics(style);
  const fullSize = lineBoxStyleOf(style);
  const alone = line.drawings.length === 0 && line.spans.every(blank);
  return alone ? lineBoxMetrics(measurer, fullSize) : measurer.lineMetrics(fullSize);
}
const NO_BOX = Object.freeze({ height: 0, baseline: 0 });

/**
 * The style that sizes the line of a page break (`w:br`, CT_Br, ECMA-376 Part 1, §17.3.3.1, with
 * `page` of ST_BrType, §17.18.4) that is all the visible content of its paragraph.
 *
 * The paragraph mark (`w:rPr`, CT_ParaRPr, §17.3.1.29) sizes that line, whether its `w:sz`
 * (CT_HpsMeasure, §17.3.2.38) is larger or smaller than the size of the break's run. At equal
 * sizes the run keeps its own face. Beside a drawing, a smaller run also keeps its own size.
 */
export function isolatedBreakStyle(
  paragraph: OoxmlNode,
  run: ResolvedRunStyle,
  mark: ResolvedRunStyle
): ResolvedRunStyle {
  if (run.fontSizePt === mark.fontSizePt) return run;
  const smaller = run.fontSizePt < mark.fontSizePt;
  return smaller && paragraphContentFlags(paragraph) & DRAWING ? run : mark;
}

/**
 * The room that text effects take on a line that is about to close: returns the room above the
 * glyph band, and stores it and the room below as the line's `effectRise` and `effectDepth`.
 *
 * A text effect takes room above and below the text (`textEffectLineBox`), and the span boxes
 * do not hold that room. Paint, the caret and hit testing place the glyph band below a line's
 * leading, so the caller counts the room above as space above the glyphs. The room below is
 * line box, which the bands of the caret, a selection and a comment mark leave out.
 *
 * Call it on the natural line box: after the paragraph mark or the script runs sized it
 * ({@link growScriptLineMetrics}) and after the list marker raised it, before line spacing.
 * Both rooms are read from the finished line, because a word that moves to the next line takes
 * its effect with it. Each side compares the tallest face on the line with the tallest face
 * plus its effect room, so larger plain text or a taller plain list marker absorbs the room of
 * smaller text with an effect. Superscript and subscript count at their full size, as the
 * line box does. A line without content takes the room of `markStyle`, the paragraph mark that
 * sizes it; a line that holds only line breaks takes the room of their runs. An `exact` pitch
 * gives no room: the natural box drops it, and the call returns 0. Only text and the marker
 * are compared: beside an inline drawing that is taller than the text and shorter than the
 * text with its effect, each room is too large by that difference.
 */
export function textEffectRoom(
  line: {
    height: number;
    baseline: number;
    effectDepth?: number;
    effectRise?: number;
    readonly drawings: readonly unknown[];
    readonly spans: readonly (Pick<StyleSpanRecord, 'noteSeparator' | 'fieldAtom'> & {
      readonly text: string;
      readonly style: ResolvedRunStyle;
      readonly fontSlot?: FontSlot;
    })[];
  },
  measurer: Pick<TextMeasurer, 'lineMetrics'>,
  markStyle: ResolvedRunStyle | undefined,
  lineSpacing: { readonly rule: string },
  marker: { readonly ascent?: number; readonly room?: number }
): number {
  // The list marker: its ascent holds its own effect room, and it has no descent here. A
  // marker that sets no ascent on this line sets no room either.
  const markerAscent = Math.max(0, marker.ascent ?? 0);
  const markerRoom = markerAscent > 0 ? Math.min(markerAscent, Math.max(0, marker.room ?? 0)) : 0;
  // The font slot and full-size script style keep the w:rPr effects
  // (CT_RPr, ECMA-376 Part 1 §17.3.2.28). Without one, measuring the
  // same glyphs again cannot add any room to this line.
  if (
    markerRoom === 0 &&
    (markStyle
      ? !markStyle.textEffectExtent
      : !line.spans.some((span) => span.style.textEffectExtent))
  )
    return 0;
  const glyphs = { ascent: markerAscent - markerRoom, descent: 0 };
  const grown = { ascent: markerAscent, descent: 0 };
  let effects = markerRoom > 0;
  // The mark and a break size a line by their unpositioned box; text by its positioned box.
  const count = (style: ResolvedRunStyle, text?: string): void => {
    const plain = measurer.lineMetrics(style, text);
    const face = text === undefined ? plain : positionedRunMetrics(plain, style);
    const box = textEffectLineBox(face, style);
    effects ||= box !== face;
    glyphs.ascent = Math.max(glyphs.ascent, face.baseline);
    glyphs.descent = Math.max(glyphs.descent, face.height - face.baseline);
    grown.ascent = Math.max(grown.ascent, box.baseline);
    grown.descent = Math.max(grown.descent, box.height - box.baseline);
  };
  if (markStyle) {
    count(markStyle);
  } else {
    const breaksOnly =
      line.drawings.length === 0 &&
      line.spans.every((span) => span.text === '\n' || isHeightlessSpan(span));
    for (const span of line.spans) {
      if (isHeightlessSpan(span)) continue;
      if (breaksOnly ? span.text !== '\n' : !TEXT_GLYPH.test(span.text)) continue;
      const style = styleForFontSlot(lineBoxStyleOf(span.style), span.fontSlot);
      count(style, breaksOnly ? undefined : lineBandText(span, displayText(span.text, style)));
    }
  }
  if (!effects) return 0;
  // Something that is not text set a larger ascent or descent: no room on that side.
  const taller = line.baseline > grown.ascent + 1e-9;
  const deeper = line.height - line.baseline > grown.descent + 1e-9;
  const above = taller ? 0 : Math.max(0, grown.ascent - glyphs.ascent);
  const below = deeper ? 0 : Math.max(0, grown.descent - glyphs.descent);
  if (lineSpacing.rule === 'exact') {
    // An exact pitch gives an effect no room. The natural box drops it, so a line that keeps
    // its natural baseline inside the exact box (legacy `noExtraLineSpacing`) stays on it.
    line.baseline -= above;
    line.height -= above + below;
    return 0;
  }
  if (above > 0) line.effectRise = above;
  if (below > 0) line.effectDepth = below;
  return above;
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
    // w:vertAlign (CT_VerticalAlignRun, ECMA-376 Part 1 §17.3.2.42)
    // keeps the original band. Add w:position (CT_SignedHpsMeasure,
    // §17.3.2.24) once on the side the full-size run moves toward.
    const shift = span.style.baselineShiftPt;
    ascent = Math.max(ascent, metrics.baseline + Math.max(0, shift));
    descent = Math.max(descent, metrics.height - metrics.baseline - Math.min(0, shift));
  }
  const raised = ascent - line.baseline;
  line.baseline = ascent;
  line.height = ascent + descent;
  return raised;
}

/**
 * A wrapped blank line takes the size (w:sz, CT_HpsMeasure, ECMA-376 Part 1, 17.3.2.38)
 * of its final space (w:t, CT_Text, §17.3.3.31) or tab (w:tab, CT_Empty, §17.3.3.32).
 * Only the last line contains the paragraph mark (w:rPr, CT_ParaRPr, §17.3.1.29).
 */
export function spaceOnlyLineBox(
  spans: readonly Pick<StyleSpanRecord, 'text' | 'style' | 'fontSlot'>[],
  measurer: Pick<TextMeasurer, 'lineMetrics'>
): { height: number; baseline: number } | undefined {
  const last = spans.at(-1);
  if (!last || !spans.every((span) => /^[ \t\u2002\u2003\u2005]+$/.test(span.text)))
    return undefined;
  const style = lineBoxStyleOf(styleForFontSlot(last.style, last.fontSlot));
  const box = { height: 0, baseline: 0 };
  growLineMetrics(
    box,
    textEffectLineBox(positionedRunMetrics(measurer.lineMetrics(style), style), style)
  );
  return box;
}
