/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type {
  ParagraphFragmentRecord,
  SemanticSpanVisit,
  StoryDrawingHost,
  TableFragmentRecord,
} from '@docx-editor.dev/core/layout';
import { PDF_PAINT_GRID_PT, snapToGrid } from './baseline-grid.ts';

type CellEdges = WeakMap<ParagraphFragmentRecord, number>;
const cellEdges = new WeakMap<StoryDrawingHost, CellEdges>();
const bodyParagraphs = new WeakMap<StoryDrawingHost, WeakSet<ParagraphFragmentRecord>>();

/** A cell with zero padding can start at the margin too. Index direct children once per page. */
function inBody(host: StoryDrawingHost, paragraph: ParagraphFragmentRecord): boolean {
  let paragraphs = bodyParagraphs.get(host);
  if (!paragraphs) {
    paragraphs = new WeakSet();
    for (const block of host.fragments) if (block.kind === 'paragraph') paragraphs.add(block);
    bodyParagraphs.set(host, paragraphs);
  }
  return paragraphs.has(paragraph);
}

/**
 * ECMA-376 Part 1, 17.6.11 and 17.3.1.12, w:pgMar (CT_PageMar)
 * and w:ind (CT_Ind). Body text keeps its indent from the rounded margin.
 * A 64 pt margin and an 8 pt indent place the text at 64.08 + 8 pt.
 * A frame, column, picture, or wrap boundary can supply a different origin.
 */
function startsAtBodyIndent(visit: SemanticSpanVisit, origin: number): boolean {
  const { paragraph, line } = visit;
  if (visit.story !== 'body' || paragraph.clipToBox) return false;
  if (paragraph.alignment !== 'left' && paragraph.alignment !== 'both') return false;
  const { left, firstLine, hanging } = paragraph.indent;
  const offset = origin - visit.storyOrigin.x;
  if (Math.abs(offset) < 1e-6 || Math.abs(paragraph.box.x - left) > 1e-6) return false;
  const first = paragraph.fragmentIndex === 0 && paragraph.lines[0] === line;
  const extra = hanging > 0 ? -hanging : firstLine;
  if (Math.abs(offset - left) > 1e-6 && !(first && Math.abs(offset - left - extra) < 1e-6))
    return false;
  return inBody(visit.root.host, paragraph);
}

/**
 * Index shared grid edges once, only for stories with an exact half-unit tie.
 * ECMA-376 Part 1 §17.4.48 w:tblGrid (CT_TblGrid) defines the shared edges.
 * The winning w:tcBorders (CT_TcBorders, §17.4.66) rule can belong to either
 * neighbor. A stroke whose inner edge falls between twips keeps page rounding.
 */
function sharedCellEdges(host: StoryDrawingHost): CellEdges {
  const known = cellEdges.get(host);
  if (known) return known;
  const edges: CellEdges = new WeakMap();
  const tables: TableFragmentRecord[] = host.fragments.filter((block) => block.kind === 'table');
  while (tables.length) {
    const table = tables.pop()!;
    for (const row of table.rows) {
      for (const [index, cell] of row.cells.entries()) {
        const previous = row.cells[index - 1];
        const adjacent = previous && previous.gridColumn + previous.gridSpan === cell.gridColumn;
        const rule = cell.borders?.left ?? (adjacent ? previous.borders?.right : undefined);
        const halfWidthTwips = ((rule?.widthPt ?? 0) / 2) * 20;
        const shared = !row.spacingFrame && Number.isInteger(halfWidthTwips);
        for (const block of cell.blocks) {
          if (block.kind === 'table') tables.push(block);
          else if (shared) edges.set(block, cell.box.x);
        }
      }
    }
  }
  cellEdges.set(host, edges);
  return edges;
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
 * WHICH origin rounds depends on alignment. For a left-aligned or justified line it is
 * the margin for an ordinary body indent. Where text wraps around a float it is
 * the leftmost span, which includes the exclusion. On page 5 of
 * `float-wrap-comprehensive-test.docx` those lines start at exact half units — 381.00, 177.00
 * and 171.00 — and they paint at 381.12, 177.12 and 171.12. One at 103.50 rounds the
 * other way to 103.44.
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
  const origin =
    alignment === 'both'
      ? visit.storyOrigin.x + justifiedTextStartX(visit.line)
      : alignment === 'left'
        ? visit.storyOrigin.x + textStartX(visit.line)
        : visit.storyOrigin.x + visit.paragraph.box.x;
  if (startsAtBodyIndent(visit, origin)) {
    const margin = visit.storyOrigin.x;
    return Math.round(snapToGrid(margin / PDF_PAINT_GRID_PT)) * PDF_PAINT_GRID_PT - margin;
  }
  const units = origin / PDF_PAINT_GRID_PT;
  const snapped = snapToGrid(units);
  // ECMA-376 Part 1 §17.4.42 w:tblCellMar (CT_TblCellMar) and §17.4.68
  // w:tcMar (CT_TcMar) place text inward from the cell edge. On a grid-aligned
  // edge, round a fractional half-unit inset toward that edge. Whole-point
  // origins and free text keep the page rule. This affects only PDF painting.
  if (
    snapped - Math.floor(snapped) === 0.5 &&
    !Number.isInteger(snapToGrid(origin)) &&
    !visit.textboxDepth
  ) {
    const edge = sharedCellEdges(visit.root.host).get(visit.paragraph);
    if (edge !== undefined) {
      const start = visit.storyOrigin.x + edge;
      if (start < origin && Number.isInteger(snapToGrid(start / PDF_PAINT_GRID_PT)))
        return Math.floor(snapped) * PDF_PAINT_GRID_PT - origin;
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
