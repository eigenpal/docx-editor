// KEYS THAT AN INPUT METHOD OWNS.
//
// While a composition is active, Backspace and Delete edit the composed text, Enter commits
// it, and Escape cancels it. A keydown handler that also acts on such a key runs it twice: a
// dialog submits before the conversion is committed, or a popup closes when the user only
// cancelled the composition. Engines flag these keys with `isComposing`.
//
// Safari sends the key that commits a composition AFTER `compositionend`, with `keyCode` 229
// and `isComposing` false. Only the first keydown after `compositionend` can be that key, so
// a capture-phase listener on the document's window classifies each keydown once, before any
// handler on the document or below it sees the key. A commit Enter, Escape, Backspace, or Delete is the input method's. A commit Tab or
// arrow key still does its own action, as it does in Chromium, which sends that key again
// with its own `keyCode` after `compositionend`. Any other `keyCode` 229 key is the page's:
// some input methods report every key as 229 while they are not composing.

import { hostDocumentOf, isDomNode } from './host-realm.ts';

/**
 * How long after `compositionend` a `keyCode` 229 keydown is the key that committed the
 * composition.
 */
const COMMIT_KEY_MS = 500;

/** The input types that belong to an active IME composition. */
export const COMPOSITION_INPUT_TYPES: ReadonlySet<string> = new Set([
  'insertCompositionText',
  'deleteCompositionText',
  'insertFromComposition',
  'deleteByComposition',
]);

/** The commit keys whose whole effect belongs to the input method. */
const INPUT_METHOD_COMMIT_KEYS: ReadonlySet<string> = new Set([
  'Enter',
  'Escape',
  'Backspace',
  'Delete',
]);

/** The documents that classify their keydowns, with the time their last composition ended. */
const compositionEndedAt = new WeakMap<Document, number>();
/** The keydowns that committed a composition (the Safari form). */
const commitKeys = new WeakSet<Event>();

/**
 * Classify every keydown in `doc` from now on. Idempotent. The listeners stay for the
 * document's lifetime: they hold no editor state.
 *
 * A surface calls it for the document it is created in. {@link isComposingKeyEvent} calls it
 * for the document of each event it reads, so a surface moved to another window is tracked
 * from its first keydown there.
 *
 * @internal
 */
export function trackInputMethodCommits(doc: Document): void {
  if (compositionEndedAt.has(doc)) return;
  compositionEndedAt.set(doc, Number.NEGATIVE_INFINITY);
  // The window's capture phase runs first, ahead of capture listeners on the document.
  const target: Pick<Document, 'addEventListener'> = doc.defaultView ?? doc;
  target.addEventListener(
    'compositionend',
    (event) => compositionEndedAt.set(doc, event.timeStamp),
    true
  );
  target.addEventListener(
    'keydown',
    (event) => {
      // Event times, not the clock now: work done on `compositionend` must not count against
      // the window. Any keydown closes it, so a second press is the user's again.
      const ended = compositionEndedAt.get(doc) ?? Number.NEGATIVE_INFINITY;
      if (
        !event.isComposing &&
        event.keyCode === 229 &&
        INPUT_METHOD_COMMIT_KEYS.has(event.key) &&
        event.timeStamp - ended <= COMMIT_KEY_MS
      )
        commitKeys.add(event);
      compositionEndedAt.set(doc, Number.NEGATIVE_INFINITY);
    },
    true
  );
}

/**
 * Whether an input method owns this keydown, so a keydown handler must leave it alone: a
 * composition is active (`isComposing`), or it is the Enter, Escape, Backspace, or Delete that
 * committed a composition just before (Safari sends that key after `compositionend`).
 *
 * Shared adapter glue for Enter and Escape in dialog and widget inputs, not for hosts. Pass
 * the native event (`event.nativeEvent` in React).
 *
 * @internal
 */
export function isComposingKeyEvent(event: KeyboardEvent): boolean {
  // Track the event's document before anything else, so a later commit key there is classified.
  const target = event.target;
  if (isDomNode(target)) trackInputMethodCommits(hostDocumentOf(target));
  return event.isComposing || commitKeys.has(event);
}
