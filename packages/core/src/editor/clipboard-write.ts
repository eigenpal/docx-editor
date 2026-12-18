// Writing text to the system clipboard, for the `copy` and `cut` commands.
//
// This is the one effect `execEditorCommand` performs outside the surface, and it is
// isolated here rather than inlined so that the switch stays a list of surface calls and
// this file carries the reasoning about why the effect is safe to fire and forget.
//
// WRITE, NOT READ. Clipboard write is gated on a user gesture but never prompts, so the
// engine can own it. Clipboard READ prompts in Chrome and is refused outright by Firefox
// and Safari, which is why `paste` takes its text as an argument instead — see the command
// docs in `contracts/editor.ts`.

import { forgetEditorCopy, rememberEditorCopy } from './clipboard-editor-copy.ts';
import {
  cancelDeferredClipboardWrite,
  writeClipboardPlainFirst,
  writeDeferredClipboardHtml,
} from './clipboard-deferred-write.ts';
import { hostWindowOf } from './host-realm.ts';

/**
 * Put `text` on the system clipboard, if this environment has one.
 *
 * Returns nothing and never throws. The promise is deliberately not surfaced: by the time
 * it settles, `cut` has already deleted the selection, and failing the command on a late
 * clipboard rejection would report a document edit as not having happened when it did.
 *
 * A missing `navigator.clipboard` — an insecure origin, a non-browser host running the
 * engine headless — is a no-op rather than an error, for the same reason: the caller asked
 * the document a question, and the document answered.
 *
 * `view` is the window the editor is mounted in. Its clipboard is the one with focus when the
 * editor lives in a pop-out window; the opener's rejects the write there.
 *
 * The window remembers the text as the editor's last copy only once the write lands, for a
 * menu Paste that the browser will not let read the clipboard (`clipboard-editor-copy.ts`).
 * A refused write forgets the previous copy, because the clipboard content is then unknown.
 */
export function writeClipboardText(text: string, view?: Window): void {
  // A newer write replaces a large copy whose HTML is still building.
  cancelDeferredClipboardWrite(view);
  writePlainText(text, view);
}

/** `writeClipboardText` without the cancel, for the fallback of an earlier write. */
function writePlainText(text: string, view?: Window): void {
  if (text === '') {
    forgetEditorCopy(view);
    return;
  }
  const clipboard = (view ?? globalThis).navigator?.clipboard;
  if (!clipboard?.writeText) {
    forgetEditorCopy(view);
    return;
  }
  try {
    // `void` the promise explicitly: a rejected clipboard write must not surface as an
    // unhandled rejection in the host's console for something the user cannot act on.
    void clipboard.writeText(text).then(
      () => rememberEditorCopy(view, { text, html: null }),
      () => forgetEditorCopy(view)
    );
  } catch {
    // Some environments throw synchronously rather than rejecting. Same answer.
    forgetEditorCopy(view);
  }
}

/**
 * Put both clipboard flavours on the system clipboard, same never-throws contract.
 *
 * Both payloads are built by the caller BEFORE this runs — Safari requires `ClipboardItem`
 * payloads resolvable inside the user gesture. Where `ClipboardItem` or `write` is missing
 * (Firefox behind a flag, headless hosts), the plain text still lands via `writeText`;
 * the richer flavour is an enhancement, never the difference between copy working and not.
 * The window remembers what landed, as `writeClipboardText` does.
 */
export function writeClipboardRich(text: string, html: string | null, view?: Window): void {
  writeRich(text, html, view);
}

function writeRich(text: string, html: string | null, view?: Window, source?: object): void {
  if (text === '' && (html === null || html === '')) return;
  cancelDeferredClipboardWrite(view);
  // One window for all of it: a clipboard rejects a `ClipboardItem` or `Blob` from another.
  const realm = (view ?? globalThis) as Window & {
    ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem;
    Blob?: typeof Blob;
  };
  const clipboard = realm.navigator?.clipboard;
  if (!clipboard) {
    forgetEditorCopy(view);
    return;
  }
  const ClipboardItemCtor = realm.ClipboardItem;
  const BlobCtor = realm.Blob;
  if (html && clipboard.write && ClipboardItemCtor && BlobCtor) {
    try {
      const item = new ClipboardItemCtor({
        'text/plain': new BlobCtor([text], { type: 'text/plain' }),
        'text/html': new BlobCtor([html], { type: 'text/html' }),
      });
      void clipboard.write([item]).then(
        () => rememberEditorCopy(view, { text, html }, source),
        // The fallback belongs to this write: it must not cancel a newer large copy.
        () => writePlainText(text, view)
      );
      return;
    } catch {
      // Fall through to the plain write below.
    }
  }
  writeClipboardText(text, view);
}

/**
 * Put the flavours of a copy command on the clipboard: both now, or, for a large copy whose
 * HTML is still building (`pendingHtml`), the plain text now and both when the HTML is ready.
 * The plain write runs inside the user gesture, so it lands where a later write is refused.
 * Same never-throws contract as `writeClipboardRich`.
 */
export function writeClipboardFlavours(
  flavours: {
    readonly text: string;
    readonly html: string | null;
    readonly pendingHtml?: Promise<string | null>;
  },
  view?: Window
): void {
  if (flavours.pendingHtml && view) {
    writeClipboardPlainFirst(view, flavours);
    writeDeferredClipboardHtml(view, flavours.text, flavours.pendingHtml, { textWhenNoHtml: true });
    return;
  }
  writeRich(flavours.text, flavours.html, view, flavours);
}

/**
 * Write `text` to the clipboard of the editor's window, for chrome such as a Copy link button.
 *
 * The editor remembers the text once the write lands, so a later menu Paste whose clipboard
 * read the browser refuses pastes this text, as the keyboard paste does. Host chrome that
 * writes the clipboard while the editor is open should use this function too.
 *
 * @param owner - A node in the editor's window, such as the viewport element.
 * @param text - The text to write.
 * @throws The browser's error when it refuses the write.
 * @public
 */
export async function writeTextToClipboard(owner: Node | null, text: string): Promise<void> {
  const view = hostWindowOf(owner);
  cancelDeferredClipboardWrite(view);
  try {
    await view.navigator.clipboard.writeText(text);
  } catch (error) {
    forgetEditorCopy(view);
    throw error;
  }
  rememberEditorCopy(view, { text, html: null });
}
