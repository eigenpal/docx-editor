// Tell the reader why the editor refused an action, in one place: the `refusal` event and the
// editor's polite live region.
//
// A refused key, paste, or toolbar command changed nothing, and nothing said why: the reason
// stayed in `snapshot().lastRejection`. Each refused action of the reader now fires `refusal`,
// which the packaged chrome shows as a short notice, and the editor announces the translated
// reason once.
//
// Three kinds of refusal stay out, so the reader hears each reason once:
// - a refusal while a write lock is set. The write-lock notice and its announcement
//   (`write-lock-announcer.ts`) already say why edits stop at the selection. A refusal in the
//   pages with another reason, such as a refused row move from a table control, is still
//   announced, but it fires no event: the packaged notice does not show over the write-lock
//   notice.
// - a refusal that says there was nothing to do, such as `nothing to undo`. The editor
//   ignores such a key.
// - a picture or chart clipboard refusal, which the packaged chrome shows in a dialog
//   (`clipboard-refusal-display.ts`).
//
// The same announcement does not repeat while its region is still up: typing into a locked
// region refuses each key, and the reader hears the reason once.

import { createT, en, localizeDisabledReason } from '@docx-editor.dev/i18n';
import type { EditorRefusalEvent } from '../contracts/editor.ts';
import type { EditorCommand } from '../contracts/editor.ts';
import type { ExecResult } from '../contracts/types.ts';
import { shownClipboardRefusal } from './clipboard-refusal-display.ts';
import type { EditorTranslate } from './docx-editor-host-config.ts';
import { createEditorAnnouncer } from './editor-announcer.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { announceWriteLocks, type WriteLockTicks } from './write-lock-announcer.ts';
import { createWriteLockRead, type WriteLockInputs } from './write-lock.ts';

/** Refusals that only say there was nothing to do. */
const SILENT_REFUSALS: ReadonlySet<string> = new Set(['nothing to undo', 'nothing to redo']);
/**
 * `exec()` codes that say the call itself was wrong: a target that does not exist, or
 * arguments that do not fit. Packaged chrome never sends such a call, and a host reads the
 * result, so the reader is not told.
 */
const MISUSE_CODES: ReadonlySet<string> = new Set([
  'notFound',
  'ambiguous',
  'typeMismatch',
  'kindMismatch',
  'invalidArgs',
]);
/** How long the same announcement does not repeat. The region stays this long. */
const REPEAT_QUIET_MS = 7000;

const englishT = createT(en);

/** The editor's events: its state ticks, and the `refusal` emitter. */
export interface RefusalNoticeEvents extends WriteLockTicks {
  emitRefusal(event: EditorRefusalEvent): void;
}

/** The editor methods the notices watch. */
interface WatchedEditor {
  exec(command: EditorCommand, options?: never): ExecResult;
  getDocumentHandle(): { readonly revision: number };
}

/**
 * Start the write-lock announcer and the refusal notices of one editor. Pass `report` to the
 * surface as `onInputRefusal`, and call `watch` once with the editor to report its refused
 * `exec()` calls.
 */
export function startEditorNotices(
  host: { translate(): EditorTranslate | undefined },
  events: RefusalNoticeEvents,
  inputs: () => WriteLockInputs,
  /** Whether an editing API batch runs on this editor now (`editor-diagnostics.ts`). */
  batches: { automating(): boolean },
  now: () => number = () => Date.now()
) {
  const translate = () => host.translate();
  const stopWriteLocks = announceWriteLocks(translate, events, inputs);
  const announcer = createEditorAnnouncer(() => {
    const element = inputs().surface?.hostElement() ?? null;
    return element?.isConnected ? element : null;
  });
  const lockOf = createWriteLockRead();
  let announced: { readonly text: string; readonly at: number } | null = null;
  let execDepth = 0;
  /**
   * The surface refusal count at the last report. A surface refusal can reach both paths, such
   * as typing that lands inside an `exec()` call, and the reader hears it once.
   */
  let reportedCount = -1;
  /** The mounted surface: the one `watch` reads, or the write-lock inputs' surface before. */
  let surfaceOf = (): PaginatedSurface | null => inputs().surface;

  const translated = (reason: string): string => {
    const hostT = translate();
    const t = ((key: string, params?: Record<string, string | number>) => {
      const own = hostT?.(key, params);
      return own && own !== key ? own : englishT(key as never, params);
    }) as Parameters<typeof localizeDisabledReason>[1];
    return localizeDisabledReason(reason, t) ?? reason;
  };

  /** `count` is the surface refusal count when the refusal came from the surface. */
  const report = (reason: string, source: EditorRefusalEvent['source'], count?: number): void => {
    if (count !== undefined) {
      if (count === reportedCount) return;
      reportedCount = count;
    }
    if (SILENT_REFUSALS.has(reason) || shownClipboardRefusal(reason)) return;
    const lock = lockOf(inputs());
    // Under a write lock, only a refusal in the pages with another reason is still said.
    if (lock && (source === 'command' || lock.reason === reason)) return;
    const text = translated(reason);
    const at = now();
    if (!announced || announced.text !== text || at - announced.at >= REPEAT_QUIET_MS) {
      announced = { text, at };
      announcer.announce(text);
    }
    if (!lock) events.emitRefusal({ reason, source });
  };

  return {
    /** Report the refusal of a key, typing, or clipboard event in the pages. */
    report: (reason: string): void => report(reason, 'input', surfaceOf()?.refusalCount()),
    /**
     * Report each refused `exec()` call of `editor` outside an editing API batch: a result
     * that is not `ok`, or a command that changed nothing while the surface published a
     * refusal (`undo` reports success and publishes its refusal on the surface).
     */
    watch(editor: WatchedEditor, surface: () => PaginatedSurface | null): void {
      surfaceOf = surface;
      const execNow = editor.exec;
      editor.exec = function exec(this: unknown, ...args: Parameters<WatchedEditor['exec']>) {
        if (execDepth > 0 || batches.automating()) return execNow.apply(this, args);
        const mounted = surface();
        const before = mounted?.refusalCount() ?? 0;
        const revision = editor.getDocumentHandle().revision;
        execDepth += 1;
        let result: ExecResult;
        try {
          result = execNow.apply(this, args);
        } finally {
          execDepth -= 1;
        }
        const refused = !result.ok
          ? MISUSE_CODES.has(result.code)
            ? null
            : result.reason
          : editor.getDocumentHandle().revision === revision
            ? (mounted?.refusalSince(before) ?? null)
            : null;
        const count = mounted?.refusalCount();
        if (refused) report(refused, 'command', count !== before ? count : undefined);
        return result;
      } as WatchedEditor['exec'];
    },
    stop(): void {
      stopWriteLocks();
      announcer.dispose();
    },
  };
}
