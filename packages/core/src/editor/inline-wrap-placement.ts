import type { BlockFragmentRecord, SemanticLayout } from '../layout/semantic-records.ts';
import type { DrawingPositionInput } from '../store/package/drawing-projection.ts';

const EMU_PER_POINT = 12_700;

/**
 * Where an inline picture goes when a wrap change makes it float: the place it occupies now.
 *
 * The horizontal offset is measured from the left margin and the vertical offset from the top
 * of the picture's paragraph, so the floating picture still moves with its text. Returns null
 * when the picture is not in a top-level body paragraph that starts on its page, such as a
 * picture in a table cell, a header, a text frame, or a paragraph continued from the previous
 * page. The conversion then keeps its default place at the start of the column and paragraph.
 */
export function inlineToFloatingPosition(
  layout: SemanticLayout,
  drawingNodeId: string,
  extentEmu?: Readonly<{ cx: number; cy: number }>
): DrawingPositionInput | null {
  for (const page of layout.pages) {
    const found = findInBody(page.fragments, drawingNodeId, extentEmu);
    if (found !== undefined) return found;
  }
  return null;
}

function findInBody(
  fragments: readonly BlockFragmentRecord[],
  drawingNodeId: string,
  extentEmu: Readonly<{ cx: number; cy: number }> | undefined
): DrawingPositionInput | null | undefined {
  for (const fragment of fragments) {
    if (fragment.kind !== 'paragraph') continue;
    for (const line of fragment.lines) {
      for (const drawing of line.drawings ?? []) {
        if (drawing.drawingNodeId !== drawingNodeId) continue;
        if (fragment.fragmentIndex !== 0 || fragment.positionedFrame || fragment.outOfFlow) {
          return null;
        }
        // An offset (`wp:posOffset`, ECMA-376 Part 1, 20.4.2.12) places the extent, which turns
        // about its centre (`a:xfrm/@rot`, CT_Transform2D, 20.1.7.6). A turned picture's line
        // box is its turned box, so its extent starts where that keeps the same centre.
        const turned = extentEmu && drawing.transform.rotationDegrees % 360 !== 0;
        const left = turned
          ? drawing.x + (drawing.width - extentEmu.cx / EMU_PER_POINT) / 2
          : drawing.x;
        const top = turned
          ? drawing.y + (drawing.height - extentEmu.cy / EMU_PER_POINT) / 2
          : drawing.y;
        const horizontal = Math.round(left * EMU_PER_POINT);
        const vertical = Math.round((top - fragment.box.y) * EMU_PER_POINT);
        if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) return null;
        return Object.freeze({
          mode: 'frame' as const,
          horizontalEmu: horizontal,
          verticalEmu: vertical,
          relativeToH: 'margin' as const,
          relativeToV: 'paragraph' as const,
        });
      }
    }
  }
  return undefined;
}
