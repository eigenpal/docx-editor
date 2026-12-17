/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, spyOn, test } from 'bun:test';
import { bindSurfaceProofingFocus } from '../surface-proofing-focus.ts';

function bindFocus(pages: HTMLElement, mirrorSelection: () => void) {
  return bindSurfaceProofingFocus({
    pages,
    mirrorSelection,
    typingPending: () => false,
    isComposing: () => false,
  });
}

test('dispose removes each focus listener with its original capture flag', () => {
  const pages = document.createElement('div');
  const add = spyOn(pages, 'addEventListener');
  const remove = spyOn(pages, 'removeEventListener');
  try {
    const binding = bindFocus(pages, () => {});
    binding.dispose();
    expect(add.mock.calls.length).toBeGreaterThan(0);
    for (const args of add.mock.calls) expect(remove).toHaveBeenCalledWith(...args);
  } finally {
    add.mockRestore();
    remove.mockRestore();
  }
});

test('a repeated focus cancels the previous refresh', () => {
  const pages = document.createElement('div');
  pages.spellcheck = true;
  const binding = bindFocus(pages, () => {});
  const view = pages.ownerDocument.defaultView!;
  const cancel = spyOn(view, 'clearTimeout');
  try {
    view.getSelection()?.removeAllRanges();
    const press = { button: 0, pointerType: 'mouse', isTrusted: true } as PointerEvent;
    expect(binding.takeNativeFocus(press)).toBe(true);
    pages.dispatchEvent(new MouseEvent('mousedown'));
    pages.dispatchEvent(new Event('focus'));
    cancel.mockClear();
    pages.dispatchEvent(new Event('focus'));
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    cancel.mockRestore();
    binding.dispose();
  }
});

// Keep the order fixed. The press, composition, and blur all run before the first
// timer. A second zero-delay task observes the result without a wall-clock limit.
for (const action of ['quiet', 'compositionstart', 'beforeinput', 'input', 'blur', 'dispose']) {
  test(`the gesture focus refresh after ${action}`, async () => {
    const pages = document.createElement('div');
    pages.tabIndex = 0;
    pages.spellcheck = true;
    const run = document.createTextNode('안');
    pages.append(run);
    document.body.append(pages);
    const selection = document.getSelection()!;
    const binding = bindFocus(pages, () => selection.collapse(pages, 0));
    try {
      selection.removeAllRanges();
      const press = { button: 0, pointerType: 'mouse', isTrusted: true } as PointerEvent;
      expect(binding.takeNativeFocus(press)).toBe(true);
      pages.dispatchEvent(new MouseEvent('mousedown'));
      pages.focus();
      expect(selection.anchorNode).toBe(pages);
      if (action === 'blur') pages.blur();
      else if (action === 'dispose') binding.dispose();
      else if (action !== 'quiet') {
        pages.dispatchEvent(new Event(action));
        if (action === 'compositionstart') pages.dispatchEvent(new Event('compositionend'));
      }
      selection.collapse(run, 1);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      expect(selection.anchorNode).toBe(action === 'quiet' ? pages : run);
      expect(selection.anchorOffset).toBe(action === 'quiet' ? 0 : 1);
    } finally {
      binding.dispose();
      selection.removeAllRanges();
      pages.remove();
    }
  });
}
