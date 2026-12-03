// What the reader learns when a content control lock refuses a Backspace or a Delete.
//
// A lock (`w:lock`, CT_Lock, ECMA-376 §17.5.2.23) can refuse a deletion: `sdtLocked` keeps the
// control, and `sdtContentLocked` keeps the control and its content. The refusal goes to
// `snapshot().lastRejection` and to the host's diagnostics, but the page does not change, so
// the key looked broken. The editor's polite live region (`editor-announcer.ts`) now says
// that the content is locked, in the reader's language.
//
// A paragraph that cannot join the table after it while suggesting (`section-break-edits.ts`)
// is announced the same way, because Delete there also leaves the page as it was.
//
// Only a deletion key or a deletion input event announces, and only for a refusal that the
// event itself published: the refusal counter selects it, so an earlier refusal that is still
// in the snapshot never shows again. Typing refusals stay silent, as the clipboard refusal
// display describes.

import { en } from '@docx-editor.dev/i18n';
import { createEditorAnnouncer } from './editor-announcer.ts';
import { TABLE_JOIN_SUGGESTING_REFUSAL } from './section-break-edits.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';

/** The refusal that a content control lock publishes (`command-protection.ts`). */
const CONTENT_LOCKED_REASON = 'this content is locked';

/** The deletion refusals that are announced, with their message keys and English text. */
const ANNOUNCED: ReadonlyMap<string, { readonly key: string; readonly english: string }> = new Map([
  [
    CONTENT_LOCKED_REASON,
    { key: 'disabledReason.contentLocked', english: en.disabledReason.contentLocked },
  ],
  [
    TABLE_JOIN_SUGGESTING_REFUSAL,
    { key: 'disabledReason.suggestingTableJoin', english: en.disabledReason.suggestingTableJoin },
  ],
]);

const DELETION_KEYS: ReadonlySet<string> = new Set(['Backspace', 'Delete']);
const DELETION_INPUTS: ReadonlySet<string> = new Set([
  'deleteContentBackward',
  'deleteContentForward',
  'deleteWordBackward',
  'deleteWordForward',
]);

function isDeletion(event: Event): boolean {
  if ('key' in event && typeof event.key === 'string') return DELETION_KEYS.has(event.key);
  if ('inputType' in event && typeof event.inputType === 'string')
    return DELETION_INPUTS.has(event.inputType);
  return false;
}

/** The announcer of locked deletions for one surface. */
export function createLockedDeletionFeedback(
  container: HTMLElement,
  translate: () => PaginatedSurfaceOptions['translate'],
  refusals: Pick<PaginatedSurface, 'refusalCount' | 'refusalSince'>
) {
  const announcer = createEditorAnnouncer(() => (container.isConnected ? container : null));
  return {
    /** Run the handler of one key or input event, and announce a lock that refused it. */
    around(event: Event, dispatch: () => void): void {
      if (!isDeletion(event)) return dispatch();
      const before = refusals.refusalCount();
      dispatch();
      const reason = refusals.refusalSince(before);
      const message = reason === null ? undefined : ANNOUNCED.get(reason);
      if (!message) return;
      const translated = translate()?.(message.key);
      announcer.announce(translated && translated !== message.key ? translated : message.english);
    },
    dispose: () => announcer.dispose(),
  };
}
