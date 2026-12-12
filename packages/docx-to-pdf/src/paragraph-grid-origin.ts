/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type {
  ParagraphFragmentRecord,
  SemanticSpanVisit,
  StoryDrawingHost,
  StyleSpanRecord,
  TableCellFragmentRecord,
  TableFragmentRecord,
} from '@docx-editor.dev/core/layout';
import { PDF_PAINT_GRID_PT, snapToGrid } from './baseline-grid.ts';

type CellEdges = WeakMap<ParagraphFragmentRecord, number | 'leading-half-twip'>;
interface CellGrid {
  readonly edges: CellEdges;
  readonly labelGaps: WeakMap<StyleSpanRecord, number>;
}
const cellGrids = new WeakMap<StoryDrawingHost, CellGrid>();

/**
 * A symbol in its own w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) and a label
 * in the next cell of the w:tr (CT_Row, §17.4.78) are separate text.
 * Only bridge a narrow gap between overlapping lines. A continuation
 * of w:vMerge (CT_VMerge, §17.4.84) has no independent label.
 */
function recordLabelGap(
  gaps: CellGrid['labelGaps'],
  left: TableCellFragmentRecord,
  right: TableCellFragmentRecord
): void {
  if (left.blocks.length !== 1 || left.vMergeContinue || right.vMergeContinue) return;
  const mark = left.blocks[0]!;
  const label = right.blocks[0];
  if (
    mark.kind !== 'paragraph' ||
    mark.marker ||
    mark.lines.length !== 1 ||
    label?.kind !== 'paragraph' ||
    label.marker
  )
    return;
  const spans = mark.lines[0]!.spans;
  const first = label.lines[0]?.spans[0];
  if (
    spans.length !== 1 ||
    !first ||
    first.style.hidden ||
    !/^\S/u.test(first.text) ||
    (first.style.shaping?.level ?? 0) % 2
  )
    return;
  const symbol = spans[0]!;
  if (!/^\p{So}$/u.test(symbol.text) || symbol.fieldAtom || symbol.equation || symbol.noteSeparator)
    return;
  const a = symbol.box;
  const b = first.box;
  const gap = b.x - a.x - a.width;
  if (
    gap > 0 &&
    gap < symbol.style.fontSizePt &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height)
  )
    gaps.set(symbol, gap);
}

/** Only a line with one symbol needs to look for a neighboring cell label. */
export function cellLabelGap(visit: SemanticSpanVisit): number {
  return visit.line.spans.length === 1 && /^\p{So}$/u.test(visit.span.text)
    ? (sharedCellGrid(visit.root.host).labelGaps.get(visit.span) ?? 0)
    : 0;
}

/**
 * ECMA-376 Part 1, 17.3.1.12, w:ind (CT_Ind) offsets text from the
 * available margin. Use w:pgMar (CT_PageMar, 17.6.11) in the first column.
 * In a cell, w:tcMar (CT_TcMar, 17.4.68) or w:tblCellMar (CT_TblCellMar,
 * 17.4.42) sets the inset. Round that origin once and keep the exact indent.
 * A picture or wrap boundary can move the first text away from this position.
 */
function textGridOrigin(visit: SemanticSpanVisit, start: number): number {
  const { paragraph, line } = visit;
  if (visit.story !== 'body' || paragraph.clipToBox) return start;
  if (paragraph.alignment !== 'left' && paragraph.alignment !== 'both') return start;
  const { left, firstLine, hanging } = paragraph.indent;
  const base = visit.storyOrigin.x + paragraph.box.x;
  const extra = hanging > 0 ? -hanging : firstLine;
  const atFirstIndent =
    paragraph.fragmentIndex === 0 &&
    paragraph.lines[0] === line &&
    Math.abs(start - base - extra) < 1e-6;
  return Math.abs(start - base) < 1e-6 || atFirstIndent ? base - left : start;
}

/**
 * Index shared grid edges and symbol labels together, once per story.
 * ECMA-376 Part 1 §17.4.48 w:tblGrid (CT_TblGrid) defines the shared edges.
 * The winning w:tcBorders (CT_TcBorders, §17.4.66) rule can belong to either
 * neighbor. At the first column, the outer rule can put the grid between
 * twips (w:tblBorders, CT_TblBorders, §17.4.38). Keep that case separate
 * from ties on interior edges.
 */
function sharedCellGrid(host: StoryDrawingHost): CellGrid {
  const known = cellGrids.get(host);
  if (known) return known;
  const edges: CellEdges = new WeakMap();
  const labelGaps: CellGrid['labelGaps'] = new WeakMap();
  const tables: TableFragmentRecord[] = host.fragments.filter((block) => block.kind === 'table');
  while (tables.length) {
    const table = tables.pop()!;
    for (const row of table.rows) {
      for (const [index, cell] of row.cells.entries()) {
        const previous = row.cells[index - 1];
        // w:gridSpan (CT_DecimalNumber, ECMA-376 Part 1 §17.4.17)
        // counts every column occupied by the previous cell.
        const adjacent = previous && previous.gridColumn + previous.gridSpan === cell.gridColumn;
        if (adjacent) recordLabelGap(labelGaps, previous, cell);
        const rule = cell.borders?.left ?? (adjacent ? previous.borders?.right : undefined);
        const halfWidthTwips = ((rule?.widthPt ?? 0) / 2) * 20;
        const shared = !row.spacingFrame && Number.isInteger(halfWidthTwips);
        const leadingHalfTwip =
          !row.spacingFrame &&
          cell.gridColumn === 0 &&
          halfWidthTwips - Math.floor(halfWidthTwips) === 0.5;
        for (const block of cell.blocks) {
          if (block.kind === 'table') tables.push(block);
          else if (shared) edges.set(block, cell.box.x);
          else if (leadingHalfTwip) edges.set(block, 'leading-half-twip');
        }
      }
    }
  }
  const grid = { edges, labelGaps };
  cellGrids.set(host, grid);
  return grid;
}

/**
 * Where a justified line's text starts. A right-to-left line can place its trailing
 * whitespace before the text. Use the leftmost text span before that logical tail,
 * keeping a leading inline picture out of the text origin.
 */
function justifiedTextStartX(line: SemanticSpanVisit['line']): number {
  const spans = line.spans;
  if (!spans.some((span) => span.style.shaping?.baseLevel === 1)) return textStartX(line);
  let end = spans.length;
  while (end > 0 && spans[end - 1]!.text.trim() === '') end -= 1;
  if (end === 0 || end === spans.length) return textStartX(line);
  let start = Infinity;
  for (let index = 0; index < end; index += 1) start = Math.min(start, spans[index]!.box.x);
  return start;
}

/**
 * Horizontal shift that puts a line's text origin on the device grid.
 *
 * A text origin rounds to the same 0.24pt grid that baselines sit on, then each glyph
 * advances from there by exact widths. Returning one offset per line, rather
 * than rounding each span, keeps the spacing inside a line exact.
 *
 * For left-aligned and justified text, round the margin before applying an indent.
 * Where the line wraps around a float, round the leftmost text span instead.
 *
 * For a centered or right-aligned line only the paragraph EDGE rounds, and alignment is
 * measured from there without rounding again. The title of
 * `issue-483-firstline-marker.docx` starts at 190.733, off the grid, while the body text of
 * the same document starts at 63.84, on it.
 *
 * Span boxes are relative to the story origin, so the paragraph and line boxes are NOT added:
 * inside a table cell all three carry the same cell offset, and adding them counts it twice.
 */
export function paragraphGridOffsetX(visit: SemanticSpanVisit): number {
  const alignment = visit.paragraph.alignment;
  const textX =
    alignment === 'both'
      ? visit.storyOrigin.x + justifiedTextStartX(visit.line)
      : alignment === 'left'
        ? visit.storyOrigin.x + textStartX(visit.line)
        : visit.storyOrigin.x + visit.paragraph.box.x;
  const origin = textGridOrigin(visit, textX);
  const units = origin / PDF_PAINT_GRID_PT;
  const snapped = snapToGrid(units);
  // ECMA-376 Part 1 §17.4.42 w:tblCellMar (CT_TblCellMar) and §17.4.68
  // w:tcMar (CT_TcMar) place text inward from the cell edge. On a grid-aligned
  // edge, round a fractional half-unit inset toward that edge. Whole-point
  // origins and free text keep the page rule. This affects only PDF painting.
  const fraction = snapped - Math.floor(snapped);
  if (fraction === 0.5 && !Number.isInteger(snapToGrid(origin)) && !visit.textboxDepth) {
    const edge = sharedCellGrid(visit.root.host).edges.get(visit.paragraph);
    if (typeof edge === 'number') {
      const start = visit.storyOrigin.x + edge;
      if (start < origin && Number.isInteger(snapToGrid(start / PDF_PAINT_GRID_PT)))
        return Math.floor(snapped) * PDF_PAINT_GRID_PT - origin;
    }
  }
  // For an outer stroke centered between twips, round the first cell's
  // margin to a whole twip before device rounding. Keep the stroke in place.
  if (
    fraction < 0.5 &&
    visit.story === 'body' &&
    !visit.textboxDepth &&
    !visit.paragraph.clipToBox
  ) {
    const twips = snapToGrid(origin * 20);
    if (
      twips - Math.floor(twips) === 0.5 &&
      sharedCellGrid(visit.root.host).edges.get(visit.paragraph) === 'leading-half-twip'
    ) {
      const margin = Math.round(twips) / 20;
      return Math.round(snapToGrid(margin / PDF_PAINT_GRID_PT)) * PDF_PAINT_GRID_PT - origin;
    }
  }
  return Math.round(snapped) * PDF_PAINT_GRID_PT - origin;
}

/**
 * Where a line's text starts: its leftmost span.
 *
 * `contentX` is the line's content origin, which is a leading inline picture's edge when a
 * picture comes first. A line with no text has only that origin.
 */
function textStartX(line: SemanticSpanVisit['line']): number {
  const known = textStarts.get(line);
  if (known !== undefined) return known;
  let x = Infinity;
  for (const span of line.spans) x = Math.min(x, span.box.x);
  const start = Number.isFinite(x) ? x : line.contentX;
  textStarts.set(line, start);
  return start;
}

const textStarts = new WeakMap<SemanticSpanVisit['line'], number>();
