// WEBKIT COMPOSITION `beforeinput` MUST NOT BE PREVENTED.
//
// Chromium only dispatches non-cancelable `insertCompositionText` during an IME commit, so an
// early `event.preventDefault()` was silently ignored there. WebKit (macOS Safari / WKWebView)
// commits CJK IME input via `deleteCompositionText` (`cancelable: false`) followed by
// `insertFromComposition` (`cancelable: true`). Preventing `insertFromComposition` aborts the
// browser's commit write into the painted DOM, leaving `compositionend` with no diff to read
// back and silently dropping the composed text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { mount as mountDetached, putCaret } from './paginated-surface-fixtures.ts';

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function mount(body: string, caret: number): { surface: PaginatedSurface; pages: HTMLElement } {
  const opened = mountDetached(body);
  document.body.append(opened.container);
  mounted.push(opened);
  putCaret(opened.surface, caret);
  return { surface: opened.surface, pages: opened.container.querySelector('.docx-pages')! };
}

function dispatchBeforeInput(
  pages: HTMLElement,
  init: { inputType: string; data?: string | null; cancelable?: boolean; isComposing?: boolean }
): InputEvent {
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: init.cancelable ?? true,
    inputType: init.inputType,
    data: init.data ?? null,
  });
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { value: init.isComposing, configurable: true });
  }
  pages.dispatchEvent(event);
  return event;
}

describe('composition beforeinput events', () => {
  test('cancelable insertFromComposition during composition is not defaultPrevented', () => {
    const { surface, pages } = mount(paragraph('hello'), 5);
    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    const del = dispatchBeforeInput(pages, {
      inputType: 'deleteCompositionText',
      cancelable: false,
      isComposing: true,
    });
    const commit = dispatchBeforeInput(pages, {
      inputType: 'insertFromComposition',
      data: '你好',
      cancelable: true,
      isComposing: true,
    });

    expect(del.defaultPrevented).toBe(false);
    expect(commit.defaultPrevented).toBe(false);
    expect(paragraphTextOf(surface.session.part(), surface.session.paragraphIds()[0]!)).toBe(
      'hello'
    );
  });

  for (const inputType of [
    'insertCompositionText',
    'deleteCompositionText',
    'insertFromComposition',
    'deleteByComposition',
  ] as const) {
    test(`cancelable ${inputType} is not defaultPrevented even without hooks.isComposing()`, () => {
      const { pages } = mount(paragraph('hello'), 5);
      const event = dispatchBeforeInput(pages, {
        inputType,
        data: '中',
        cancelable: true,
        isComposing: false,
      });
      expect(event.defaultPrevented).toBe(false);
    });
  }

  test('non-composition beforeinput is still defaultPrevented', () => {
    const { surface, pages } = mount(paragraph('hello'), 5);

    const typed = dispatchBeforeInput(pages, {
      inputType: 'insertText',
      data: '!',
      cancelable: true,
      isComposing: false,
    });
    const unknown = dispatchBeforeInput(pages, {
      inputType: 'formatBold',
      cancelable: true,
      isComposing: false,
    });

    surface.flushPendingInput();
    expect(typed.defaultPrevented).toBe(true);
    expect(unknown.defaultPrevented).toBe(true);
    expect(paragraphTextOf(surface.session.part(), surface.session.paragraphIds()[0]!)).toBe(
      'hello!'
    );
  });
});
