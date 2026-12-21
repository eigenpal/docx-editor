// Box placement and accessibility shared by the drawing painters.

import type { AnchoredDrawingRecord, InlineDrawingRecord } from '../layout/drawing-layout.ts';
import type { LayoutBox } from '../layout/semantic-records.ts';

export function applyAccessibility(
  element: HTMLElement,
  drawing: InlineDrawingRecord | AnchoredDrawingRecord,
  interactive: boolean
): void {
  const { accessibility } = drawing;
  if (accessibility.hidden) return;
  element.setAttribute('role', interactive ? 'link' : 'img');
  if (accessibility.label) {
    element.setAttribute('aria-label', accessibility.label);
  } else if (!interactive) {
    element.setAttribute('aria-hidden', 'true');
  }
}

export function positionedBox(
  element: HTMLElement,
  box: LayoutBox,
  scale: number,
  origin?: LayoutBox
): void {
  const ox = origin?.x ?? 0;
  const oy = origin?.y ?? 0;
  element.style.position = 'absolute';
  element.style.left = `${(box.x - ox) * scale}px`;
  element.style.top = `${(box.y - oy) * scale}px`;
  element.style.width = `${box.width * scale}px`;
  element.style.height = `${box.height * scale}px`;
  element.style.boxSizing = 'border-box';
  element.style.overflow = 'hidden';
  element.style.pointerEvents = 'auto';
}

/**
 * Keep wp:inline (CT_Inline, ECMA-376 Part 1 §20.4.2.8) in its line's coordinates.
 * The composition preview reads its offsetWidth beside the inline advance.
 * Start the text box (txbx, CT_TextboxInfo, §20.4.2.37) inside it at page scale.
 * This preserves native pixel rounding for the frame, w:tblBorders (CT_TblBorders,
 * §17.4.38) and w:tcBorders (CT_TcBorders, §17.4.66). Each paragraph in the
 * box handles its own minimum font size.
 */
export function positionStoryBox(
  outer: HTMLElement,
  box: LayoutBox,
  ctx: { readonly scale: number; readonly screenPixel?: number },
  origin?: LayoutBox
): { host: HTMLElement; scale: number } {
  positionedBox(outer, box, ctx.scale, origin);
  const factor = ctx.screenPixel ?? 1;
  if (factor === 1) return { host: outer, scale: ctx.scale };
  const scale = ctx.scale / factor;
  const host = outer.ownerDocument.createElement('div');
  positionedBox(host, box, scale, box);
  host.style.overflow = 'visible';
  host.style.pointerEvents = 'inherit';
  host.style.transformOrigin = '0 0';
  host.style.transform = `scale(${factor})`;
  host.style.setProperty('--docx-screen-pixel', 'initial');
  host.style.setProperty('--docx-paint-factor', '1');
  outer.append(host);
  return { host, scale };
}
