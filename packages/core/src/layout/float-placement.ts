// Where a floating object's layout box lands, from its resolved position.
//
// A floating object (`wp:anchor`, CT_Anchor, ECMA-376 Part 1, 20.4.2.3) positions the box it
// lays out by: its extent (`wp:extent`, 20.4.2.7), or its turned box (`turned-float-layout.ts`).
// `x` and `y` of the result are the extent's left and top, which paints and turns about its
// centre.
//
// A body object that wraps text (`wp:wrapSquare`, CT_WrapSquare, 20.4.2.17; `wp:wrapTight`,
// CT_WrapTight, 20.4.2.19; `wp:wrapThrough`, CT_WrapThrough, 20.4.2.18; `wp:wrapTopAndBottom`,
// CT_WrapTopBottom, 20.4.2.20) stays inside the sheet across the page: its layout box, with its
// effect extent (`wp:effectExtent`, 20.4.2.6), moves left off the right edge and right off the
// left edge. A box wider than the sheet starts at its left edge. In a table cell that lays its objects out (`layoutInCell`), the cell takes the place of
// the sheet. The vertical position stays as resolved, and an object that does not wrap text,
// or one in a header or footer, keeps its horizontal position.

import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { DrawingAnchorFrameContext } from './drawing-anchor-frame-context.ts';
import { layoutBoxEdge, layoutBoxSize } from './turned-float-layout.ts';

const EMU_PER_POINT = 12_700;

/** The horizontal span a wrapping body object stays in, or null when it may lie anywhere. */
function horizontalBounds(
  projection: DrawingProjection,
  ctx: DrawingAnchorFrameContext
): { readonly left: number; readonly right: number } | null {
  if (ctx.storyKind !== 'body') return null;
  if (projection.wrap === 'inline' || projection.wrap === 'behind' || projection.wrap === 'inFront')
    return null;
  const cell = ctx.cellBox;
  if (ctx.layoutInCell && cell && cell.width > 0) {
    const inTableCell = ctx.inTableCell === true || ctx.wrappingFloatsStayInCell === true;
    return inTableCell ? { left: cell.x, right: cell.x + cell.width } : null;
  }
  if (!ctx.wrappingFloatsStayOnSheet) return null;
  return { left: -ctx.marginLeft, right: ctx.pageWidth - ctx.marginLeft };
}

/** `left`, the layout box's left edge, moved so the box and its effect extent stay in bounds. */
function keptInBounds(
  left: number,
  width: number,
  projection: DrawingProjection,
  bounds: { readonly left: number; readonly right: number } | null
): number {
  if (!bounds) return left;
  const effectLeft = projection.effectExtentEmu.left / EMU_PER_POINT;
  const effectRight = projection.effectExtentEmu.right / EMU_PER_POINT;
  let shifted = left;
  const overRight = shifted + width + effectRight - bounds.right;
  if (overRight > 0) shifted -= overRight;
  const overLeft = bounds.left - (shifted - effectLeft);
  if (overLeft > 0) shifted += overLeft;
  return shifted;
}

/**
 * The extent's left and top for an object whose layout box `horizontal` and `vertical` place
 * (each takes the size of the box it positions), or null when a position cannot resolve.
 * `settleTop` applies the vertical rules that move a placed box, given its top and height.
 */
export function placeFloatLayoutBox(options: {
  readonly projection: DrawingProjection;
  readonly extent: Readonly<{ width: number; height: number }>;
  readonly ctx: DrawingAnchorFrameContext;
  readonly horizontal: (size: number) => number | null;
  readonly horizontalAligned: boolean;
  readonly vertical: (size: number) => number | null;
  readonly verticalAligned: boolean;
  readonly settleTop: (top: number, height: number) => number;
}): { readonly x: number; readonly y: number } | null {
  const { projection, extent } = options;
  const box = layoutBoxSize(projection, extent);
  const x = layoutBoxEdge(options.horizontal, options.horizontalAligned, extent.width, box.width);
  const y = layoutBoxEdge(options.vertical, options.verticalAligned, extent.height, box.height);
  if (x === null || y === null) return null;
  const left = keptInBounds(x, box.width, projection, horizontalBounds(projection, options.ctx));
  const top = options.settleTop(y, box.height);
  // Back to the extent, which paints and turns about its centre.
  return {
    x: left + (box.width - extent.width) / 2,
    y: top + (box.height - extent.height) / 2,
  };
}
