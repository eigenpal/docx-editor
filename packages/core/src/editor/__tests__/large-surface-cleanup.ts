import { expect } from 'bun:test';

// Give the renderer a visible page range in the test DOM.
export function testViewport() {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  return scroller;
}

// The editor looks for a scrolling ancestor at attach time.
export function testViewportHost() {
  const scroller = testViewport();
  const container = document.createElement('div');
  scroller.append(container);
  return { scroller, container };
}

// A large fixture still lays out all pages. Keep the paint window
// active so creating every text element cannot silently return.
export function expectWindowedPaint(container: HTMLElement) {
  const sheets = container.querySelectorAll('.docx-page');
  const painted = container.querySelectorAll('.docx-page[data-materialized="true"]');
  expect(painted.length).toBeGreaterThan(0);
  expect(painted.length).toBeLessThan(sheets.length);
}

// Register each release when the fixture acquires its resource. A failed
// mount or initial selection never reaches the test's own using statement.
export function mountTestSurface<T extends object>(
  host: HTMLElement,
  setup: (own: (owner: { destroy(): void }) => void) => T
) {
  using cleanup = new DisposableStack();
  cleanup.defer(() => host.remove());
  host.ownerDocument.body.append(host);
  const fixture = setup((owner) => {
    cleanup.defer(() => owner.destroy());
    cleanup.defer(() => {
      const selection = host.ownerDocument.getSelection();
      if (selection && (host.contains(selection.anchorNode) || host.contains(selection.focusNode)))
        selection.removeAllRanges();
    });
  });
  // Keep the stack in scope until every fixture property has been read.
  const result = { ...fixture, [Symbol.dispose]: () => lifetime.dispose() };
  const lifetime = cleanup.move();
  return result;
}

// These tests run many large editors in the same process. Finish queued
// callbacks after destruction before the next fixture allocates its layout.
export async function collectDisposedSurfaces() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  Bun.gc(true);
}
