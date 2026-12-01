// The clicks on a note number that the pointer press does not see, split from `surface-pointer.ts`.
//
// The press lane navigates on a double press within the engine's own multi-click window
// (`surface-pointer-note-press.ts`). Three gestures never reach it, so the pages layer reads
// the browser's `click` and `dblclick` for them:
//
// - A tap. Touch keeps the browser's panning, so the press lane leaves touch alone, and a tap
//   has no double click to wait for: it navigates on its `click`.
// - A click with no press behind it (`detail` 0), from assistive technology. It navigates at once.
// - A `dblclick` slower than the engine's window. It follows the system double-click speed, so it
//   navigates when the press lane did not.
//
// The numbers are run characters (footnoteReference / endnoteReference, CT_FtnEdnRef;
// footnoteRef / endnoteRef, CT_Empty; ECMA-376 Part 1, 17.11.14, 17.11.7, 17.11.13, and 17.11.6).

import type { ViewScope } from '../contracts/editor-scope.ts';
import { isContextClick } from './pointer-context-click.ts';
import {
  noteNavigationAt,
  noteNumberKey,
  type NoteNavigation,
} from './surface-pointer-note-press.ts';

/** Reads the pointer events on the pages for note navigation. */
export interface NoteClickTracker {
  /** Read one `pointerdown`, in the capture phase. */
  pointerDown(event: PointerEvent): void;
  /** The navigation a `click` asks for at once: a tap, or a click with no press behind it. */
  clickNavigation(event: MouseEvent): NoteNavigation | null;
  /**
   * The navigation a `dblclick` asks for. Null unless both presses were on the same number,
   * and null when the editor is already there because the press lane took the double click.
   */
  doubleClickNavigation(event: MouseEvent): NoteNavigation | null;
}

/** What the note click tracker reads from the editor at each click. */
export interface NoteClickTrackerOptions {
  /** Viewing mode opens no note. */
  readonly viewing: () => boolean;
  /** The scope editing is in now. */
  readonly activeScope: () => ViewScope;
}

/**
 * Track the clicks on note numbers. It answers null in viewing mode, which opens no note, and
 * for the reference of the open note, where a click does nothing.
 */
export function createNoteClickTracker(options: NoteClickTrackerOptions): NoteClickTracker {
  let pointerType = '';
  // The note numbers under the last two primary presses, and the target of the last one. The
  // engine captures the pointer on a press, so the browser sends `click` and `dblclick` to the
  // pages layer: only the presses name the number.
  let previousNumber: string | null = null;
  let lastNumber: string | null = null;
  let lastTarget: EventTarget | null = null;
  const navigationAt = (target: EventTarget | null): NoteNavigation | null =>
    options.viewing() ? null : noteNavigationAt(target, options.activeScope());
  return {
    pointerDown(event) {
      pointerType = event.pointerType ?? '';
      // A Control press on Apple platforms opens the context menu, as the press lane reads it.
      const primary = event.button === 0 && !event.shiftKey && !isContextClick(event);
      previousNumber = primary ? lastNumber : null;
      lastNumber = primary ? noteNumberKey(event.target) : null;
      lastTarget = event.target;
    },
    clickNavigation(event) {
      return event.detail === 0 || pointerType === 'touch' ? navigationAt(event.target) : null;
    },
    doubleClickNavigation(event) {
      // A tap navigated on its click. A Shift double click extends the selection.
      if (pointerType === 'touch' || event.shiftKey) return null;
      // A `dblclick` with no press behind it names its own target.
      if (pointerType === '') return navigationAt(event.target);
      if (lastNumber === null || lastNumber !== previousNumber) return null;
      return navigationAt(lastTarget);
    },
  };
}

/** The pointer host members that the note clicks read and drive. */
export interface NoteClickHost {
  focus(): void;
  viewing?(): boolean;
  activeNote?(): { readonly scopeId: string } | null;
  enterNote?(scopeId: string): void;
  exitNote?(restoreBody: boolean): void;
}

/**
 * Listen on the pages layer for the note clicks. Element listeners move with the layer when
 * the surface moves to another window. Returns the removal.
 */
export function bindNoteClicks(pagesLayer: HTMLElement, host: NoteClickHost): () => void {
  const tracker = createNoteClickTracker({
    viewing: () => host.viewing?.() ?? false,
    activeScope: () => {
      const note = host.activeNote?.() ?? null;
      return note ? { kind: 'note', id: note.scopeId } : { kind: 'body' };
    },
  });
  const navigate = (event: MouseEvent, navigation: NoteNavigation | null): void => {
    if (!navigation) return;
    event.preventDefault();
    host.focus();
    if (navigation.kind === 'enter') host.enterNote?.(navigation.scopeId);
    else host.exitNote?.(true);
  };
  const onPointerDown = (event: PointerEvent): void => tracker.pointerDown(event);
  const onClick = (event: MouseEvent): void => navigate(event, tracker.clickNavigation(event));
  const onDoubleClick = (event: MouseEvent): void =>
    navigate(event, tracker.doubleClickNavigation(event));
  pagesLayer.addEventListener('pointerdown', onPointerDown, { capture: true });
  pagesLayer.addEventListener('click', onClick);
  pagesLayer.addEventListener('dblclick', onDoubleClick);
  return () => {
    pagesLayer.removeEventListener('pointerdown', onPointerDown, { capture: true });
    pagesLayer.removeEventListener('click', onClick);
    pagesLayer.removeEventListener('dblclick', onDoubleClick);
  };
}
