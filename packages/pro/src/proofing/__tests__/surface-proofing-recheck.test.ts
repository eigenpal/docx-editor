/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, describe, expect, test } from 'bun:test';
import { bindProofingRecheck, isWebKit } from '../surface-proofing-recheck.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pages with one paragraph fragment of two spans, focused, caret at the end of the second. */
function mountPages() {
  const pages = document.createElement('div');
  pages.className = 'docx-pages';
  pages.contentEditable = 'true';
  pages.spellcheck = true;
  pages.tabIndex = 0;
  const fragment = document.createElement('div');
  fragment.className = 'docx-paragraph-fragment';
  fragment.dataset.paragraphId = 'p1';
  for (const [start, text] of [
    [0, 'I will '],
    [7, 'recieve'],
  ] as const) {
    const span = document.createElement('span');
    span.dataset.paragraphId = 'p1';
    span.dataset.start = String(start);
    span.dataset.end = String(start + text.length);
    span.textContent = text;
    fragment.append(span);
  }
  pages.append(fragment);
  document.body.append(pages);
  pages.focus();
  const last = fragment.lastChild!.firstChild!;
  document.getSelection()!.collapse(last, 7);
  const calls: string[] = [];
  let composing = false;
  const lane = bindProofingRecheck({
    pages,
    mirrorSelection: () => {
      calls.push('mirror');
      document.getSelection()!.collapse(last, 7);
    },
    holdSelection: (hold: boolean) => calls.push(hold ? 'hold' : 'release'),
    isComposing: () => composing,
  });
  return {
    pages,
    first: fragment.firstChild!.firstChild!,
    calls,
    lane,
    compose: (on: boolean) => (composing = on),
  };
}

let mounted: ReturnType<typeof mountPages> | null = null;
afterEach(() => {
  mounted?.lane.destroy();
  mounted?.pages.remove();
  mounted = null;
});

describe('bindProofingRecheck', () => {
  test('after typing stops, moves the selection to the paragraph start for one task', async () => {
    mounted = mountPages();
    const { pages, first, calls } = mounted;
    const moved: [Node | null, number][] = [];
    const watch = () => {
      const selection = document.getSelection()!;
      moved.push([selection.anchorNode, selection.anchorOffset]);
    };
    pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'e' }));
    expect(calls).toEqual([]);
    await sleep(380);
    expect(calls).toEqual([]);
    // Read the selection in the move: a 0 ms timer runs after the lane's own move task.
    await sleep(40);
    watch();
    await sleep(20);
    expect(moved[0]).toEqual([first, 0]);
    expect(calls).toEqual(['hold', 'mirror', 'release']);
  });

  test('more typing restarts the wait', async () => {
    mounted = mountPages();
    const { pages, calls } = mounted;
    pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
    await sleep(300);
    pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'b' }));
    await sleep(300);
    expect(calls).toEqual([]);
    await sleep(200);
    expect(calls).toEqual(['hold', 'mirror', 'release']);
  });

  test('a key during the move writes the model selection back first', async () => {
    mounted = mountPages();
    const { pages, calls } = mounted;
    // Hold the restore task back, so that the key arrives during the move.
    const realSetTimeout = window.setTimeout;
    const held: (() => void)[] = [];
    window.setTimeout = ((handler: () => void, ms?: number) =>
      ms === 0 ? (held.push(handler), 1) : realSetTimeout(handler, ms)) as typeof setTimeout;
    try {
      pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
      await sleep(450);
      expect(calls).toEqual(['hold']);
      pages.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
      expect(calls).toEqual(['hold', 'mirror', 'release']);
      for (const run of held) run();
      expect(calls).toEqual(['hold', 'mirror', 'release']);
    } finally {
      window.setTimeout = realSetTimeout;
    }
  });

  test('does nothing while an input method composes, or when the pages lost focus', async () => {
    mounted = mountPages();
    const { pages, calls, compose } = mounted;
    compose(true);
    pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
    await sleep(450);
    expect(calls).toEqual([]);
    compose(false);
    pages.blur();
    pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
    await sleep(450);
    expect(calls).toEqual([]);
  });

  test('destroy cancels a pending check', async () => {
    mounted = mountPages();
    const { pages, calls, lane } = mounted;
    pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
    lane.destroy();
    await sleep(450);
    expect(calls).toEqual([]);
  });
});

describe('isWebKit', () => {
  const at = (userAgent: string) => ({ navigator: { userAgent } }) as unknown as Window;
  test('is true for Safari and for browsers on iOS', () => {
    expect(
      isWebKit(
        at(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15'
        )
      )
    ).toBe(true);
    expect(
      isWebKit(
        at(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1'
        )
      )
    ).toBe(true);
  });
  test('is false for Chromium and Gecko', () => {
    expect(
      isWebKit(
        at(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        )
      )
    ).toBe(false);
    expect(
      isWebKit(
        at('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0')
      )
    ).toBe(false);
    expect(isWebKit(null)).toBe(false);
  });
});
