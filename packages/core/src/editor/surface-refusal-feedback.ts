// What the reader learns when the editor refuses a key, typing, or a clipboard action in the
// pages. Typing lands later than its key, so its flush reports through `typed`.
//
// A refusal goes to `snapshot().lastRejection` and to the host's diagnostics, but the page
// does not change, so the key looks broken. This module runs each key, input, and clipboard
// handler, and reads the refusal that the event itself published: the refusal counter selects
// it, so an earlier refusal that is still in the snapshot never shows again. An event that
// changed the document is not refused, even when one lane refused it before another took it.
//
// The editor facade passes `onInputRefusal`, and shows and announces each refusal in one place
// (`editor-refusal-notices.ts`). A bare surface without that handler keeps one announcement of
// its own: a content control lock (`w:lock`, CT_Lock, ECMA-376 §17.5.2.23) that refuses a
// Backspace or a Delete says that the content is locked, in the reader's language.

import { en } from '@docx-editor.dev/i18n';
import { createEditorAnnouncer } from './editor-announcer.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';

/** The refusal that a content control lock publishes (`command-protection.ts`). */
const CONTENT_LOCKED_REASON = 'this content is locked';
const MESSAGE_KEY = 'disabledReason.contentLocked';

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

/** The clipboard handlers of the pages. */
interface ClipboardHandlers {
  readonly onCopy: (event: ClipboardEvent) => void;
  readonly onCut: (event: ClipboardEvent) => void;
  readonly onPaste: (event: ClipboardEvent) => void;
}

/** The refusal feedback of one surface. */
export function createRefusalFeedback(
  container: HTMLElement,
  translate: () => PaginatedSurfaceOptions['translate'],
  refusals: Pick<PaginatedSurface, 'refusalCount' | 'refusalSince'>,
  session: { packageRevision(): number },
  options: Pick<PaginatedSurfaceOptions, 'onInputRefusal'>
) {
  const { onInputRefusal } = options;
  const revision = () => session.packageRevision();
  const announcer = createEditorAnnouncer(() => (container.isConnected ? container : null));
  /** A bare surface announces only a deletion that a content control lock refused. */
  const announceLockedDeletion = (reason: string, event: Event): void => {
    if (reason !== CONTENT_LOCKED_REASON || !isDeletion(event)) return;
    const translated = translate()?.(MESSAGE_KEY);
    announcer.announce(
      translated && translated !== MESSAGE_KEY ? translated : en.disabledReason.contentLocked
    );
  };
  /** The refusal count at the last report, so a nested run and its caller report it once. */
  let reported = -1;
  const around = (event: Event | null, dispatch: () => void): void => {
    const before = refusals.refusalCount();
    const start = revision();
    dispatch();
    const reason = refusals.refusalSince(before);
    if (reason === null || revision() !== start || refusals.refusalCount() === reported) return;
    reported = refusals.refusalCount();
    if (onInputRefusal) onInputRefusal(reason);
    else if (event) announceLockedDeletion(reason, event);
  };
  return {
    /** Run the handler of one key or input event, and report a refusal that it published. */
    around,
    /**
     * Land buffered typing, and report a refusal that it published. Typing lands after its
     * key event, on a timer or at the next flush point.
     */
    typed: (land: () => void): void => around(null, land),
    /** The clipboard handlers, each run through {@link around}. */
    clipboard: (handlers: ClipboardHandlers): ClipboardHandlers => ({
      onCopy: (event) => around(event, () => handlers.onCopy(event)),
      onCut: (event) => around(event, () => handlers.onCut(event)),
      onPaste: (event) => around(event, () => handlers.onPaste(event)),
    }),
    dispose: () => announcer.dispose(),
  };
}
