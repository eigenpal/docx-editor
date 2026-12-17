/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Browser spellchecking of the painted pages.
//
// The engine prevents the native press and focuses the pages from script, so that the
// browser never moves the caret. Chromium checks spelling only in an editable element that a
// user gesture focused (`WasLastFocusFromUserGesture`), and a focus from script turns its
// checker off for the whole focus session. So with spellchecking on, the first body press of a
// focus session leaves the press to the browser: the browser focuses the pages, and the
// one-shot `selectstart` guard stops the browser from moving the selection. The engine's own
// selection is then written into the DOM at that focus, as `focus()` does.

import type { ProofingHost } from '@docx-editor.dev/core/editor';

/** The focus lane that lets the browser's spellchecker run on the pages. @internal */
export interface SurfaceProofingFocus {
  /**
   * Called at a body-text press, before the engine would prevent it and focus the pages.
   * True: the caller leaves the press to the browser and does not focus the pages itself.
   */
  takeNativeFocus(event: PointerEvent): boolean;
  dispose(): void;
}

/**
 * Bind the focus lane to the host's pages.
 * @internal
 */
export function bindSurfaceProofingFocus(
  host: Pick<ProofingHost, 'pages' | 'mirrorSelection' | 'isComposing' | 'typingPending'>
): SurfaceProofingFocus {
  const { pages: pagesLayer } = host;
  // Whether the browser focused the pages in this focus session. A focus from script does
  // not count: the browser's checker stays off until the next focus from a gesture.
  let gestureFocused = false;
  let armed = false;
  let disposed = false;
  // The DOM caret can advance before the model commits the first syllable to w:t
  // (CT_Text, ECMA-376 Part 1 §17.3.3.31). A delayed mirror would move it back.
  // Keep the refresh only until the first input, even if composition already ended.
  let cancelRefresh: (() => void) | undefined;
  const stopRefresh = (): void => {
    cancelRefresh?.();
    cancelRefresh = undefined;
  };

  const onFocus = (): void => {
    stopRefresh();
    gestureFocused = armed;
    if (!armed) return;
    armed = false;
    // The press set the model selection before the pages had focus, so the DOM has not
    // received it. Write it now, before the browser's `selectstart`.
    host.mirrorSelection(true);
    // Chromium starts its checker on a selection CHANGE after the gesture focus is complete,
    // and inside the `focus` event it is not complete yet. So after the press, write the
    // selection again as a change: drop the range, then write the model selection.
    const view = pagesLayer.ownerDocument.defaultView;
    if (!view) return;
    const timer = view.setTimeout(() => {
      cancelRefresh = undefined;
      const hostDocument = pagesLayer.ownerDocument;
      if (disposed || !gestureFocused || hostDocument.activeElement !== pagesLayer) return;
      // The first syllable can arrive before this task. Its native range can
      // still be ahead of the painted w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31),
      // even between compositions. Moving it would reorder the next syllable.
      if (host.isComposing() || host.typingPending()) return;
      hostDocument.getSelection()?.removeAllRanges();
      host.mirrorSelection(true);
    }, 0);
    cancelRefresh = () => view.clearTimeout(timer);
  };
  const onBlur = (): void => {
    stopRefresh();
    gestureFocused = false;
  };
  const onSelectStart = (event: Event): void => {
    if (!guardSelection) return;
    guardSelection = false;
    event.preventDefault();
  };
  let guardSelection = false;
  const disarm = (): void => {
    pending = false;
    armed = false;
    guardSelection = false;
  };
  // Set by the press; acted on at its `mousedown`, after every `pointerdown` handler. A
  // handler can still focus the pages from script during `pointerdown`, so the focus is
  // given up here, just before the browser's own focus.
  let pending = false;
  const onMouseDown = (): void => {
    if (!pending) return;
    pending = false;
    // Focused from script: give the focus up, so that the press focuses again as a gesture.
    // The DOM selection stays in the pages while they have no focus.
    if (pagesLayer.ownerDocument.activeElement === pagesLayer) pagesLayer.blur();
    armed = true;
    guardSelection = true;
  };

  const inputEvents = ['compositionstart', 'beforeinput', 'input'] as const;
  for (const type of inputEvents) pagesLayer.addEventListener(type, stopRefresh, true);
  pagesLayer.addEventListener('mousedown', onMouseDown, true);
  pagesLayer.addEventListener('focus', onFocus);
  pagesLayer.addEventListener('blur', onBlur);
  pagesLayer.addEventListener('selectstart', onSelectStart, true);
  pagesLayer.addEventListener('pointerup', disarm);
  pagesLayer.addEventListener('pointercancel', disarm);

  return {
    takeNativeFocus(event) {
      if (gestureFocused || !pagesLayer.spellcheck) return false;
      // Only a real mouse or pen press focuses as a gesture; touch keeps its own lane.
      if (!event.isTrusted || event.button !== 0 || event.pointerType === 'touch') return false;
      // A press on a selected range would start the browser's drag of that text, so the
      // engine keeps such a press. The checker starts at a later press.
      if (pagesLayer.ownerDocument.getSelection()?.isCollapsed === false) return false;
      pending = true;
      return true;
    },
    dispose() {
      disposed = true;
      stopRefresh();
      for (const type of inputEvents) pagesLayer.removeEventListener(type, stopRefresh, true);
      pagesLayer.removeEventListener('mousedown', onMouseDown, true);
      pagesLayer.removeEventListener('focus', onFocus);
      pagesLayer.removeEventListener('blur', onBlur);
      pagesLayer.removeEventListener('selectstart', onSelectStart, true);
      pagesLayer.removeEventListener('pointerup', disarm);
      pagesLayer.removeEventListener('pointercancel', disarm);
    },
  };
}
