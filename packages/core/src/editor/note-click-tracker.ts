// The adapter half of opening a note from its number: the clicks the engine does not see.
//
// The engine navigates on a double press within its own multi-click window
// (`surface-pointer-note-press.ts`). The browser's `dblclick` follows the system double-click
// speed, which can be slower, so the adapters navigate on it too when the engine did not. A tap
// has no double click to wait for, and a click with no press behind it (`detail` 0) comes from
// assistive technology, so both navigate at once.

import type { ViewScope } from '../contracts/editor-scope.ts';
import { isContextClick } from './pointer-context-click.ts';
import {
  noteNavigationAt,
  noteNumberKey,
  type NoteNavigation,
} from './surface-pointer-note-press.ts';

/**
 * Reads the pointer events on the pages for note navigation. Feed it every `pointerdown` in the
 * capture phase, then ask it about each `click` and `dblclick`.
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
  doubleClickNavigation(event: MouseEvent, activeScope: ViewScope): NoteNavigation | null;
}

/**
 * Create the note click tracker of one adapter chrome.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export function createNoteClickTracker(): NoteClickTracker {
  let pointerType = '';
  // The note numbers under the last two primary presses, and the target of the last one. The
  // engine captures the pointer on a press, so the browser sends `click` and `dblclick` to the
  // pages layer: only the presses name the number.
  let previousNumber: string | null = null;
  let lastNumber: string | null = null;
  let lastTarget: EventTarget | null = null;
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
      return event.detail === 0 || pointerType === 'touch' ? noteNavigationAt(event.target) : null;
    },
    doubleClickNavigation(event, activeScope) {
      // A tap navigated on its click. A Shift double click extends the selection.
      if (pointerType === 'touch' || event.shiftKey) return null;
      // A `dblclick` with no press behind it names its own target.
      if (pointerType === '') return noteNavigationAt(event.target, activeScope);
      if (lastNumber === null || lastNumber !== previousNumber) return null;
      return noteNavigationAt(lastTarget, activeScope);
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
  editingMode: string | undefined,
  activeScope: { readonly kind: string; readonly id?: string } | null,
  scopeId: string
): boolean {
  if (editingMode === 'viewing') return false;
  return !(activeScope?.kind === 'note' && activeScope.id === scopeId);
}
