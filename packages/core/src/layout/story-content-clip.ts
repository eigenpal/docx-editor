// The cut of inline drawings at the content area of a table cell or a text box.
//
// A picture that reaches past its line in a table cell or a text box is cut at the top and the
// bottom of the content area: the box less its margins (`w:tcMar`, CT_TcMar, ECMA-376 Part 1,
// 17.4.68; `wps:bodyPr` insets, CT_TextBodyProperties, 21.1.2.1.1). The area stays where it is
// when `w:vAlign` (CT_VerticalJc, 17.4.83) or the `anchor` of the text box moves the lines, so
// the cut runs after that move. In a table cell of a document whose compatibility mode lays
// turned objects out turned (`w:compatSetting`, 17.15.3.4), a shape, group, or text box is cut
// there too. In other documents a turned one is not cut.

import { clipInlineDrawingRecordToRegion } from './drawing-layout.ts';
import type { InlineDrawingRecord } from './drawing-layout.ts';
import { objectTurnDegrees } from './drawing-object-turn.ts';
import type { BlockFragmentRecord } from './semantic-records.ts';
import { withLines } from './table-row-geometry-reuse.ts';

/** Far past any page, in points: a region with no left or right edge. */
const FAR = 1e5;

/** The area one cell or text box gives its lines, and whether it is a table cell. */
export interface StoryContentArea {
  readonly top: number;
  readonly bottom: number;
  readonly cell: boolean;
}

const isPicture = (drawing: InlineDrawingRecord): boolean =>
  drawing.placeholderGraphicKind === null && !drawing.textArt;

/**
 * The top and bottom that decide whether `drawing` fits its area. An upright text box fits by its
 * extent and effect extent (`wp:effectExtent`, CT_EffectExtent, 20.4.2.6), as a shape without
 * text does: its paint bounds also hold its outline, which a callout's tail takes past them.
 */
function fitSpan(drawing: InlineDrawingRecord): { readonly top: number; readonly bottom: number } {
  const { y, height } = drawing.paintBounds;
  if (!drawing.textboxStory) return { top: y, bottom: y + height };
  const { effectInsets } = drawing.geometry;
  return {
    top: Math.max(y, drawing.y - effectInsets.top),
    bottom: Math.min(y + height, drawing.y + drawing.height + effectInsets.bottom),
  };
}

function cutDrawing(drawing: InlineDrawingRecord, area: StoryContentArea): InlineDrawingRecord {
  const picture = isPicture(drawing);
  if (!picture && !(area.cell && drawing.cutInCell)) return drawing;
  const { geometry } = drawing;
  const span = fitSpan(drawing);
  // The ink of a turned shape reaches past the paint bounds, so it always records how far it may.
  const turned =
    !picture && !!(objectTurnDegrees(drawing) || drawing.textboxStory?.chromeRotationDegrees);
  // An upright drawing is cut only at an edge it passes, so a callout keeps its tail at the other.
  const top = turned || span.top < area.top - 0.001 ? area.top : -FAR;
  const bottom =
    turned || span.bottom > area.bottom + 0.001 ? Math.max(area.top, area.bottom) : FAR;
  if (top === -FAR && bottom === FAR) return drawing;
  const cut = clipInlineDrawingRecordToRegion(drawing, {
    x: -FAR,
    y: top,
    width: 2 * FAR,
    height: bottom - top,
  });
  if (!turned) return cut;
  const extent = geometry.contentBounds;
  const inkRoom = {
    top: Math.max(0, extent.y - area.top),
    bottom: Math.max(0, area.bottom - extent.y - extent.height),
  };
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
