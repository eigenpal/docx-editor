// Document lifecycle benchmark bridge: save, reload, and refresh updates.
//
// The benchmark (`e2e/document-lifecycle.bench.spec.ts`) drives these through the real
// adapter in Chrome. Each call returns plain data, so it crosses `page.evaluate`.

import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import {
  createDocumentRefresh,
  type DocumentRefresh,
  type DocxEditorInstance,
  type RefreshSubmission,
} from '@docx-editor.dev/core/editor';

declare global {
  interface Window {
    __DOCX_LIFECYCLE_BENCH__?: DocumentLifecycleBench;
  }
}

export type LifecycleOutcome =
  | {
      readonly ok: true;
      readonly ms: number;
      /** Changes the update located on a laid-out page. */
      readonly available?: number;
      /** `performance.now()` when the update committed, inside the task that commits it. */
      readonly committedAt?: number;
    }
  | { readonly ok: false; readonly reason: string };

export interface DocumentLifecycleBench {
  /** Save the open document and return its bytes. */
  save(): Promise<{ readonly ms: number; readonly bytes: number[] } | null>;
  /** Load `bytes` into the mounted editor, as a host does for the next document. */
  reload(bytes: number[]): LifecycleOutcome;
  /** Capture a refresh submission and return its bytes for the update to change. */
  capture(): Promise<number[] | null>;
  /** Apply `bytes` to the last capture as one undoable edit. */
  applyEdit(bytes: number[]): Promise<LifecycleOutcome>;
}

export function createDocumentLifecycleBench(
  getEditor: () => Editor | null
): DocumentLifecycleBench {
  let refresh: DocumentRefresh | null = null;
  let submission: RefreshSubmission | null = null;
  let sequence = 0;
  return {
    async save() {
      const editor = getEditor();
      if (!editor) return null;
      const start = performance.now();
      const buffer = await editor.save();
      const ms = performance.now() - start;
      return buffer ? { ms, bytes: Array.from(new Uint8Array(buffer)) } : null;
    },
    reload(bytes) {
      const editor = getEditor();
      if (!editor) return { ok: false, reason: 'no editor' };
      const start = performance.now();
      editor.load(new Uint8Array(bytes).buffer);
      return { ok: true, ms: performance.now() - start };
    },
    async capture() {
      const editor = getEditor() as DocxEditorInstance | null;
      if (!editor) return null;
      if (refresh && submission) refresh.finish(submission);
      refresh = createDocumentRefresh(editor);
      submission = await refresh.capture();
      return Array.from(new Uint8Array(submission.bytes));
    },
    async applyEdit(bytes) {
      if (!refresh || !submission) return { ok: false, reason: 'no capture' };
      const editor = getEditor();
      let committedAt: number | undefined;
      const unsubscribe = editor?.on('change', () => {
        committedAt ??= performance.now();
      });
      const start = performance.now();
      const result = await refresh.applyUpdate({
        submission,
        sequence: sequence++,
        bytes: new Uint8Array(bytes),
        mode: 'edit',
      });
      const ms = performance.now() - start;
      unsubscribe?.();
      refresh.finish(submission);
      submission = null;
      return result.ok
        ? {
            ok: true,
            ms,
            available: result.changes.filter((change) => change.status === 'available').length,
            ...(committedAt !== undefined ? { committedAt } : {}),
          }
        : {
            ok: false,
            reason:
              'reason' in result && result.reason
                ? `${result.code}: ${result.reason}`
                : result.code,
          };
    },
  };
}
