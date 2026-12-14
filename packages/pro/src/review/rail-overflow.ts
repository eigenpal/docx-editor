/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

export function reviewSpacerHeight(scroller: HTMLElement): number {
  const height = Number(scroller.getAttribute('data-review-overflow'));
  return Number.isFinite(height) && height > 0 ? height : 0;
}

/**
 * When a comment (comment, CT_Comment, ECMA-376 Part 1, 17.13.4.2) near
 * the top opens, preceding cards can extend above the first page. The same
 * happens when typing a suggestion (ins, CT_RunTrackChange, 17.13.5.18).
 * Give those cards scroll space without moving the reader's line.
 */
export function createRailOverflow() {
  let column: HTMLElement | null = null;
  let owner: HTMLElement | null = null;
  let spacer: HTMLElement | null = null;
  let height = 0;
  const apply = (next: number, bottom: number) => {
    // Measure BEFORE reducing the height of the column. Otherwise the browser
    // clips scrollTop when the last cards move up, losing the reader's place.
    const top = owner && next !== height ? owner.scrollTop : null;
    if (bottom > 0) column?.style.setProperty('--docx-review-bottom', bottom + 'px');
    else column?.style.removeProperty('--docx-review-bottom');
    if (owner && top !== null) {
      // When the reader scrolls all the way up, keep the first card visible
      // while the newly mounted cards report their actual heights.
      const scroll = height > 0 && top <= 0 ? 0 : Math.max(0, top + next - height);
      if (next) {
        // A custom property on the scroller invalidates styles on every page.
        // Only resize the spacer and rail. Report the new height to the rail's
        // mutation observer before the browser delivers resize notifications.
        if (!spacer) {
          spacer = owner.ownerDocument.createElement('div');
          spacer.className = 'docx-review__spacer';
          spacer.setAttribute('aria-hidden', 'true');
          owner.append(spacer);
        }
        spacer.style.height = next + 'px';
        owner.setAttribute('data-review-overflow', String(next));
        column?.style.setProperty('--docx-review-scroll-floor', Math.max(next, scroll) + 'px');
      } else {
        spacer?.remove();
        spacer = null;
        column?.style.removeProperty('--docx-review-scroll-floor');
        owner.removeAttribute('data-review-overflow');
      }
      owner.scrollTop = scroll;
      height = next;
    }
  };
  const dispose = () => {
    apply(0, 0);
    column = null;
    owner = null;
  };
  return {
    dispose,
    update(rail: HTMLElement | null, pixels: number, bottom: number) {
      if (!rail) return dispose();
      const scroller = rail.offsetParent as HTMLElement | null;
      const parent = scroller?.classList.contains('docx-editor__scroll-container')
        ? scroller
        : null;
      if (column !== rail || parent !== owner) dispose();
      column = rail;
      owner = parent;
      apply(Math.ceil(pixels), bottom);
    },
  };
}
