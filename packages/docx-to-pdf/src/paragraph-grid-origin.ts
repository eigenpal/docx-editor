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
  readonly framed: WeakSet<ParagraphFragmentRecord>;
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
  const framed = new WeakSet<ParagraphFragmentRecord>();
  const labelGaps: CellGrid['labelGaps'] = new WeakMap();
  const tables: TableFragmentRecord[] = host.fragments.filter((block) => block.kind === 'table');
  while (tables.length) {
    const table = tables.pop()!;
    const inFrame = table.positioned && table.floatingWrap?.float.fromTextFrame;
    // A wide opening stroke (w:tcBorders, CT_TcBorders, ECMA-376 Part 1,
    // 17.4.66) can set the leading edge of w:tblGrid (CT_TblGrid, 17.4.48).
    // Keep its half-twip rounding for narrower strokes on that same edge.
    const opening = table.rows[0];
    const first = opening?.spacingFrame ? undefined : opening?.cells[0];
    const openingHalfTwips = ((first?.borders?.left?.widthPt ?? 0) / 2) * 20;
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
          (halfWidthTwips % 1 === 0.5 ||
            (openingHalfTwips % 1 === 0.5 &&
              halfWidthTwips > 0 &&
              halfWidthTwips < openingHalfTwips &&
              first?.gridColumn === 0 &&
              Math.abs(first.box.x - cell.box.x) < 0.001));
        for (const block of cell.blocks) {
          if (block.kind === 'table') {
            tables.push(block);
            continue;
          }
          if (inFrame) framed.add(block);
          if (leadingHalfTwip) edges.set(block, 'leading-half-twip');
          else if (shared) edges.set(block, cell.box.x);
        }
      }
    }
  }
  const grid = { edges, labelGaps, framed };
  cellGrids.set(host, grid);
  return grid;
}

/**
 * For w:framePr (CT_FramePr, ECMA-376 Part 1, 17.3.1.11), alignment
 * overrides the x or y offset (ST_SignedTwipsMeasure, 17.18.81).
 * For PDF text only, count positive offsets from one twip before rounding.
 * Text-relative Y starts at zero. Keep frame edges and wrapping unchanged.
 */
export function frameGridInset(visit: SemanticSpanVisit, axis: 'x' | 'y'): number {
  if (visit.story !== 'body' || visit.textboxDepth) return 0;
  const { paragraph } = visit;
  const frame = paragraph.props.find((prop) => prop.localName === 'framePr')?.attributes;
  if (!frame || !(Number(frame[axis]) > 0) || frame[axis + 'Align'] !== undefined) return 0;
  if (axis === 'y' && (frame.vAnchor ?? 'text') === 'text') return 0;
  return paragraph.positionedFrame || sharedCellGrid(visit.root.host).framed.has(paragraph)
    ? 1 / 20
    : 0;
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
 * measured from there without rounding again.
 *
 * Span boxes are relative to the story origin, so the paragraph and line boxes are NOT added:
 * inside a table cell all three carry the same cell offset, and adding them counts it twice.
 */
export function paragraphGridOffsetX(visit: SemanticSpanVisit): number {
  const alignment = visit.paragraph.alignment;
  const textX =
    visit.storyOrigin.x +
    (alignment === 'both' || alignment === 'left'
      ? textStartX(visit.line, alignment === 'both')
      : visit.paragraph.box.x);
  const origin = textGridOrigin(visit, textX);
  const units = (origin - frameGridInset(visit, 'x')) / PDF_PAINT_GRID_PT;
  const snapped = snapToGrid(units);
  const fraction = snapped - Math.floor(snapped);
  // wp:positionH (CT_PosH, ECMA-376 Part 1, 20.4.2.10) locates the anchor.
  // At a device tie, measured text box origins favor the nearest whole point.
  // A whole-point origin keeps the ordinary forward rounding.
  if (fraction === 0.5 && visit.textboxOwner?.kind === 'anchoredDrawing') {
    const point = snapToGrid(origin);
    const part = point - Math.floor(point);
    if (part > 0 && part < 0.5) return Math.floor(snapped) * PDF_PAINT_GRID_PT - origin;
  }
  // ECMA-376 Part 1 §17.4.42 w:tblCellMar (CT_TblCellMar) and §17.4.68
  // w:tcMar (CT_TcMar) place text inward from the cell edge. On a grid-aligned
  // edge, round a fractional half-unit inset toward that edge. Whole-point
  // origins and free text keep the page rule. This affects only PDF painting.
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

const textStarts = new WeakMap<SemanticSpanVisit['line'], number>();
const justifiedStarts = new WeakMap<SemanticSpanVisit['line'], number>();

/**
 * Cache each immutable line's origin across its paint visits. The leftmost
 * text span excludes a leading picture. An empty line keeps its content origin.
 * On justified lines (w:jc, CT_Jc, ECMA-376 Part 1 §17.3.1.13), w:bidi
 * (CT_OnOff, §17.3.1.6) can place trailing spaces left of the text.
 */
function textStartX(line: SemanticSpanVisit['line'], justified: boolean): number {
  const starts = justified ? justifiedStarts : textStarts;
  const known = starts.get(line);
  if (known !== undefined) return known;
  const { spans } = line;
  let end = spans.length;
  if (justified && spans.some((span) => span.style.shaping?.baseLevel === 1)) {
    while (end > 0 && spans[end - 1]!.text.trim() === '') end--;
    if (end === 0) end = spans.length;
  }
  let x = Infinity;
  for (let i = 0; i < end; i++) x = Math.min(x, spans[i]!.box.x);
  const start = Number.isFinite(x) ? x : line.contentX;
  starts.set(line, start);
  return start;
}
