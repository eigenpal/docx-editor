// The cut of inline drawings at the content area of a table cell or a text box.
//
// A picture that reaches past its line in a table cell or a text box is cut at the top and the
// bottom of the content area: the box less its margins (`w:tcMar`, CT_TcMar, ECMA-376 Part 1,
// 17.4.68; `wps:bodyPr` insets, CT_TextBodyProperties, 21.1.2.1.1). The area stays where it is
// when `w:vAlign` (CT_VerticalJc, 17.4.83) or the `anchor` of the text box moves the lines, so
// the cut runs after that move.
//
// In a table cell of a document whose compatibility mode lays turned objects out turned
// (`w:compatSetting`, 17.15.3.4), all that a shape, group, or text box paints is cut there too,
// its outline and the tail of a callout included. In other documents a turned one is not cut, and
// an upright one is cut only where its extent passes the area. Text art and an upright legacy VML
// shape do not take this cut (`inlineRoomFields`).

import { clipInlineDrawingRecordToRegion } from './drawing-layout.ts';
import type { InlineDrawingRecord } from './drawing-layout.ts';
import type { BlockFragmentRecord } from './semantic-records.ts';
import { withLines } from './table-row-geometry-reuse.ts';

/** Far past any page, in points: a region with no left or right edge. */
const FAR = 1e5;
/** Layout noise, in points. */
const EPSILON = 0.001;

/** The area one cell or text box gives its lines, and whether it is a table cell. */
export interface StoryContentArea {
  readonly top: number;
  readonly bottom: number;
  readonly cell: boolean;
}

const isPicture = (drawing: InlineDrawingRecord): boolean =>
  drawing.placeholderGraphicKind === null && !drawing.textArt;

/**
 * `drawing` cut at each edge of `area` that its extent passes. The effect extent
 * (`wp:effectExtent`, CT_EffectExtent, 20.4.2.6) counts where it adds to the extent.
 */
function cutAtPassedEdges(
  drawing: InlineDrawingRecord,
  area: StoryContentArea
): InlineDrawingRecord {
  const { top, bottom } = drawing.geometry.effectInsets;
  const passesTop = drawing.y - Math.max(0, top) < area.top - EPSILON;
  const end = drawing.y + drawing.height + Math.max(0, bottom);
  const passesBottom = end > area.bottom + EPSILON;
  if (!passesTop && !passesBottom) return drawing;
  return cutBetween(drawing, passesTop ? area.top : -FAR, passesBottom ? area.bottom : FAR);
}

function cutBetween(drawing: InlineDrawingRecord, top: number, bottom: number) {
  const height = Math.max(0, bottom - top);
  return clipInlineDrawingRecordToRegion(drawing, { x: -FAR, y: top, width: 2 * FAR, height });
}

function cutDrawing(drawing: InlineDrawingRecord, area: StoryContentArea): InlineDrawingRecord {
  const { y, height } = drawing.paintBounds;
  const inside = y >= area.top - EPSILON && y + height <= area.bottom + EPSILON;
  if (isPicture(drawing)) return inside ? drawing : cutBetween(drawing, area.top, area.bottom);
  if (!area.cell || !drawing.cutInCell) return drawing;
  if (drawing.cutInCell === 'extent') return cutAtPassedEdges(drawing, area);
  // The ink reaches past the paint bounds, so the record holds how far past the extent it may.
  const { contentBounds: extent, inkRoom: known } = drawing.geometry;
  const inkRoom = {
    top: Math.max(0, extent.y - area.top),
    bottom: Math.max(0, area.bottom - extent.y - extent.height),
  };
  // A drawing that an earlier pass cut to this area keeps its record.
  if (
    inside &&
    known &&
    Math.abs(known.top - inkRoom.top) < EPSILON &&
    Math.abs(known.bottom - inkRoom.bottom) < EPSILON
  )
    return drawing;
  const cut = cutBetween(drawing, area.top, area.bottom);
  return { ...cut, geometry: { ...cut.geometry, inkRoom } };
}

/** Whether a paragraph of `blocks` holds an inline drawing, outside any nested table. */
export function holdsLineDrawing(blocks: readonly BlockFragmentRecord[]): boolean {
  return blocks.some(
    (block) => block.kind === 'paragraph' && block.lines.some((line) => line.drawings)
  );
}

/**
 * `blocks` with the inline drawings of their paragraphs cut to `area`. A nested table cuts the
 * drawings of its own cells. Blocks without a cut drawing keep their identity, and so does the
 * list when nothing changed.
 */
export function cutDrawingsToContent(
  blocks: readonly BlockFragmentRecord[],
  area: StoryContentArea
): readonly BlockFragmentRecord[] {
  let changed = false;
  const result = blocks.map((block) => {
    if (block.kind !== 'paragraph') return block;
    let cutBlock = false;
    const lines = block.lines.map((line) => {
      if (!line.drawings) return line;
      const drawings = line.drawings.map((drawing) => cutDrawing(drawing, area));
      if (drawings.every((drawing, index) => drawing === line.drawings![index])) return line;
      cutBlock = true;
      return { ...line, drawings };
    });
    if (!cutBlock) return block;
    changed = true;
    return withLines(block, lines);
  });
  return changed ? result : blocks;
}

/** How far the inline pictures of `blocks` show above their origin, in points; 0 when none do. */
export function drawingRise(blocks: readonly BlockFragmentRecord[]): number {
  let rise = 0;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    for (const line of block.lines)
      for (const drawing of line.drawings ?? [])
        if (isPicture(drawing)) rise = Math.max(rise, -drawing.paintBounds.y);
  }
  return rise;
}
