/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Start the browser's spellchecker on the paragraph that holds the caret, after typing stops.
//
// WebKit checks a word when its own typing command inserts the word, or when the selection
// leaves the word in one task and is somewhere else in a later one. The surface prevents the
// browser's typing and repaints the text, and it writes the caret back in the same task as each
// edit. So WebKit never checked typed text, and Safari showed no spelling marks until the user
// moved the caret across words. A plain editable on the same page showed them.
//
// After typing stops, this lane moves the browser's selection to the start of the paragraph
// for one task, then writes the model selection back. WebKit then checks the paragraph. The
// engine paints its own caret, so the user sees no move. The selection sync does not read the
// moved selection back (`ProofingHost.holdSelection`), so the model selection, the toolbar, and the
// selection that collaborators see do not change.
//
// Only WebKit needs this. Chromium and Gecko check text that the page writes, so the lane is
// not bound there, and assistive technology in those browsers sees no selection move.

import type { ProofingHost } from '@docx-editor.dev/core/editor';

/** How long typing must stop before the check. The browser checks a finished word, too. */
const IDLE_MS = 400;

/** The part of the surface that the recheck drives. */
export type ProofingRecheckHost = Pick<
  ProofingHost,
  'pages' | 'mirrorSelection' | 'holdSelection' | 'isComposing'
>;

/**
 * Whether the pages are in a WebKit browser: Safari, and every browser on iOS. Chromium and
 * Gecko check the text that the page writes, so they do not need the recheck.
 */
export function isWebKit(view: Window | null): boolean {
  const agent = view?.navigator.userAgent ?? '';
  return /AppleWebKit\//.test(agent) && !/(Chrome|Chromium|Edg|OPR)\//.test(agent);
}

/** A timer, with the window that set it: the pages can move to another window. */
interface Timer {
  readonly view: Window;
  readonly id: number;
}

/** @internal */
export function bindProofingRecheck(host: ProofingRecheckHost): { destroy(): void } {
  const pagesLayer = host.pages;
  let idle: Timer | null = null;
  let restore: Timer | null = null;
  const view = (): Window | null => pagesLayer.ownerDocument.defaultView;
  const clear = (timer: Timer | null): null => {
    timer?.view.clearTimeout(timer.id);
    return null;
  };
  const start = (run: () => void, ms: number): Timer | null => {
    const host = view();
    return host ? { view: host, id: host.setTimeout(run, ms) } : null;
  };

  const release = (): void => {
    if (restore === null) return;
    restore = clear(restore);
    host.mirrorSelection();
    host.holdSelection(false);
  };

  const recheck = (): void => {
    idle = null;
    const hostDocument = pagesLayer.ownerDocument;
    if (!pagesLayer.spellcheck || hostDocument.activeElement !== pagesLayer) return;
    if (host.isComposing() || restore !== null) return;
    const selection = hostDocument.getSelection();
    const anchor = selection?.anchorNode;
    if (!selection || !selection.isCollapsed || !anchor || !pagesLayer.contains(anchor)) return;
    const holder = (anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement)?.closest(
      '[data-paragraph-id]'
    );
    const paragraphId = holder?.getAttribute('data-paragraph-id');
    // The first painted text of the paragraph fragment that holds the caret.
    const fragment = holder?.closest('.docx-paragraph-fragment') ?? holder?.parentElement;
    if (!paragraphId || !fragment) return;
    const walker = hostDocument.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    let first: Node | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('[data-paragraph-id]')?.getAttribute('data-paragraph-id')) {
        first = node;
        break;
      }
    }
    if (!first || (first === anchor && selection.anchorOffset === 0)) return;
    host.holdSelection(true);
    selection.collapse(first, 0);
    // A later task: WebKit compares the selection between tasks, not within one.
    restore = start(release, 0);
    if (restore === null) {
      host.mirrorSelection();
      host.holdSelection(false);
    }
  };

  const schedule = (): void => {
    idle = clear(idle);
    idle = start(recheck, IDLE_MS);
  };
  // A key or a press during the move must act on the model selection: write it back first.
  const settle = (): void => release();

  pagesLayer.addEventListener('beforeinput', schedule);
  pagesLayer.addEventListener('input', schedule);
  pagesLayer.addEventListener('focus', schedule);
  pagesLayer.addEventListener('keydown', settle, true);
  pagesLayer.addEventListener('pointerdown', settle, true);
  pagesLayer.addEventListener('compositionstart', settle, true);
  return {
    destroy() {
      idle = clear(idle);
      if (restore !== null) {
        restore = clear(restore);
        host.holdSelection(false);
      }
      pagesLayer.removeEventListener('beforeinput', schedule);
      pagesLayer.removeEventListener('input', schedule);
      pagesLayer.removeEventListener('focus', schedule);
      pagesLayer.removeEventListener('keydown', settle, true);
      pagesLayer.removeEventListener('pointerdown', settle, true);
      pagesLayer.removeEventListener('compositionstart', settle, true);
    },
  };
}
