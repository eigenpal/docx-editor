// Run in the browser. The generated inputs keep each measured paragraph in
// the viewport. A model or layout answer alone cannot prove it was painted.
export function paintProbe(observeOpening: boolean) {
  function visible(element: HTMLElement, box = element.getBoundingClientRect()) {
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
  // Check that an opening overlay does not cover the sample.
  function exposed(element: HTMLElement) {
    if (!visible(element)) return false;
    const box = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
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
  // The generated markers use at most six ASCII characters. A visible span
  // can contain hidden text. Check each glyph's parent and its actual box.
  function glyphBox(node: HTMLElement, end: number) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let child = walker.nextNode(); child; child = walker.nextNode()) {
      const length = child.textContent!.length;
      if (end > length) {
        end -= length;
        continue;
      }
      const range = document.createRange();
      range.setStart(child, end - 1);
      range.setEnd(child, end);
      const box = range.getBoundingClientRect();
      return child.parentElement && visible(child.parentElement, box) ? box : null;
    }
    return null;
  }
  // A pasted ending and the next key can occupy different lines. Walk back
  // only through contiguous spans that contribute characters to the marker.
  function at(id: string, offset: number, marker: string) {
    if (!marker || offset < 0 || (!offset && marker.length !== 1)) return false;
    const cursor = caret();
    if (!cursor) return false;
    const selector = '[data-paragraph-id="' + CSS.escape(id) + '"][data-start]';
    const nodes = document.querySelectorAll<HTMLElement>(selector);
    let next: DOMRect | null = null;
    let remaining = marker.length;
    let limit = offset || 1;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i]!;
      const text = node.textContent ?? '';
      let end = limit - Number(node.dataset.start);
      if (next && end !== text.length) return false;
      if (end <= 0 || end > text.length) continue;
      while (end > 0) {
        if (text[end - 1] !== marker[remaining - 1]) return false;
        const box = glyphBox(node, end);
        if (!box) return false;
        if (next) {
          // The generated text runs left to right. Earlier glyphs must
          // precede this glyph on its line or appear on an earlier line.
          if (box.top >= next.bottom || (box.top >= next.top && box.left >= next.right))
            return false;
        } else if (
          Math.abs(cursor.left - (offset ? box.right : box.left)) > 3 ||
          cursor.top >= box.bottom ||
          cursor.bottom <= box.top
        ) {
          return false;
        }
        if (--remaining === 0) return true;
        next = box;
        end--;
        limit--;
      }
    }
    return false;
  }
  function numbered() {
    const page = document.querySelector<HTMLElement>('.docx-page[data-materialized="true"]');
    const heading = page?.querySelector<HTMLElement>('.docx-paragraph-fragment');
    const title = heading?.querySelector<HTMLElement>('[data-paragraph-id][data-start="0"]');
    if (
      !title?.dataset.paragraphId ||
      !exposed(title) ||
      !text(title.dataset.paragraphId, 'Schedule 1 —', false)
    )
      return false;
    const marker = page?.querySelector<HTMLElement>('.docx-list-marker');
    const paragraph = marker?.closest('.docx-paragraph-fragment');
    const glyph =
      marker?.querySelector<HTMLElement>('[data-docx-marker-text]') ??
      marker?.querySelector<HTMLElement>('span');
    if (
      !glyph ||
      !exposed(glyph) ||
      (glyph.dataset.docxMarkerText ?? glyph.textContent)?.trim() !== '1.'
    )
      return false;
    // The w:lvlText label (CT_LevelText, ECMA-376 Part 1 §17.9.11)
    // can paint through a pseudo-element. An attribute
    // without rendered content must not count as a visible number.
    if (glyph.dataset.docxMarkerText !== undefined) {
      const style = getComputedStyle(glyph, '::before');
      if (
        style.content !== JSON.stringify(glyph.dataset.docxMarkerText) ||
        style.visibility !== 'visible' ||
        style.display === 'none' ||
        style.opacity === '0'
      )
        return false;
    }
    const first = paragraph?.querySelector<HTMLElement>('[data-paragraph-id][data-start="0"]');
    if (!first?.dataset.paragraphId || !exposed(first)) return false;
    const label = glyph.getBoundingClientRect();
    const line = first.getBoundingClientRect();
    return (
      label.top < line.bottom &&
      label.bottom > line.top &&
      text(first.dataset.paragraphId, 'The Supplier shall ensure', false)
    );
  }
  if (observeOpening) {
    performance.setResourceTimingBufferSize(2048);
    const inspect = () => {
      if (!numbered()) {
        requestAnimationFrame(inspect);
        return;
      }
      setTimeout(() => {
        if (numbered()) performance.mark('first-numbered-paragraph');
        else requestAnimationFrame(inspect);
      }, 0);
    };
    requestAnimationFrame(inspect);
  }
  return { text, caret, at, numbered };
}
