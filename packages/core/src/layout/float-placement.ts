// Where a floating object's layout box lands, from its resolved position.
//
// A floating object (`wp:anchor`, CT_Anchor, ECMA-376 Part 1, 20.4.2.3) positions the box it
// lays out by: its extent (`wp:extent`, 20.4.2.7), or its turned box (`turned-float-layout.ts`).
// `x` and `y` of the result are the extent's left and top, which paints and turns about its
// centre.

import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { DrawingAnchorFrameContext } from './drawing-anchor-frame-context.ts';
import { layoutBoxEdge, layoutBoxSize } from './turned-float-layout.ts';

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
  const top = options.settleTop(y, box.height);
  // Back to the extent, which paints and turns about its centre.
  return {
    x: x + (box.width - extent.width) / 2,
    y: top + (box.height - extent.height) / 2,
  };
}
