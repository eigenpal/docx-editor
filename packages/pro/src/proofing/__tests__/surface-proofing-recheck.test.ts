/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { bindSurfaceProofingFocus } from '../surface-proofing-focus.ts';
import { bindProofingRecheck, isWebKit } from '../surface-proofing-recheck.ts';

// A manual clock for the lane's window timers. Real timers made the tests depend on the load of
// the machine that runs them.
interface FakeTimer {
  readonly at: number;
  readonly run: () => void;
}
let now = 0;
let nextId = 1;
const timers = new Map<number, FakeTimer>();
let realTimers: { set: typeof window.setTimeout; clear: typeof window.clearTimeout } | null = null;

function installClock(): void {
  now = 0;
  timers.clear();
  realTimers = { set: window.setTimeout, clear: window.clearTimeout };
  window.setTimeout = ((run: () => void, ms = 0) => {
    const id = nextId++;
    // A browser runs a 0 ms timer in a later task, at least 1 ms on.
    timers.set(id, { at: now + Math.max(ms, 1), run });
    return id;
  }) as typeof window.setTimeout;
  window.clearTimeout = ((id: number) => void timers.delete(id)) as typeof window.clearTimeout;
}

function restoreClock(): void {
  if (!realTimers) return;
  window.setTimeout = realTimers.set;
  window.clearTimeout = realTimers.clear;
  realTimers = null;
  timers.clear();
}

/** Run every timer that is due within `ms`, in time order, then set the clock to the end. */
function advance(ms: number): void {
  const end = now + ms;
  for (;;) {
    let due: [number, FakeTimer] | null = null;
    for (const entry of timers)
      if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry;
    if (!due) break;
    timers.delete(due[0]);
    now = due[1].at;
    due[1].run();
  }
  now = end;
}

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
beforeEach(installClock);
afterEach(() => {
  mounted?.lane.destroy();
  mounted?.pages.remove();
  mounted = null;
  restoreClock();
});

const type = (pages: HTMLElement, data: string): void => {
  pages.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data }));
};

describe('spellcheck after the first press', () => {
  for (const phase of ['idle', 'composing', 'queued'] as const) {
    test(`the delayed selection change respects input when ${phase}`, () => {
      mounted = mountPages();
      const { pages, first } = mounted;
      const selection = document.getSelection()!;
      let mirrors = 0;
      let inputStarted = false;
      const focus = bindSurfaceProofingFocus({
        pages,
        mirrorSelection() {
          mirrors++;
          selection.collapse(first, 0);
        },
        isComposing: () => inputStarted && phase === 'composing',
        typingPending: () => inputStarted && phase === 'queued',
      });
      try {
        const press = { isTrusted: true, button: 0, pointerType: 'mouse' } as PointerEvent;
        expect(focus.takeNativeFocus(press)).toBe(true);
        pages.dispatchEvent(new MouseEvent('mousedown'));
        pages.focus();
        expect(mirrors).toBe(1);
        // A syllable can start or even commit before the focus timer fires.
        inputStarted = phase !== 'idle';
        if (inputStarted) selection.collapse(first, 1);
        advance(1);
        expect(mirrors).toBe(inputStarted ? 1 : 2);
        expect(selection.anchorNode === first).toBe(true);
        expect(selection.anchorOffset).toBe(inputStarted ? 1 : 0);
      } finally {
        focus.dispose();
      }
    });
  }
});

describe('bindProofingRecheck', () => {
  test('after typing stops, moves the selection to the paragraph start for one task', () => {
    mounted = mountPages();
    const { pages, first, calls } = mounted;
    type(pages, 'e');
    advance(399);
    expect(calls).toEqual([]);
    advance(1);
    // In the move: the selection is at the paragraph start, and the surface does not read it.
    const selection = document.getSelection()!;
    expect(selection.anchorNode === first).toBe(true);
    expect(selection.anchorOffset).toBe(0);
    expect(calls).toEqual(['hold']);
    // The next task writes the model selection back.
    advance(1);
    expect(calls).toEqual(['hold', 'mirror', 'release']);
  });

  test('more typing restarts the wait', () => {
    mounted = mountPages();
    const { pages, calls } = mounted;
    type(pages, 'a');
    advance(300);
    type(pages, 'b');
    advance(300);
    expect(calls).toEqual([]);
    advance(100);
    advance(1);
    expect(calls).toEqual(['hold', 'mirror', 'release']);
  });

  test('a key during the move writes the model selection back first', () => {
    mounted = mountPages();
    const { pages, calls } = mounted;
    type(pages, 'a');
    advance(400);
    expect(calls).toEqual(['hold']);
    pages.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    expect(calls).toEqual(['hold', 'mirror', 'release']);
    // The restore task was cleared, so it does not write the selection back twice.
    advance(1);
    expect(calls).toEqual(['hold', 'mirror', 'release']);
  });

  test('does nothing while an input method composes, or when the pages lost focus', () => {
    mounted = mountPages();
    const { pages, calls, compose } = mounted;
    compose(true);
    type(pages, 'a');
    advance(500);
    expect(calls).toEqual([]);
    compose(false);
    pages.blur();
    type(pages, 'a');
    advance(500);
    expect(calls).toEqual([]);
  });

  test('destroy cancels a pending check', () => {
    mounted = mountPages();
    const { pages, calls, lane } = mounted;
    type(pages, 'a');
    lane.destroy();
    advance(500);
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
