// A ZOOM WAITS FOR THE INPUT METHOD.
//
// A zoom repaints every page at the new scale without a layout pass. While an input method
// composes, the page is its own: a repaint would replace the text node it writes into. The zoom
// is accepted at once, and its paint lands when the composition ends, keeping the composed text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { mount as mountDetached, putCaret } from './paginated-surface-fixtures.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function mount(body: string): { surface: PaginatedSurface; container: HTMLElement } {
  const opened = mountDetached(body);
  document.body.append(opened.container);
  mounted.push(opened);
  putCaret(opened.surface, 5);
  return opened;
}

function compositionEvent(type: string, data = ''): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

const pagesOf = (container: HTMLElement) => container.querySelector<HTMLElement>('.docx-pages')!;
const pageWidth = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-page-index]')!.style.width;

/** Starts a composition and writes `text` into the caret's text node, as a browser does. */
function composeInto(pages: HTMLElement, text: string): Text {
  pages.dispatchEvent(compositionEvent('compositionstart'));
  const selection = document.getSelection()!;
  const node = selection.focusNode as Text;
  const at = selection.focusOffset;
  pages.dispatchEvent(compositionEvent('compositionupdate', text));
  node.data = node.data.slice(0, at) + text + node.data.slice(at);
  selection.setBaseAndExtent(node, at + text.length, node, at + text.length);
  pages.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: text })
  );
  return node;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('a zoom during a composition', () => {
  test('keeps the composing text node until the composition ends, then repaints', async () => {
    const { surface, container } = mount(
      '<w:p><w:r><w:t xml:space="preserve">Hello world</w:t></w:r></w:p>'
    );
    const pages = pagesOf(container);
    const before = pageWidth(container);
    const node = composeInto(pages, 'かな');

    expect(surface.setScale(1.5)).toBe(true);
    // The input method's node is still on the page, and the page still shows the old scale.
    expect(node.isConnected).toBe(true);
    expect(node.data).toContain('かな');
    expect(pageWidth(container)).toBe(before);

    pages.dispatchEvent(compositionEvent('compositionend', 'かな'));
    await tick();
    surface.flushPendingInput();
    await tick();

    expect(surface.session.bodyText()).toBe('Helloかな world');
    expect(pageWidth(container)).not.toBe(before);
    expect(parseFloat(pageWidth(container))).toBeCloseTo(parseFloat(before) * 1.5, 0);
  });

  test('a zoom outside a composition paints at once', () => {
    const { surface, container } = mount('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>');
    const before = pageWidth(container);
    expect(surface.setScale(2)).toBe(true);
    expect(parseFloat(pageWidth(container))).toBeCloseTo(parseFloat(before) * 2, 0);
  });
});

test('zoom keeps the viewport center in the current host after a move', async () => {
  function scrollHost(container: HTMLElement) {
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    Object.defineProperties(scroller, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 5000 },
      clientWidth: { value: 500 },
      scrollWidth: { value: 3000 },
    });
    scroller.append(container);
    document.body.append(scroller);
    return scroller;
  }
  const { surface, container } = mountDetached('<w:p/><w:sectPr/>');
  const next = document.createElement('div');
  const original = scrollHost(container);
  const current = scrollHost(next);
  try {
    surface.moveTo(next);
    await Promise.resolve();
    original.scrollTop = 100;
    current.scrollTop = 200;
    surface.setScale(2);
    expect(original.scrollTop).toBe(100);
    expect(current.scrollTop).toBe(500);
  } finally {
    surface.destroy();
    original.remove();
    current.remove();
  }
});
