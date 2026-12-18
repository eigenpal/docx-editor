// The clipboard write of a large copy, whose HTML flavor is built after the copy event.
//
// A copy builds a fragment package and interop HTML for the selection
// (`clipboard-copy-payload.ts`). Over a long selection that took several hundred milliseconds
// inside the copy event, because a `copy` event takes its data only while it runs. A large copy
// now puts plain text on the clipboard at once and builds the HTML in later tasks. The editor
// then replaces the clipboard content with both flavors through the asynchronous Clipboard
// API. A `ClipboardItem` takes a promise for its data, so the write starts inside the user
// gesture and completes when the HTML is ready.
//
// A paste before the HTML is ready gets the plain text. Any newer clipboard action in the
// window cancels the pending build and write: another copy or cut, also one that refuses, an
// editor clipboard write (`clipboard-write.ts`), or a window that loses focus or is hidden.
// The clipboard then keeps what the newer action wrote.
//
// Browser limits that the code depends on:
// - Some browsers refuse a Clipboard API write while a `copy` event dispatches, and accept it
//   in the next task. The event lane starts its write there (`afterEvent`).
// - A browser that runs one clipboard write at a time can drop the plain write of a copy
//   command for the later write. The command lane therefore writes the text as both flavors
//   when the HTML build gives nothing (`textWhenNoHtml`), so the text always lands.
// - A cancel after the browser took the HTML cannot stop that write.
// - A browser without `ClipboardItem` never defers: it copies as before.

import { escapeHtml, type CopyFlavours } from './clipboard-copy-payload.ts';
import { forgetEditorCopy, rememberEditorCopy } from './clipboard-editor-copy.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

type ClipboardRealm = Window & {
  ClipboardItem?: new (items: Record<string, Blob | Promise<Blob>>) => ClipboardItem;
  Blob?: typeof Blob;
};

/** What a newer clipboard action stops: the pending build and the pending write. */
interface PendingCopy {
  cancelled: boolean;
}

/** The pending copy of each window. A newer clipboard action cancels it. */
const pendingCopies = new WeakMap<Window, PendingCopy>();
/** Windows whose cancel listeners are bound. They live as long as the window. */
const watched = new WeakSet<Window>();

/** The error a cancelled build stops with. It is an answer, not a failure to report. */
export class CancelledCopyError extends Error {
  constructor() {
    super('docx-editor: a newer clipboard action replaced this copy');
    this.name = 'CancelledCopyError';
  }
}

/**
 * Cancel on a newer copy or cut in the window (capture, before its handlers run), and when the
 * window loses focus or is hidden: another application can then own the clipboard.
 */
function watch(view: Window): void {
  if (watched.has(view)) return;
  watched.add(view);
  const cancel = (): void => cancelDeferredClipboardWrite(view);
  const doc = view.document;
  view.addEventListener('blur', cancel);
  view.addEventListener('pagehide', cancel);
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') cancel();
  });
  doc.addEventListener('copy', cancel, true);
  doc.addEventListener('cut', cancel, true);
}

/** Whether `view` can write both flavors later, so a copy may defer its HTML. */
export function canDeferClipboardHtml(view: Window | undefined): boolean {
  const realm = view as ClipboardRealm | undefined;
  return (
    typeof realm?.ClipboardItem === 'function' &&
    typeof realm.Blob === 'function' &&
    typeof realm.navigator?.clipboard?.write === 'function'
  );
}

/** Cancel the pending copy of `view`, for a newer clipboard action. */
export function cancelDeferredClipboardWrite(view: Window | undefined): void {
  if (!view) return;
  const pending = pendingCopies.get(view);
  if (pending) pending.cancelled = true;
  pendingCopies.delete(view);
}

/**
 * Write `text` and the HTML that `html` resolves to, when it resolves.
 *
 * Call it inside the user gesture, after the plain text is on the clipboard: the copy event
 * set it, or the command wrote it. A failed or cancelled write leaves that text, or what a
 * newer action wrote. The window remembers what landed, for a menu Paste
 * (`clipboard-editor-copy.ts`). Never throws.
 *
 * From a `copy` or `cut` event, pass `afterEvent`: the write then starts in the next task.
 * Some browsers refuse a Clipboard API write while the event dispatches, but accept it in a
 * task right after the gesture. Pass `textWhenNoHtml` when nothing else put the text on the
 * clipboard for sure: a build that gives no HTML then writes the text as both flavors.
 */
export function writeDeferredClipboardHtml(
  view: Window,
  text: string,
  html: Promise<string | null>,
  options: { readonly afterEvent?: boolean; readonly textWhenNoHtml?: boolean } = {}
): void {
  const realm = view as ClipboardRealm;
  const clipboard = realm.navigator?.clipboard;
  const ItemCtor = realm.ClipboardItem;
  const BlobCtor = realm.Blob;
  if (!clipboard?.write || !ItemCtor || !BlobCtor) {
    cancelDeferredClipboardWrite(view);
    return;
  }
  // The build registered its copy (`copyFlavoursForClipboard`); a write without one starts it.
  let pending = pendingCopies.get(view);
  if (!pending) {
    pending = { cancelled: false };
    pendingCopies.set(view, pending);
  }
  const copy = pending;
  watch(view);
  if (options.afterEvent) {
    view.setTimeout(() => {
      if (!copy.cancelled) startWrite(view, copy, text, html, options.textWhenNoHtml === true);
    }, 0);
    return;
  }
  startWrite(view, copy, text, html, options.textWhenNoHtml === true);
}

/** Start the write of both flavors for the pending `copy`. */
function startWrite(
  view: Window,
  copy: PendingCopy,
  text: string,
  html: Promise<string | null>,
  textWhenNoHtml: boolean
): void {
  const realm = view as ClipboardRealm;
  const clipboard = realm.navigator.clipboard;
  const ItemCtor = realm.ClipboardItem!;
  const BlobCtor = realm.Blob!;
  let built: string | null = null;
  // Rejects when the HTML failed or a newer action cancelled the copy: the browser then
  // writes nothing, and the clipboard keeps the plain text or the newer content.
  const htmlBlob = html.then((value) => {
    if (copy.cancelled) throw new CancelledCopyError();
    if (value === null) {
      if (!textWhenNoHtml) throw new Error('docx-editor: the copy has no HTML flavor');
      return new BlobCtor([plainHtmlOf(text)], { type: 'text/html' });
    }
    built = value;
    return new BlobCtor([value], { type: 'text/html' });
  });
  // The plain flavor waits for the HTML, so both land together.
  const textBlob = htmlBlob.then(() => new BlobCtor([text], { type: 'text/plain' }));
  // A rejected promise is the write's answer, not an unhandled rejection.
  htmlBlob.catch(() => undefined);
  textBlob.catch(() => undefined);
  const settled = (): void => {
    if (pendingCopies.get(view) === copy) pendingCopies.delete(view);
  };
  try {
    const item = new ItemCtor({ 'text/plain': textBlob, 'text/html': htmlBlob });
    void clipboard.write([item]).then(
      () => {
        settled();
        if (!copy.cancelled) rememberEditorCopy(view, { text, html: built }, html);
      },
      () => settled()
    );
  } catch {
    settled();
  }
}

/** `text` as HTML with no formatting: one paragraph per line, so a paste keeps its font. */
function plainHtmlOf(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

/**
 * Put `text` on the clipboard of `view` at once, for a copy command whose HTML comes later.
 * The window remembers it when it lands; a refused write forgets the previous copy.
 */
export function writeClipboardPlainFirst(
  view: Window,
  flavours: Pick<CopyFlavours, 'text' | 'html'>
): void {
  const { text } = flavours;
  const clipboard = view.navigator?.clipboard;
  if (!clipboard?.writeText) {
    forgetEditorCopy(view);
    return;
  }
  const copy = pendingCopies.get(view);
  try {
    void clipboard.writeText(text).then(
      () => {
        // Remember the text only while its copy is still pending: a newer action, or the
        // write of both flavours, owns the clipboard otherwise.
        // The pending copy has no HTML. Preserve its window-local identity
        // for an immediate native Paste, as on a copy or cut event.
        if (copy && pendingCopies.get(view) === copy)
          rememberEditorCopy(view, flavours.html ? { text, html: null } : flavours);
      },
      () => forgetEditorCopy(view)
    );
  } catch {
    forgetEditorCopy(view);
  }
}

/** The copy reader of each surface that can defer its HTML; see `copyFlavoursForClipboard`. */
const readers = new WeakMap<PaginatedSurface, (deferHtml?: () => Promise<void>) => CopyFlavours>();

/** Register the copy reader that a mounted surface answers with. */
export function registerClipboardCopyReader(
  surface: PaginatedSurface,
  read: (deferHtml?: () => Promise<void>) => CopyFlavours
): void {
  readers.set(surface, read);
}

/** A task in `view`, after the current one. */
function nextTask(view: Window): Promise<void> {
  return new Promise((resolve) => {
    const Channel = (view as Window & typeof globalThis).MessageChannel;
    if (typeof Channel !== 'function') {
      view.setTimeout(resolve, 0);
      return;
    }
    const channel = new Channel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/**
 * The flavours a copy or cut writes. Where `view` can write the HTML later, a large selection
 * answers `pendingHtml` instead of `html` (`clipboard-copy-payload.ts`); elsewhere this is
 * a synchronous read that still identifies a local copy. A newer clipboard action stops the build between tasks.
 */
export function copyFlavoursForClipboard(
  surface: PaginatedSurface,
  view: Window | undefined
): CopyFlavours {
  const read = readers.get(surface);
  if (!read) return surface.copyFlavours();
  if (!view || !canDeferClipboardHtml(view)) return read();
  cancelDeferredClipboardWrite(view);
  const copy: PendingCopy = { cancelled: false };
  pendingCopies.set(view, copy);
  watch(view);
  // The first wait lets the frame after the copy paint; later waits only yield to input.
  let painted = false;
  const flavours = read(async () => {
    if (painted) await nextTask(view);
    else {
      painted = true;
      await new Promise<void>((resolve) =>
        view.requestAnimationFrame(() => void nextTask(view).then(resolve))
      );
    }
    if (copy.cancelled) throw new CancelledCopyError();
  });
  // A copy that does not defer has nothing pending.
  if (!flavours.pendingHtml && pendingCopies.get(view) === copy) pendingCopies.delete(view);
  return flavours;
}
