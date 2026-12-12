// Editing boundaries of a painted drawing: no caret inside it, and a link to its advance.

import type { InlineDrawingRecord } from '../layout/drawing-layout.ts';

/**
 * A drawing (`w:drawing`, CT_Drawing, ECMA-376 Part 1 17.3.3.9) is one model unit with no
 * text positions inside it. Its painted subtree sits in the editable line, so without this
 * the browser can resolve a caret beside an inline picture into the picture's own boxes, and
 * an input method then composes into a clipped frame that the readback skips. A text box
 * keeps its own attribute: its editing mode makes the box editable while its story is open.
 */
export function markDrawingInert(element: HTMLElement): void {
  if (!element.hasAttribute('contenteditable')) element.setAttribute('contenteditable', 'false');
}

/**
 * Name the inline advance spacer that an absolutely placed drawing paint belongs to, so a
 * composition preview can move the paint when composed text pushes the spacer along.
 */
export function withAdvance(
  box: HTMLElement,
  drawing: InlineDrawingRecord,
  ctx: { readonly unbound?: boolean }
): HTMLElement {
  if (ctx.unbound) {
    // A retained element can carry the names from an earlier bound paint.
    delete box.dataset.docxAdvanceParagraphId;
    delete box.dataset.docxAdvanceStart;
    return box;
  }
  box.dataset.docxAdvanceParagraphId = drawing.paragraphId;
  box.dataset.docxAdvanceStart = String(drawing.start);
  return box;
}
