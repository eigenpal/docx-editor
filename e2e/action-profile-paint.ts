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
  return { text, caret };
}
