// The note names the adapters use, re-exported from `index.ts` as one group: the note context
// menu, the menu dismissal it shares, the double click that opens a note from its reference,
// and the preview hint about it. Everything else in these modules stays internal.
export {
  focusMenuItemForKey,
  listenForMenuDismiss,
  noteMenuScopeOf,
  type MenuDismissOptions,
} from './note-context-menu.ts';
export {
  createNoteClickTracker,
  noteOpenHintShown,
  type NoteClickTracker,
  type NoteClickTrackerOptions,
} from './note-reference-navigation.ts';
export type { NoteNavigation } from './surface-pointer-note-press.ts';
