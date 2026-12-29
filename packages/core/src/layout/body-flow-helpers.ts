// Small body-flow policies extracted from the story loop.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  anchoredDrawingAtomsInParagraph,
  type DrawingAnchorFrameContext,
} from './drawing-layout.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';
import type { PendingLine } from './paragraph-flow.ts';
import { holdsOnlyPageBreak } from './pending-line.ts';
import { drawingModelOffsetsInParagraph } from './drawing-atom-walk.ts';
import { marginInset } from './page-body-margins.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import {
  contextualParagraphSpacing,
  flowNeighbourBeside,
  type SectionEdges,
} from './contextual-paragraph-spacing.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import {
  drawsParagraphBorders,
  paragraphBorderExtentPt,
  type ParagraphBorders,
} from './paragraph-style.ts';
import type { LayoutBox } from './semantic-records.ts';

/** The page and column facts an anchored drawing or table resolves its frame against. */
export type BodyAnchorFrameBase = Omit<
  DrawingAnchorFrameContext,
  'paragraphBox' | 'anchorLineBox' | 'anchorCharacterX' | 'columnBox' | 'cellBox' | 'layoutInCell'
>;

interface BodyAnchorFrameInput {
  readonly pageNumber: number;
  readonly onPageParityRead: () => void;
  readonly geometry: {
    readonly width: number;
    readonly height: number;
    readonly margin: { readonly left: number; readonly right: number; readonly bottom: number };
    /** The side margins of the sheet a continued section starts on (`hostSheetGeometry`). */
    readonly hostMargin?: { readonly left: number; readonly right: number };
  };
  readonly insets: { readonly top: number; readonly bottom: number; readonly height: number };
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly ownerPartName: string;
  readonly compatibilityMode?: number;
}

/** Build the drawing/table anchor facts for the current body sheet. */
export function bodyAnchorFrameBase(input: BodyAnchorFrameInput): BodyAnchorFrameBase {
  const { geometry, insets } = input;
  return Object.freeze({
    pageNumber: input.pageNumber,
    onPageParityRead: input.onPageParityRead,
    pageWidth: geometry.width,
    pageHeight: geometry.height,
    marginLeft: geometry.margin.left,
    marginRight: geometry.margin.right,
    marginBottom: marginInset(geometry.margin.bottom),
    ...(geometry.hostMargin
      ? {
          horizontalMarginFrame: {
            left: geometry.hostMargin.left - geometry.margin.left,
            width: geometry.width - geometry.hostMargin.left - geometry.hostMargin.right,
          },
        }
      : {}),
    // Effective insets keep page-relative anchors stable when tall furniture moves body text.
    contentInsetTop: insets.top,
    contentInsetBottom: insets.bottom,
    contentWidth: input.contentWidth,
    contentHeight: input.contentHeight,
    contentBandHeight: insets.height,
    ownerPartName: input.ownerPartName,
    storyKind: 'body',
    wrappingFloatsStayOnSheet: true,
    ...(hasCompatibilityRule(input.compatibilityMode, 'columnAlignmentFollowsIndents')
      ? { columnAlignmentFollowsIndents: true }
      : {}),
    ...(hasCompatibilityRule(input.compatibilityMode, 'wrappedAnchorsStayBelowTopMargin')
      ? { wrappedParagraphAnchorsBelowContentTop: true }
      : {}),
    ...(hasCompatibilityRule(input.compatibilityMode, 'wrappedAnchorsEndAtBottomMargin')
      ? { wrappedParagraphAnchorBottom: 'margin' as const }
      : hasCompatibilityRule(input.compatibilityMode, 'wrappedAnchorsEndOnSheet')
        ? { wrappedParagraphAnchorBottom: 'sheet' as const }
        : {}),
  });
}

interface PaintableParagraph {
  readonly paragraph: OoxmlElement;
  readonly listItem?: unknown;
  readonly shading: string | undefined;
  readonly borders: ParagraphBorders;
}

/** Whether a section-mark paragraph contributes no visible sheet content. */
export function paragraphPaintsNothing(
  entry: PaintableParagraph,
  lines: readonly PendingLine[],
  drawingContext: InlineDrawingLayoutContext | undefined
): boolean {
  return entry.shading === undefined && paragraphHoldsNothing(entry, lines, drawingContext);
}

/**
 * Whether a paragraph holds nothing but its mark: no text, list marker, drawing, break, or
 * border rule. Shading is not content: it only fills the box the paragraph occupies.
 */
export function paragraphHoldsNothing(
  entry: PaintableParagraph,
  lines: readonly PendingLine[],
  drawingContext: InlineDrawingLayoutContext | undefined
): boolean {
  if (entry.listItem !== undefined) return false;
  if (drawsParagraphBorders(entry.borders)) return false;
  if (
    drawingContext &&
    anchoredDrawingAtomsInParagraph(entry.paragraph, drawingContext).length > 0
  ) {
    return false;
  }
  return lines.every(
    (line) =>
      line.drawings.length === 0 &&
      !line.pageBreakAfter &&
      !line.columnBreakAfter &&
      line.spans.every((span) => span.text.length === 0)
  );
}

/**
 * Whether the empty paragraph that carries a section mark (`w:sectPr`, ECMA-376 Part 1, 17.6.18)
 * holds nothing. Its paragraph borders (`w:pBdr`, 17.3.1.24) do not count: before a continuous
 * section such a mark takes no height, bordered or not.
 */
export function sectionMarkHoldsNothing(
  entry: PaintableParagraph,
  lines: readonly PendingLine[],
  drawingContext: InlineDrawingLayoutContext | undefined
): boolean {
  return paragraphHoldsNothing({ ...entry, borders: {} }, lines, drawingContext);
}

/** Whether a line holds text or a picture, not just break characters. */
const lineHoldsContent = (line: PendingLine): boolean =>
  line.drawings.length > 0 || line.spans.some((span) => /[^\f\n]/.test(span.text));

/** Whether a line after the opening break holds text, a picture, or a page or column break. */
const lineFollowsBreak = (line: PendingLine): boolean =>
  line.pageBreakAfter === true || line.columnBreakAfter === true || lineHoldsContent(line);

/**
 * Whether a paragraph opens with a page break and has content or another break after it:
 * its first line holds nothing but the break. That line never takes a sheet of its own. It
 * stays at the bottom of the page it starts on, and the break then starts the content on the
 * next sheet.
 *
 * A list marker is not content there: it moves to the first line after the break. Borders,
 * shading, and space before are not either: the break line draws no rule, the space before
 * and the top rule open the text on the next sheet, and shading fills the break line where
 * it would sit. An anchored drawing is content, so those paragraphs keep the ordinary fit
 * rule. So does a paragraph with nothing after the break, and one that anchors floating
 * tables or text frames. With w:splitPgBreakAndParaMark (CT_OnOff, ECMA-376 Part 4
 * §14.8.3.38), layout keeps a lone w:br (CT_Br, Part 1 §17.3.3.1) on the full page:
 * the mark itself starts the next page. Otherwise the lone break needs room for its line.
 * A line that holds only a column break stays even with nothing after it: the break
 * starts the next column, or the next sheet after the last column.
 */
export function opensWithPageBreak(
  entry: PaintableParagraph,
  lines: readonly PendingLine[],
  options: Pick<SemanticLayoutOptions, 'inlineDrawingLayout' | 'styleCascade'>,
  room: number
): boolean {
  const { inlineDrawingLayout: drawingContext, styleCascade } = options;
  const first = lines[0];
  return (
    first !== undefined &&
    first.start === 0 &&
    (holdsOnlyColumnBreak(first) ||
      (holdsOnlyPageBreak(first) &&
        ((lines.length === 1 && first.height <= room + 0.01) ||
          (styleCascade?.pageBreakMarkOnNextPage &&
            lines.length === 2 &&
            lines[1]!.start === lines[1]!.end) ||
          lines.some((line, index) => index > 0 && lineFollowsBreak(line))))) &&
    !(drawingContext && anchoredDrawingAtomsInParagraph(entry.paragraph, drawingContext).length > 0)
  );
}

/**
 * After a leading break (w:br, CT_Br, ECMA-376 Part 1, 17.3.3.1), modern modes omit
 * the gap (w:spacing, CT_Spacing, §17.3.1.33) at the top of a page. Columns (w:cols,
 * CT_Columns, §17.6.4) can start lower in a continuous section (w:type, CT_SectType,
 * §17.6.22). Use the destination column, as a break can also start another page.
 */
export function gapAfterLeadingBreak(
  columnRegionTop: number,
  collapsedBefore: number,
  compatibilityMode: number | undefined
): number {
  return columnRegionTop > 0 ||
    hasCompatibilityRule(compatibilityMode, 'leadingPageBreakTextKeepsSpaceBefore')
    ? collapsedBefore
    : 0;
}

/** Whether a line holds nothing but the column break that ends it. */
export const holdsOnlyColumnBreak = (line: PendingLine): boolean =>
  line.columnBreakAfter === true &&
  line.drawings.length === 0 &&
  line.spans.every((span) => !/[^\n]/.test(span.text));

/**
 * A kept break line's shading fills where the line would sit, below the band that holds it,
 * and stops at the page edge.
 */
export function atKeptBreakY(
  box: LayoutBox,
  kept: { readonly y: number; readonly clip: LayoutBox } | undefined
): LayoutBox {
  if (kept === undefined) return box;
  const height = Math.min(box.height, kept.clip.y + kept.clip.height - kept.y);
  return { ...box, y: kept.y, height: Math.max(height, 0) };
}

/** Whether the paragraph has a drawing at a model offset from `range.start` up to `range.end`. */
export function holdsDrawingIn(
  paragraph: OoxmlElement,
  range: { readonly start: number; readonly end: number }
): boolean {
  for (const offset of drawingModelOffsetsInParagraph(paragraph).values())
    if (offset >= range.start && offset < range.end) return true;
  return false;
}

/**
 * The space after that a plain paragraph applies (`w:spacing`, CT_Spacing, ECMA-376 Part 1,
 * §17.3.1.33), without the part `w:contextualSpacing` (CT_OnOff, §17.3.1.9) drops. A list item
 * and a bordered paragraph return 0: page fit keeps its rule of the line height for them.
 */
export function plainSpaceAfter(
  prepared: readonly PreparedBlock[],
  index: number,
  styles: StyleCascadeTable | undefined,
  edges: SectionEdges | undefined
): number {
  const entry = prepared[index];
  if (entry?.kind !== 'paragraph' || entry.listItem) return 0;
  if (drawsParagraphBorders(entry.borders)) return 0;
  return contextualParagraphSpacing(
    entry.spacing,
    entry.contextualSpacing,
    entry.styleId,
    flowNeighbourBeside(prepared, index, -1, styles, edges),
    flowNeighbourBeside(prepared, index, 1, styles, edges)
  ).after;
}

/**
 * The authored space and top border above a paragraph's first line. The space before collapses
 * into the space after of the block above unless the document adds the two (`sumAdjacent`).
 */
export function openingAbove(
  paragraph: {
    readonly spacing?: { readonly before: number };
    readonly borders?: ParagraphBorders;
  },
  above: { readonly kind: string; readonly spacing?: { readonly after: number } } | undefined,
  sumAdjacent: boolean | undefined
): number {
  const after = above?.kind === 'paragraph' ? (above.spacing?.after ?? 0) : 0;
  const before = paragraph.spacing?.before ?? 0;
  const lead = sumAdjacent ? before : Math.max(before, after) - after;
  return lead + paragraphBorderExtentPt(paragraph.borders?.top);
}
