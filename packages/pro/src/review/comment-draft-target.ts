/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewRefusalStore } from './review-refusal.ts';

type Comment = (text: string, author?: string) => boolean;

/** A click inside a retained selection moves only the caret. Validate the text
 * the comment will cover, even when it differs from the current selection. */
function draftText(editor: DocxEditorInstance): string | null {
  const pinned = editor.surface?.retainedSelection();
  const live = editor.surface?.state().selection;
  if (!pinned || !live) return null;
  const { anchor, head } = pinned;
  if (
    anchor.paragraphId === live.anchor.paragraphId &&
    anchor.offset === live.anchor.offset &&
    head.paragraphId === live.head.paragraphId &&
    head.offset === live.head.offset
  )
    return editor.query({ type: 'selectedText' });
  if (anchor.paragraphId === head.paragraphId) {
    const text = editor.getParagraphText(anchor.paragraphId)?.text;
    return (
      text?.slice(Math.min(anchor.offset, head.offset), Math.max(anchor.offset, head.offset)) ??
      null
    );
  }
  const paragraphs = editor.getParagraphs();
  const a = paragraphs.findIndex((p) => p.blockId === anchor.paragraphId);
  const b = paragraphs.findIndex((p) => p.blockId === head.paragraphId);
  if (a < 0 || b < 0) return null;
  const [start, end, from, to] =
    a < b
      ? ([a, b, anchor.offset, head.offset] as const)
      : ([b, a, head.offset, anchor.offset] as const);
  return paragraphs
    .slice(start, end + 1)
    .map((p, i) => p.text.slice(i === 0 ? from : 0, i === end - start ? to : undefined))
    .join('\n');
}

/**
 * A draft belongs to the range that opened it (commentRangeStart and commentRangeEnd,
 * CT_MarkupRange, ECMA-376 Part 1, 17.13.4.4 and 17.13.4.3). A change to the page
 * margins (pgMar, CT_PageMar, 17.6.11) moves the range without changing the pin.
 * Leaving the range releases the pin. Never let a later selection take its place.
 */
export function pinCommentDraft(editor: DocxEditorInstance, onLoad?: () => void) {
  // Finish a pending peer move before we pair the pin with its text.
  editor.getSelectionRange();
  const initialY = editor.getSelectionPlacement()?.anchorY;
  if (initialY == null) return null;
  const pin = editor.retainSelection();
  if (!pin) return null;
  const selected = editor.surface?.retainedSelection();
  const original = draftText(editor);
  const opened = editor.getDocumentHandle();
  const pinned = () => !!selected && editor.surface?.retainedSelection() === selected;
  // If the user leaves the range, keep the draft where they last saw it.
  // Never apply the position of a later selection, even if its text matches.
  let lastY = initialY;
  const remember = () => {
    if (pinned()) lastY = editor.getSelectionPlacement()?.anchorY ?? lastY;
  };
  const offSelection = editor.on('selectionChange', remember);
  const offChange = editor.on('change', (event) => {
    if (event.source === 'load') onLoad?.();
    else remember();
  });
  let released = false;
  return {
    editor,
    release() {
      if (released) return;
      released = true;
      offSelection();
      offChange();
      editor.releaseSelection(pin);
    },
    anchorY: (live: number | null) => (pinned() && live !== null ? live : lastY),
    submit(write: Comment, text: string, author?: string): boolean {
      // The write flushes pending input. Validate the range against that same
      // revision. Never materialize the selected text during a render.
      editor.surface?.flushPendingInput();
      const current = editor.getDocumentHandle();
      if (
        pinned() &&
        current.loadId === opened.loadId &&
        (current.revision === opened.revision ||
          (original !== null && draftText(editor) === original))
      ) {
        return write(text, author);
      }
      reviewRefusalStore(editor).record('comment', null, {
        ok: false,
        code: 'notFound',
        reason: 'comment draft selection changed',
      });
      return false;
    },
  };
}

export type CommentDraftTarget = NonNullable<ReturnType<typeof pinCommentDraft>>;
