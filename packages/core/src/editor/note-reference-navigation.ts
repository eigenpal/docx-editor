// The adapter half of opening a note from its number: the clicks the engine does not see.
//
// The engine navigates on a double press within its own multi-click window
// (`surface-pointer-note-press.ts`). The browser's `dblclick` follows the system double-click
// speed, which can be slower, so the adapters navigate on it too when the engine did not. A tap
// has no double click to wait for, and a click with no press behind it (`detail` 0) comes from
// assistive technology, so both navigate at once.

import type { DocumentEditingMode } from '../contracts/editor-review.ts';
import type { EditorScope, ViewScope } from '../contracts/editor-scope.ts';
import { isContextClick } from './pointer-context-click.ts';
import {
  noteNavigationAt,
  noteNumberKey,
  type NoteNavigation,
} from './surface-pointer-note-press.ts';

/**
 * Reads the pointer events on the pages for note navigation. Feed it every `pointerdown` in the
 * capture phase, then ask it about each `click` and `dblclick`. It answers null in viewing
 * mode, which opens no note, and for the reference of the open note, where a click does nothing.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export interface NoteClickTracker {
  /** Read one `pointerdown`, in the capture phase. */
  pointerDown(event: PointerEvent): void;
  /** The navigation a `click` asks for at once: a tap, or a click with no press behind it. */
  clickNavigation(event: MouseEvent): NoteNavigation | null;
  /**
   * The navigation a `dblclick` asks for. Null unless both presses were on the same number,
   * and null when the editor is already there because the engine took the double click.
   */
  doubleClickNavigation(event: MouseEvent): NoteNavigation | null;
}

/**
 * What the note click tracker reads from the editor at each click.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export interface NoteClickTrackerOptions {
  /** The editing mode now, as the snapshot's `editingMode` names it. */
  readonly editingMode: () => DocumentEditingMode | undefined;
  /** The scope editing is in now. */
  readonly activeScope: () => ViewScope;
}

/**
 * Create the note click tracker of one adapter chrome.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export function createNoteClickTracker(options: NoteClickTrackerOptions): NoteClickTracker {
  let pointerType = '';
  // The note numbers under the last two primary presses, and the target of the last one. The
  // engine captures the pointer on a press, so the browser sends `click` and `dblclick` to the
  // pages layer: only the presses name the number.
  let previousNumber: string | null = null;
  let lastNumber: string | null = null;
  let lastTarget: EventTarget | null = null;
  // Viewing mode opens no note: the engine refuses its own press, and the chrome does the same.
  const navigationAt = (target: EventTarget | null): NoteNavigation | null =>
    options.editingMode() === 'viewing' ? null : noteNavigationAt(target, options.activeScope());
  return {
    pointerDown(event) {
      pointerType = event.pointerType ?? '';
      // A Control press on Apple platforms opens the context menu, as the engine reads it.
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

/**
 * Whether the hover preview of a note reference tells the reader to double-click it. Viewing
 * mode opens no note, and a double click on the reference of the open note does nothing.
 * Pass the snapshot's `editingMode` and `scope`.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export function noteOpenHintShown(
  editingMode: DocumentEditingMode | undefined,
  activeScope: EditorScope | null,
  scopeId: string
): boolean {
  if (editingMode === 'viewing') return false;
  return !(activeScope?.kind === 'note' && activeScope.id === scopeId);
}
