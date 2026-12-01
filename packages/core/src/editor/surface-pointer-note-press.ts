// The press on a painted note number, split from `surface-pointer.ts`.
//
// A double click navigates: a body citation opens its note, and the note's own mark returns
// to the body. Both are run characters (footnoteReference / endnoteReference, CT_FtnEdnRef;
// footnoteRef / endnoteRef, CT_Empty; ECMA-376 Part 1, 17.11.14, 17.11.7, 17.11.13, and
// 17.11.6), so one press takes the ordinary lane and puts the caret beside the mark in its own
// story. Text typed after one click then stays in that story instead of going into the note.

import type { ViewScope } from '../contracts/editor-scope.ts';
import { isElementNode } from './host-realm.ts';
import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { MULTI_CLICK_SLOP_PX } from './surface-multi-click.ts';

/**
 * Where a double click on a note number goes: `enter` opens a note, and `exit` returns to the
 * body.
 *
 * @internal
 */
export type NoteNavigation =
  { readonly kind: 'enter'; readonly scopeId: string } | { readonly kind: 'exit' };

/**
 * The note number under an event target, as a key that names its kind and note: a body
 * reference (`ref:footnote:1`) or the mark at the start of a note (`mark:footnote:1`). Null when
 * the target is not on a note number.
 */
export function noteNumberKey(target: EventTarget | null): string | null {
  if (!isElementNode(target)) return null;
  const refScope = target.closest<HTMLElement>('[data-docx-note-ref]')?.dataset.docxNoteScope;
  if (refScope) return `ref:${refScope}`;
  const mark = target.closest<HTMLElement>('[data-docx-note-mark-back]');
  return mark ? `mark:${mark.dataset.docxNoteScope ?? ''}` : null;
}

/**
 * The navigation that a double click on a note number asks for: a body reference opens its
 * note, and the mark at the start of a note returns to the body. Null when the target is not
 * on a note number. With `activeScope`, also null when the editor is already where the
 * navigation goes, so a second path for the same double click does not navigate twice.
 */
export function noteNavigationAt(
  target: EventTarget | null,
  activeScope?: ViewScope
): NoteNavigation | null {
  const key = noteNumberKey(target);
  if (key === null) return null;
  if (key.startsWith('ref:')) {
    const scopeId = key.slice('ref:'.length);
    const there = activeScope?.kind === 'note' && activeScope.id === scopeId;
    return there ? null : { kind: 'enter', scopeId };
  }
  return activeScope && activeScope.kind !== 'note' ? null : { kind: 'exit' };
}

/**
 * What a primary press on the pages does about note numbers: navigate (`enter` a note or
 * `exit` to the body), `swallow` a press that continues a click run that already navigated or
 * that lands on the reference of the open note, or `null` to take the ordinary lane. A swallowed
 * press on the open note's reference has `drag`: when it moves past the click slop, it starts an
 * ordinary selection from where it began.
 */
export type NotePressOutcome =
  NoteNavigation | { readonly kind: 'swallow'; readonly drag?: boolean };

/** A primary press on the pages, as the note press tracker reads it. */
export interface NotePress {
  readonly target: Element | null;
  /** The press's place in its click run: 1 for a first press, 2 for a double, and so on. */
  readonly clicks: () => number;
  /** A Shift press extends the selection, so it never navigates. */
  readonly shiftKey: boolean;
  /** The scope id of the open note (`footnote:1`), or null when no note is open. */
  readonly activeNote: string | null;
  /** Viewing mode opens no note, so its presses all take the ordinary selection lane. */
  readonly viewing: boolean;
}

/** The note press tracker of one pointer controller. */
export interface NotePressTracker {
  /** Read one primary press. */
  press(press: NotePress): NotePressOutcome | null;
  /** Forget the presses so far: a secondary press, or a press the engine does not read. */
  reset(): void;
}

/**
 * Track presses on note numbers. A press returns the navigation when it completes a double
 * click on the same number.
 *
 * A double press that would go where the editor already is, is swallowed too. The adapter
 * chrome navigates on the browser's `dblclick` when the system double-click speed is slower
 * than the engine's window, so the engine did not see that navigation. A fast third press then
 * completes a double press here, and must not move the caret to the start of the open note.
 *
 * Both presses must land on the same number: a fast press beside it, then one on it, starts a
 * double click on the text and must not open the note. Every press on a number is counted, so
 * the first of a pair is on record for the second. After a navigation, the presses that
 * continue the same click run (a triple click) are swallowed, so a fast third press does not
 * leave the note that the second press opened.
 */
export function createNotePressTracker(): NotePressTracker {
  let last: string | null = null;
  // The open note at the last press, so a double press can tell whether its first press
  // opened the note.
  let lastActive: string | null = null;
  let navigated = false;
  return {
    press({ target, clicks, shiftKey, activeNote, viewing }) {
      const activeBefore = lastActive;
      lastActive = activeNote;
      // Viewing mode opens no note: a double or triple press on a number selects text there,
      // as it does everywhere else on the pages.
      if (viewing) {
        last = null;
        navigated = false;
        return null;
      }
      // The click counter starts a new run at 1 when a press is late or far from the last one.
      if (navigated && clicks() >= 2) return { kind: 'swallow' };
      navigated = false;
      const key = shiftKey ? null : noteNumberKey(target);
      // The reference of the open note: a press there neither leaves the note nor moves the
      // caret, so one click and a double click on it both keep the note as it is. The press
      // still counts in its click run, so the press after it reads its place correctly.
      if (activeNote !== null && key === `ref:${activeNote}`) {
        clicks();
        last = null;
        return { kind: 'swallow', drag: true };
      }
      navigated = key !== null && clicks() >= 2 && key === last;
      last = navigated ? null : key;
      if (!navigated) return null;
      // The first press of the pair landed on the mark of a closed note and opened it. The
      // second press stays there, so a double click on that mark does not open the note and
      // then leave it at once.
      if (activeNote !== null && key === `mark:${activeNote}` && activeBefore !== activeNote) {
        return { kind: 'swallow' };
      }
      const scope: ViewScope = activeNote ? { kind: 'note', id: activeNote } : { kind: 'body' };
      return noteNavigationAt(target, scope) ?? { kind: 'swallow' };
    },
    reset() {
      last = null;
      navigated = false;
    },
  };
}

/**
 * Wait for a held press to move past the click slop, the distance that still counts as a click
 * (`MULTI_CLICK_SLOP_PX`), and then hand the move to `onDrag`. A release, a cancel, a move with
 * no primary button down, or a blur of the window first ends the wait, so a press without
 * movement does nothing. Returns the function that ends the wait.
 */
export function armPressDrag(
  doc: Document,
  press: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
  onDrag: (move: PointerEvent) => void,
  listeners?: Pick<SurfaceHostListeners, 'onWindow'>
): () => void {
  const onMove = (move: PointerEvent): void => {
    if (move.pointerId !== press.pointerId) return;
    // No primary button is down: the release went to another window, or the browser lost it.
    if ((move.buttons & 1) === 0) {
      disarm();
      return;
    }
    const dx = Math.abs(move.clientX - press.clientX);
    const dy = Math.abs(move.clientY - press.clientY);
    if (dx <= MULTI_CLICK_SLOP_PX && dy <= MULTI_CLICK_SLOP_PX) return;
    disarm();
    onDrag(move);
  };
  const onEnd = (end: PointerEvent): void => {
    if (end.pointerId === press.pointerId) disarm();
  };
  // A window that loses focus does not report the release, so the wait ends there too.
  const unlistenBlur = listeners?.onWindow('blur', () => disarm()) ?? ((): void => {});
  function disarm(): void {
    doc.removeEventListener('pointermove', onMove);
    doc.removeEventListener('pointerup', onEnd);
    doc.removeEventListener('pointercancel', onEnd);
    unlistenBlur();
  }
  doc.addEventListener('pointermove', onMove);
  doc.addEventListener('pointerup', onEnd);
  doc.addEventListener('pointercancel', onEnd);
  return disarm;
}
