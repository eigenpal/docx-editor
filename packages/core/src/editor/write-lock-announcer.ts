// Announce the write lock (`snapshot().writeLock`) through the editor's polite live region
// (`editor-announcer.ts`), in the reader's language.
//
// A screen reader user hears why edits stop working when the lock starts or changes: the
// viewing mode, a preview, protection, or a caret that enters a generated table of contents.
// The lock ending is silent, as is a lock that stays the same. The packaged notice is visual
// only, so the reader hears each state once.

import { en } from '@docx-editor.dev/i18n';
import type { DocxEditorInstance } from './docx-editor-types.ts';
import type { EditorWriteLockCode } from '../contracts/editor-write-lock.ts';
import { createEditorAnnouncer } from './editor-announcer.ts';
import type { EditorTranslate } from './docx-editor-host-config.ts';

/** The catalogue key of a lock's message. Chrome uses the same keys. */
export function writeLockMessageKey(code: EditorWriteLockCode): `writeLock.${EditorWriteLockCode}` {
  return `writeLock.${code}`;
}

/** Start announcing `editor`'s write lock. Returns the disposer. */
export function announceWriteLocks(
  editor: Pick<DocxEditorInstance, 'on' | 'snapshot' | 'surface'>,
  translate: () => EditorTranslate | undefined
): () => void {
  // The surface's host element is the editor's container while a document is mounted.
  const announcer = createEditorAnnouncer(() => {
    const host = editor.surface?.hostElement() ?? null;
    return host?.isConnected ? host : null;
  });
  let announced: EditorWriteLockCode | null = null;
  let queued = false;
  let stopped = false;
  // Read the snapshot after the event, never inside it. A change event can fire while a remote
  // change still publishes, and a snapshot read there cleared the caret move that the
  // collaboration session reports for that change. The adapters also read in a microtask.
  const schedule = (): void => {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!stopped) check();
    });
  };
  const check = (): void => {
    const lock = editor.snapshot().writeLock ?? null;
    const code = lock?.code ?? null;
    if (code === announced) return;
    announced = code;
    if (!lock) return;
    const key = writeLockMessageKey(lock.code);
    const translated = translate()?.(key);
    announcer.announce(
      translated && translated !== key ? translated : (en.writeLock[lock.code] ?? lock.reason)
    );
  };
  const stops = [editor.on('selectionChange', schedule), editor.on('change', schedule)];
  return () => {
    stopped = true;
    for (const stop of stops) stop();
    announcer.dispose();
  };
}
