// Announce the write lock (`snapshot().writeLock`) through the editor's polite live region
// (`editor-announcer.ts`), in the reader's language.
//
// A screen reader user hears why edits stop working when the lock starts or changes: the
// viewing mode, a preview, protection, or a caret that enters a generated table of contents.
// The lock ending is silent, as is a lock that stays the same. The packaged notice is visual
// only, so the reader hears each state once.

import { en } from '@docx-editor.dev/i18n';
import type { EditorWriteLockCode } from '../contracts/editor-write-lock.ts';
import { createEditorAnnouncer } from './editor-announcer.ts';
import type { EditorTranslate } from './docx-editor-host-config.ts';
import { createWriteLockRead, type WriteLockInputs } from './write-lock.ts';

/** The catalogue key of a lock's message. Chrome uses the same keys. */
export function writeLockMessageKey(code: EditorWriteLockCode): `writeLock.${EditorWriteLockCode}` {
  return `writeLock.${code}`;
}

/** The editor's state ticks: every document change and selection report. */
export interface WriteLockTicks {
  onStateTick(handler: () => void): () => void;
}

/** Start announcing the editor's write lock. Returns the disposer. */
export function announceWriteLocks(
  translate: () => EditorTranslate | undefined,
  ticks: WriteLockTicks,
  inputs: () => WriteLockInputs
): () => void {
  // The surface's host element is the editor's container while a document is mounted.
  const announcer = createEditorAnnouncer(() => {
    const host = inputs().surface?.hostElement() ?? null;
    return host?.isConnected ? host : null;
  });
  const lockOf = createWriteLockRead();
  let announced: EditorWriteLockCode | null = null;
  let queued = false;
  let stopped = false;
  // Read the lock after the event, never inside it, and never through `snapshot()`. A snapshot
  // read inside a change event cleared the caret move that the collaboration session reports
  // for a remote change, and a snapshot read on each tick landed buffered typing at once.
  const schedule = (): void => {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!stopped) check();
    });
  };
  // A published read, as `snapshot().writeLock` is: the check describes the last finished
  // layout and never runs a pending pass. A range probe reads the layout's reading order, so a
  // plain read finished the whole background pass in this microtask, before the edit's first
  // frame. Only a probe that actually asks for layout needs a follow-up notification.
  const check = (): void => {
    const current = inputs();
    const lock = current.surface
      ? current.surface.readPublished(() => lockOf(current), 'onLayoutRead')
      : lockOf(current);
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
  const stop = ticks.onStateTick(schedule);
  return () => {
    stopped = true;
    stop();
    announcer.dispose();
  };
}
