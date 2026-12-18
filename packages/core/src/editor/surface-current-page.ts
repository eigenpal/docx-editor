// The page the caret or the viewport is on, for the surface's `currentPage` read.
//
// A caret read outside a published read finishes buffered typing and any pending layout pass, so it
// describes the current revision. Inside `readPublished` (the editor snapshot), the pending pass
// stays for its own task and the read answers from the last finished layout. When that layout
// does not hold the caret yet (the caret is in content the change added), it keeps the last page
// it answered, so the snapshot's page does not jump to 1 until the pass publishes.

/** What the current-page read needs from the surface. */
export interface CurrentPageHost {
  /** Land buffered typing and, outside a published read, run any pending layout pass. */
  flushInputAndLayout(): void;
  /** Whether a committed change still waits for its layout pass after the flush. */
  layoutPending(): boolean;
  /** The one-based page at the centre of the mounted viewport, or null without one. */
  viewportPage(): number | null;
  /** The zero-based page of the open header or footer, or null when none is open. */
  furniturePageIndex(): number | null;
  /** The zero-based page of the caret in the published layout, or null when it is not there. */
  caretPageIndex(): number | null;
}

/** Create the surface's `currentPage(mode)` read. */
export function createCurrentPageRead(
  host: CurrentPageHost
): (mode?: 'viewport' | 'caret') => number {
  let lastCaretPage = 1;
  return (mode = 'caret') => {
    // Scroll events ask for the visible sheet. Read it before flushing:
    // finishing a pending edit can move the sheet and block the scroll.
    if (mode === 'viewport') {
      const page = host.viewportPage();
      if (page !== null) return page;
    }
    host.flushInputAndLayout();
    const furniture = host.furniturePageIndex();
    if (furniture !== null) return furniture + 1;
    const caret = host.caretPageIndex();
    if (caret !== null) return (lastCaretPage = caret + 1);
    return host.layoutPending() ? lastCaretPage : 1;
  };
}
