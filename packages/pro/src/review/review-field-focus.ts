/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import { hostWindowOf } from '@docx-editor.dev/core/editor';

type Field = HTMLInputElement | HTMLTextAreaElement;
type FieldFocus = {
  key: string;
  kind: string;
  start: number;
  end: number;
  direction: HTMLInputElement['selectionDirection'];
};
const pending = new WeakMap<Editor, FieldFocus>();

/** Reveal a newly focused draft after the card stack reserves its scroll space.
 * Only move the editor's viewport. Never scroll a host page or an outer editor. */
export function focusReviewDraft(field: Field) {
  field.focus({ preventScroll: true });
  revealReviewField(field);
}

/** Check the focused field after its card, viewport, or page scale changes. */
export function revealFocusedReviewField(container: HTMLElement | null, heightChange?: number) {
  const field = container?.ownerDocument.activeElement;
  if (field?.matches('input, textarea') && container?.contains(field))
    revealReviewField(field, heightChange);
}

const scheduled = new WeakSet<Element>();
function revealReviewField(field: Element, heightChange?: number) {
  if (scheduled.has(field)) return;
  scheduled.add(field);
  hostWindowOf(field).requestAnimationFrame(() => {
    scheduled.delete(field);
    if (!field.isConnected || field.ownerDocument.activeElement !== field) return;
    const scroller = field.closest<HTMLElement>('.docx-editor__scroll-container');
    const slot = field.closest('.docx-review__slot');
    if (!scroller || !slot || !scroller.clientHeight) return;
    const top = scroller.getBoundingClientRect().top + scroller.clientTop;
    // Honor the host's scroll padding when revealing a comment (w:comment,
    // CT_Comment, ECMA-376 Part 1, 17.13.4.2) above floating controls.
    const padding = hostWindowOf(scroller).getComputedStyle(scroller).scrollPaddingBottom;
    const insetBottom = padding?.endsWith('px') ? parseFloat(padding) : 0;
    const height =
      insetBottom < scroller.clientHeight
        ? scroller.clientHeight - insetBottom
        : scroller.clientHeight;
    const bottom = top + height;
    if (heightChange !== undefined) {
      // Replies appear above the field. If the reader had already scrolled
      // past it, another participant's reply must not move the page back.
      const input = field.getBoundingClientRect();
      if (input.top - heightChange >= bottom || input.bottom - heightChange <= top) return;
    }
    // A long comment (CT_Comment, ECMA-376 Part 1, 17.13.4.2) can exceed
    // the viewport. Keep the send button with its input when both fit.
    let target = slot.getBoundingClientRect();
    if (target.height > height) {
      const box = field.closest('.docx-review__reply-box')?.getBoundingClientRect();
      target = box && box.height <= height ? box : field.getBoundingClientRect();
    }
    // Keep an edge clear of the viewport, including fractional page positions at zoom.
    const inset = Math.min(8, Math.max(0, (height - target.height) / 2));
    if (target.bottom > bottom - inset)
      scroller.scrollTop += Math.ceil(target.bottom - bottom + inset);
    else if (target.top < top + inset) scroller.scrollTop -= Math.ceil(top - target.top + inset);
  });
}

// Switching between a floating card and a column replaces the fields.
// Only transfer focus to the same field in the same commit. Scrolling a card
// back into view later must never pull focus from the document.
export function rememberReviewFieldFocus(editor: Editor, key: string, field: Field) {
  if (field.ownerDocument.activeElement !== field) return;
  const focus = {
    key,
    kind: field.localName,
    start: field.selectionStart ?? 0,
    end: field.selectionEnd ?? 0,
    direction: field.selectionDirection,
  };
  pending.set(editor, focus);
  queueMicrotask(() => {
    if (pending.get(editor) === focus) pending.delete(editor);
  });
}

export function restoreReviewFieldFocus(editor: Editor, key: string, field: Field) {
  const focus = pending.get(editor);
  if (!focus || focus.key !== key || focus.kind !== field.localName) return;
  pending.delete(editor);
  const doc = field.ownerDocument;
  if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement !== field) return;
  field.focus({ preventScroll: true });
  field.setSelectionRange(focus.start, focus.end, focus.direction ?? undefined);
  revealReviewField(field);
}
