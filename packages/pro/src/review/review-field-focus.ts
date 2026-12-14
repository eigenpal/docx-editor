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

/** A width change can resize the viewport and then change the page scale.
 * Check the committed position after each of those changes. */
export function revealFocusedReviewField(rail: HTMLElement | null) {
  const field = rail?.ownerDocument.activeElement;
  if (field?.matches('input, textarea') && rail?.contains(field)) revealReviewField(field);
}

const scheduled = new WeakSet<Element>();
function revealReviewField(field: Element) {
  if (scheduled.has(field)) return;
  scheduled.add(field);
  hostWindowOf(field).requestAnimationFrame(() => {
    scheduled.delete(field);
    if (!field.isConnected || field.ownerDocument.activeElement !== field) return;
    const scroller = field.closest<HTMLElement>('.docx-editor__scroll-container');
    const slot = field.closest('.docx-review__slot');
    if (!scroller || !slot || !scroller.clientHeight) return;
    const top = scroller.getBoundingClientRect().top + scroller.clientTop;
    const bottom = top + scroller.clientHeight;
    const card = slot.getBoundingClientRect();
    const target = card.height > scroller.clientHeight ? field.getBoundingClientRect() : card;
    // Keep an edge clear of the viewport, including fractional page positions at zoom.
    const inset = Math.min(8, Math.max(0, (scroller.clientHeight - target.height) / 2));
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
