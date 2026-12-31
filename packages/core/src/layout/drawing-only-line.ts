// The line box of a body paragraph that holds only inline drawings (`wp:inline`, CT_Inline,
// ECMA-376 Part 1 §20.4.2.8) and has a minimum line height (`w:spacing/@w:lineRule="atLeast"`,
// CT_Spacing, §17.3.1.33; ST_LineSpacingRule, §17.18.48).
//
// A minimum line expands "to fit its content". The content here is the extent of the drawings
// (`wp:extent`, CT_PositiveSize2D, §20.4.2.7) and their effect extent (`wp:effectExtent`,
// CT_EffectExtent, §20.4.2.6). The font of the drawing's run and of the paragraph mark draws no
// glyph, so it does not raise the line. `drawingSetsMinimumLine` names the modes.
//
// `wideDrawingWrapsAlone` gives the same box to the first line of a paragraph with single
// automatic spacing (ST_LineSpacingRule `auto`), when the text after an opening drawing wraps.
//
// `leadingWhitespaceSpacesDrawing` reads the tabs (`w:tab`, CT_Empty, §17.3.3.32) and U+0020
// spaces (`w:t`, CT_Text, §17.3.3.31) that lead one inline drawing on a line without text. Their
// font size (`w:sz`, CT_HpsMeasure, §17.3.2.38) then gives the height that automatic spacing
// above single scales. With N for the natural line height of that font, and F for `w:line` / 240:
//
//   line height = max(drawing height, N) + (F - 1) × N

import type { OoxmlProperty } from '@docx-editor.dev/core/store';
import {
  drawingSetsMinimumLine,
  leadingWhitespaceSpacesDrawing,
  wideDrawingWrapsAlone,
} from './compatibility/compatibility-rules.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { inlineEffectInsetsPt } from './inline-picture-extent.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import type { ParagraphBreakRequest } from './paragraph-break-request.ts';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import { lineBoxStyleOf } from './paragraph-mark-metrics.ts';
import { holdLoweredRunHeight, repositionPendingDrawings } from './pending-line-drawings.ts';
import { growLineMetrics, type PendingLine } from './pending-line.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { TextMeasurer } from './semantic-records.ts';

/** Whether lines align on the baseline (`w:textAlignment`, CT_TextAlignment, §17.3.1.39). */
function alignsAutomatically(props: readonly OoxmlProperty[]): boolean {
  let value: string | undefined;
  for (const property of props)
    if (property.localName === 'textAlignment') value = property.attributes?.val;
  return value === undefined || value === 'auto';
}

type DrawingLineFlow = Pick<
  ParagraphFlowOptions,
  | 'drawingsSetLineHeight'
  | 'endSpacesWrapAfterDrawing'
  | 'leadingWhitespaceSpacesDrawing'
  | 'wrappedDrawingSetsLineHeight'
>;

/**
 * The flow options of a paragraph whose lines can take the height of their drawings. Only body
 * flow gives a `bodyLineUnit`; a cell, note, header, or text box keeps the run font height, and
 * so does a line that snaps to the grid.
 */
export function drawingOnlyLineFlow(
  request: Pick<ParagraphBreakRequest, 'bodyLineUnit' | 'compatibilityMode' | 'flow' | 'formatting'>
): DrawingLineFlow {
  const { formatting, flow, compatibilityMode } = request;
  const { rule, value, gridPitch } = formatting.lineSpacing;
  const wrapsAlone = wideDrawingWrapsAlone(compatibilityMode);
  const takesMinimum = rule === 'atLeast' && drawingSetsMinimumLine(compatibilityMode);
  const whitespaceSpaces =
    rule === 'auto' && value > 240 && leadingWhitespaceSpacesDrawing(compatibilityMode);
  if (!wrapsAlone && !takesMinimum && !whitespaceSpaces) return {};
  if (request.bodyLineUnit === undefined || flow.pageBreaksIgnored) return {};
  if (paragraphIsRtl(formatting.props)) return {};
  const setsHeight = gridPitch === undefined && alignsAutomatically(formatting.props);
  return {
    ...(takesMinimum && setsHeight ? { drawingsSetLineHeight: true } : {}),
    ...(wrapsAlone ? { endSpacesWrapAfterDrawing: true } : {}),
    ...(wrapsAlone && setsHeight && rule === 'auto' && value === 240
      ? { wrappedDrawingSetsLineHeight: true }
      : {}),
    ...(whitespaceSpaces && setsHeight ? { leadingWhitespaceSpacesDrawing: true } : {}),
  };
}

/**
 * Whether a piece is a `wp:inline` drawing with its extent on the line, in a run without a line
 * or a shift.
 */
function isPlainInlineDrawing(piece: FieldAwarePiece | undefined): boolean {
  const projection = piece?.inlineDrawing?.projection;
  if (!piece || !projection || piece.style.underline || piece.style.baselineShiftPt) return false;
  // Only `wp:inline` has a `wp:docPr` id. Legacy VML and embedded objects have none.
  if (projection.docPrId === null || projection.kind !== 'inline') return false;
  return inlineEffectInsetsPt(projection).turned === 0;
}

/** Whether a piece opens with a character or space of `w:t`, not with a tab, break, or object. */
function opensWithText(piece: FieldAwarePiece | undefined): boolean {
  if (!piece || piece.inlineDrawing || piece.equation || piece.unsupported) return false;
  return !isLayoutOwnedPiece(piece) && piece.text.charCodeAt(0) >= 0x20;
}

/** Whether `pieces` are DrawingML inline drawings, with only U+0020 spaces after the last one. */
function holdsOnlyDrawings(pieces: readonly FieldAwarePiece[]): boolean {
  let drawingSeen = false;
  let spaceSeen = false;
  for (const piece of pieces) {
    if (piece.style.underline || piece.style.baselineShiftPt) return false;
    if (!piece.inlineDrawing) {
      if (piece.projected || piece.fieldAtom || !/^ +$/.test(piece.text)) return false;
      spaceSeen = true;
      continue;
    }
    if (spaceSeen || !isPlainInlineDrawing(piece)) return false;
    drawingSeen = true;
  }
  return drawingSeen;
}

/** Gives a line the height of its tallest drawing, with the drawing on the line's foot. */
function takeDrawingHeight(line: PendingLine): void {
  let height = 0;
  for (const drawing of line.drawings) {
    const { top, bottom } = drawing.geometry.effectInsets;
    height = Math.max(height, top + drawing.height + bottom);
  }
  line.height = height;
  line.baseline = height;
  repositionPendingDrawings(line);
}

/**
 * The natural line box of the tabs and U+0020 spaces that lead a line, when one inline drawing
 * is all that follows them. Undefined for any other line, and for whitespace that is underlined,
 * moved, bordered, or the result of a field. A positional tab (`w:ptab`, CT_PTab, §17.3.3.23)
 * has an empty model range and does not count.
 */
function leadingWhitespaceBox(
  line: PendingLine,
  measurer: TextMeasurer
): { readonly height: number; readonly baseline: number } | undefined {
  if (line.drawings.length !== 1 || line.spans.length === 0 || line.penMoved) return undefined;
  const drawingStart = line.drawings[0]!.start;
  const box = { height: 0, baseline: 0 };
  for (const { fieldAtom, fontSlot, projected, range, style, text } of line.spans) {
    if (range.end > drawingStart || range.end <= range.start) return undefined;
    if (projected || fieldAtom || !/^[ \t]+$/.test(text)) return undefined;
    if (style.underline || style.baselineShiftPt || style.border) return undefined;
    growLineMetrics(box, measurer.lineMetrics(lineBoxStyleOf(styleForFontSlot(style, fontSlot))));
  }
  return box;
}

/**
 * Settles the unspaced box of each finished line of a paragraph. The paragraph is read once,
 * so a paragraph of many drawings costs one pass. The result is the height that automatic
 * spacing scales on a line without text, or undefined to keep the font of the drawing's run.
 * `lineWhole` tells whether no float narrows the line.
 */
export function drawingLineSettler(
  pieces: readonly FieldAwarePiece[],
  flow: ParagraphFlowOptions | undefined,
  measurer: TextMeasurer
): (
  line: PendingLine,
  loweredRunHeight: number,
  endsParagraph: boolean,
  lineWhole: () => boolean
) => number | undefined {
  const marked = !!flow?.firstLineMarkerAscent || !!flow?.firstLineMinimumBaseline;
  if (flow?.drawingsSetLineHeight && !marked && holdsOnlyDrawings(pieces))
    return (line) => {
      if (line.drawings.length) takeDrawingHeight(line);
      return undefined;
    };
  if (flow?.leadingWhitespaceSpacesDrawing && !marked) {
    let plainStarts: ReadonlySet<number> | undefined;
    return (line, loweredRunHeight, _endsParagraph, lineWhole) => {
      holdLoweredRunHeight(line, loweredRunHeight);
      const box = leadingWhitespaceBox(line, measurer);
      if (!box) return undefined;
      plainStarts ??= new Set(pieces.filter(isPlainInlineDrawing).map((piece) => piece.start));
      if (!plainStarts.has(line.drawings[0]!.start) || !lineWhole()) return undefined;
      // The drawing stands on the baseline and has no descent of its own, so only the taller of
      // the two natural heights counts.
      line.height = Math.max(line.height, box.height);
      line.baseline = Math.max(line.baseline, box.baseline);
      return box.height;
    };
  }
  const opening =
    flow?.wrappedDrawingSetsLineHeight &&
    !marked &&
    isPlainInlineDrawing(pieces[0]) &&
    opensWithText(pieces[1])
      ? pieces[0]
      : undefined;
  return (line, loweredRunHeight, endsParagraph, lineWhole) => {
    // A break leaves its span on the line that it ends, so only a wrapped line has no span.
    if (
      opening &&
      !endsParagraph &&
      line.spans.length === 0 &&
      line.drawings.length === 1 &&
      line.drawings[0]!.start === opening.start &&
      lineWhole()
    ) {
      takeDrawingHeight(line);
      return 0;
    }
    holdLoweredRunHeight(line, loweredRunHeight);
    return undefined;
  };
}
