/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { Editor, ReviewItemPlacement } from '@docx-editor.dev/core/contracts/editor';

export interface CommentEditDraft {
  readonly text: string;
  readonly original: string;
  readonly refused: boolean;
}

/** Drafts survive review-card virtualization and close only on Save, Cancel, or document load. */
export const commentEditDrafts = draftStoreFor<CommentEditDraft>();
// One comment can have an edit and an unsent reply at the same time.
// Scope both by editor and load, even if a later document reuses its comment ids
// (comment, CT_Comment, ECMA-376 Part 1, 17.13.4.2).
export const replyDrafts = draftStoreFor<string>();

// A deleted comment id can be allocated again. Its author and creation
// date distinguish the new thread from the one the user was answering, and the
// new comment from the one whose closed edit still waits for focus.
export function replyDraftKey(entry: ReviewItemPlacement): string {
  return JSON.stringify([entry.key, entry.author, entry.date]);
}

type Drafts<T> = readonly (readonly [string, T])[];

/** Leave missing targets available for copying. A reopened thread resumes its draft. */
export function missingDrafts(
  items: readonly ReviewItemPlacement[],
  edits: Drafts<CommentEditDraft>,
  replies: Drafts<string>
) {
  const missing: { key: string; text: string; reply: boolean }[] = [];
  for (const [key, draft] of edits) {
    if (!items.some((item) => item.key === key))
      missing.push({ key, text: draft.text, reply: false });
  }
  if (replies.length) {
    const available = replyTargets(items);
    for (const [key, text] of replies) {
      if (!available.has(key)) missing.push({ key, text, reply: true });
    }
  }
  return missing;
}

// Typing in a reply must not rescan the document on each character.
const targets = new WeakMap<readonly ReviewItemPlacement[], Set<string>>();
function replyTargets(items: readonly ReviewItemPlacement[]) {
  let keys = targets.get(items);
  if (!keys) {
    keys = new Set<string>();
    for (const item of items) {
      if (item.kind !== 'comment' || !item.resolved) keys.add(replyDraftKey(item));
    }
    targets.set(items, keys);
  }
  return keys;
}

function draftStoreFor<T>() {
  const stores = new WeakMap<Editor, DraftStore<T>>();
  return (editor: Editor): DraftStore<T> => {
    let store = stores.get(editor);
    if (store) return store;
    const drafts = new Map<string, T>();
    // The edit that closed last. A reader can close two edits before either one gets focus back.
    let focusRequest: string | null = null;
    const allListeners = new Set<() => void>();
    let snapshot: Drafts<T> = [];
    const listeners = new Map<string, Set<() => void>>();
    store = {
      requestFocus: (key: string) => {
        focusRequest = key;
      },
      focusRequested: (key: string) => focusRequest === key,
      takeFocus(key: string) {
        if (focusRequest !== key) return false;
        focusRequest = null;
        return true;
      },
      all: () => snapshot,
      subscribeAll(notify: () => void) {
        allListeners.add(notify);
        return () => {
          allListeners.delete(notify);
        };
      },
      get: (key: string) => drafts.get(key) ?? null,
      set(key: string, draft: T | null) {
        if ((drafts.get(key) ?? null) === draft) return;
        if (draft !== null) drafts.set(key, draft);
        else drafts.delete(key);
        snapshot = Array.from(drafts);
        for (const notify of listeners.get(key) ?? []) notify();
        for (const notify of allListeners) notify();
      },
      subscribe(key: string, notify: () => void) {
        const group = listeners.get(key) ?? new Set();
        listeners.set(key, group);
        group.add(notify);
        return () => {
          group.delete(notify);
          if (group.size === 0) listeners.delete(key);
        };
      },
    };
    editor.on('change', (change) => {
      if (change.source !== 'load') return;
      drafts.clear();
      focusRequest = null;
      snapshot = [];
      for (const notify of allListeners) notify();
      for (const group of listeners.values()) for (const notify of group) notify();
    });
    stores.set(editor, store);
    return store;
  };
}
type DraftStore<T> = {
  requestFocus(key: string): void;
  focusRequested(key: string): boolean;
  takeFocus(key: string): boolean;
  all(): Drafts<T>;
  subscribeAll(notify: () => void): () => void;
  get(key: string): T | null;
  set(key: string, draft: T | null): void;
  subscribe(key: string, notify: () => void): () => void;
};
