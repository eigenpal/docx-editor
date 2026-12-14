import type { DrawingProjection } from '../store/package/drawing-projection.ts';

const EMU_PER_TWIP = 635;

function wholeTwipsEmu(value: number): number {
  return value - (value % EMU_PER_TWIP);
}

/**
 * An anchored text box uses a horizontal twip grid. A legacy box has its
 * own frame or pen alignment. Inline boxes take their width from the line.
 * ECMA-376 Part 1 §20.4.2.3, wp:anchor (CT_Anchor).
 */
export function hasTextboxWidthGrid(projection: DrawingProjection): boolean {
  const story = projection.textboxStory;
  return (
    !!story &&
    !story.legacyFrame &&
    !story.strokeCentered &&
    !story.strokeInset &&
    projection.kind === 'anchored' &&
    !!projection.position &&
    !projection.anchor?.simplePos
  );
}

/** Keep a sub-twip wp:extent (CT_PositiveSize2D, ECMA-376 Part 1, 20.4.2.7) nonempty. */
export function textboxWidthEmu(projection: DrawingProjection): number {
  const { cx } = projection.extentEmu;
  return hasTextboxWidthGrid(projection) ? wholeTwipsEmu(cx) || cx : cx;
}

/**
 * Measured boxes truncate wp:extent (CT_PositiveSize2D, ECMA-376 Part 1
 * §20.4.2.7) and the signed wp:posOffset (ST_PositionOffset, §20.4.2.12)
 * of wp:positionH (CT_PosH, §20.4.2.10) separately. Keep sub-twip boxes
 * nonempty. Only the derived placement changes.
 */
export function textboxWidthProjection(projection: DrawingProjection): DrawingProjection {
  const { position, extentEmu } = projection;
  if (!position || !hasTextboxWidthGrid(projection)) return projection;
  const cx = textboxWidthEmu(projection);
  const { horizontal } = position;
  const offsetEmu = horizontal.offsetEmu === null ? null : wholeTwipsEmu(horizontal.offsetEmu);
  if (cx === extentEmu.cx && offsetEmu === horizontal.offsetEmu) return projection;
  return Object.freeze({
    ...projection,
    extentEmu: Object.freeze({ ...extentEmu, cx }),
    position: Object.freeze({
      ...position,
      horizontal: Object.freeze({ ...horizontal, offsetEmu }),
    }),
  });
}

/**
 * wps:bodyPr (CT_TextBodyProperties, ECMA-376 Part 1 §20.4.2.22) and
 * a:ln (CT_LineProperties, §20.1.2.2.24) each contribute a rounded inset.
 * Split a centered outline into whole EMUs before rounding its inner half.
 */
export function textboxSideInsetPt(marginEmu: number, strokeEmu: number): number {
  const half = Math.trunc(strokeEmu / 2);
  return (Math.round(marginEmu / EMU_PER_TWIP) + Math.round(half / EMU_PER_TWIP)) / 20;
}
