// The caret motion a key asks for: one table for the text keymap and for chrome that hands
// caret keys to the text, such as the drawing selection overlay.

import type { NavigationCommand } from '@docx-editor.dev/core/layout';

/** Key and modifier state of one keydown, as both DOM and framework key events carry it. */
export interface CaretKeys {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

const NAVIGATION: ReadonlyMap<string, NavigationCommand> = new Map([
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right'],
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['Home', 'lineStart'],
  ['End', 'lineEnd'],
  ['PageUp', 'pageUp'],
  ['PageDown', 'pageDown'],
]);

/** The caret command of an arrow, Home, End, or Page key and its modifiers, or null otherwise. */
export function caretKeyCommand(event: CaretKeys): NavigationCommand | null {
  const command = NAVIGATION.get(event.key);
  if (!command) return null;
  const accel = event.metaKey || event.ctrlKey;
  const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  // Ctrl/Cmd+Home and End address the document rather than the line. A page is a real unit
  // here, since every caret stop knows its sheet, so PageUp and PageDown move ONE page; with
  // Ctrl/Cmd they jump to the document edge. Open furniture stays within its story stops.
  if (event.key === 'Home' || event.key === 'PageUp') return accel ? 'documentStart' : command;
  if (event.key === 'End' || event.key === 'PageDown') return accel ? 'documentEnd' : command;
  // Per-word motion: Alt on macOS, Ctrl elsewhere. Both are accepted rather than
  // sniffing the platform, so a mac keyboard on Linux still behaves.
  if (horizontal && (event.altKey || event.ctrlKey)) {
    return event.key === 'ArrowLeft' ? 'wordLeft' : 'wordRight';
  }
  // Cmd+Arrow is the LINE gesture on macOS, where most keyboards carry no Home/End
  // key — binding line motion to those alone left it unreachable, and this branch
  // fell through to character motion that then preventDefault'd the native one.
  // Keyed on Cmd specifically, not on `accel`: Ctrl+Arrow is word motion above.
  if (horizontal && event.metaKey) return event.key === 'ArrowLeft' ? 'lineStart' : 'lineEnd';
  const up = event.key === 'ArrowUp';
  if (up || event.key === 'ArrowDown') {
    // Cmd+Up/Down is the DOCUMENT gesture on macOS, as Ctrl+Home/End is elsewhere.
    if (event.metaKey) return up ? 'documentStart' : 'documentEnd';
    // Paragraph motion: Ctrl elsewhere, from paragraph start to paragraph start; Option on
    // macOS, where Option+Down goes to the paragraph END. Both are accepted rather than
    // sniffing the platform, as for word motion.
    if (event.ctrlKey) return up ? 'paragraphStart' : 'nextParagraphStart';
    if (event.altKey) return up ? 'paragraphStart' : 'paragraphEnd';
  }
  return command;
}
