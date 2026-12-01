// The note names the adapters use, re-exported from `index.ts` as one group: the note context
// menu, the menu dismissal it shares, and the double click that opens a note from its
// reference. Everything else in these modules stays internal.
export {
  focusMenuItemForKey,
  listenForMenuDismiss,
  noteMenuScopeOf,
  type MenuDismissOptions,
} from './note-context-menu.ts';
export { createNoteClickTracker, type NoteClickTracker } from './note-click-tracker.ts';
export type { NoteNavigation } from './surface-pointer-note-press.ts';
