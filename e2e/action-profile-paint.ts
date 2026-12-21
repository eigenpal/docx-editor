// Run in the browser. The generated inputs keep each measured paragraph in
// the viewport. A model or layout answer alone cannot prove it was painted.
export function paintProbe() {
  function visible(element: HTMLElement) {
    const box = element.getBoundingClientRect();
    const clip = element.closest('.docx-editor__scroll-container')?.getBoundingClientRect();
    return !!(
      clip &&
      box.width &&
      box.height &&
      box.right > Math.max(0, clip.left) &&
      box.left < Math.min(innerWidth, clip.right) &&
      box.bottom > Math.max(0, clip.top) &&
      box.top < Math.min(innerHeight, clip.bottom) &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  }
  function text(id: string, expected: string, complete: boolean) {
    const spans = '[data-paragraph-id="' + CSS.escape(id) + '"][data-start]';
    let value = '';
    for (const span of document.querySelectorAll<HTMLElement>(spans)) {
      if (!span.textContent) continue;
      if (!visible(span) || Number(span.dataset.start) !== value.length) return false;
      value += span.textContent;
      if (!complete && value.length >= expected.length) return value.startsWith(expected);
    }
    return value === expected;
  }
  function caret() {
    const element = document.querySelector<HTMLElement>('[data-docx-caret]');
    return element && visible(element) ? element.getBoundingClientRect() : null;
  }
  // These generated paragraphs use left-to-right text. Verify the glyph
  // beside the caret. For a split at offset zero, check its leading edge.
  function at(id: string, offset: number, marker: string) {
    if (!marker || offset < 0 || (!offset && marker.length !== 1)) return false;
    const selector = '[data-paragraph-id="' + CSS.escape(id) + '"][data-start]';
    const nodes = document.querySelectorAll<HTMLElement>(selector);
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!;
      const end = (offset || 1) - Number(node.dataset.start);
      if (end < marker.length || end > (node.textContent?.length ?? 0)) continue;
      if (node.textContent!.slice(end - marker.length, end) !== marker || !visible(node)) continue;
      // The fixture uses left-to-right text. Check the last glyph, even
      // when only the beginning of a long text span is in the viewport.
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let limit = end;
      for (let child = walker.nextNode(); child; child = walker.nextNode()) {
        const length = child.textContent!.length;
        if (limit > length) {
          limit -= length;
          continue;
        }
        if (!child.parentElement || !visible(child.parentElement)) break;
        const range = document.createRange();
        range.setStart(child, limit - 1);
        range.setEnd(child, limit);
        const box = range.getBoundingClientRect();
        const cursor = caret();
        if (
          cursor &&
          box.width &&
          box.height &&
          Math.abs(cursor.left - (offset ? box.right : box.left)) <= 3 &&
          cursor.top < box.bottom &&
          cursor.bottom > box.top
        )
          return true;
        break;
      }
    }
    return false;
  }
  return { text, caret, at };
}
