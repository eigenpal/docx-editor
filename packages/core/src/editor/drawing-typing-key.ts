// Whether a keydown on a selected drawing types text, as the overlay and the pages both ask.

import { isApplePlatform } from '@docx-editor.dev/i18n';
import { chordLetter } from './chord-letter.ts';

/** Key and modifier state of one keydown, as both DOM and framework key events carry it. */
export interface TypingKeys {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  /** 229 while an input method takes the key. */
  readonly keyCode?: number;
  /** True for a key inside a composition. */
  readonly isComposing?: boolean;
  /** The physical key, such as `KeyF`. */
  readonly code?: string;
  /** Whether a modifier is down; AltGr reports `AltGraph`. */
  getModifierState?(key: string): boolean;
}

/** Whether Ctrl with Alt is AltGr composing a character: the typed key is not the keycap's. */
function altGraphTypes(event: TypingKeys): boolean {
  if (!(event.getModifierState?.('AltGraph') ?? false)) return false;
  return event.key.toLowerCase() !== chordLetter(event as unknown as KeyboardEvent);
}

/**
 * How a keydown types: one `character`, the start of a `composition` (an input method or a
 * dead key), or null for a key that types nothing, such as a shortcut or a named key.
 *
 * AltGr reports Ctrl and Alt together and types a character, as the text keymap reads it:
 * Ctrl with Alt on a key that composes nothing is an accelerator.
 * Alt alone types a character only on Apple platforms, where Option composes one; elsewhere it
 * is an accelerator.
 */
export function drawingTypingKey(
  event: TypingKeys,
  apple = isApplePlatform()
): 'character' | 'composition' | null {
  if (event.isComposing || event.keyCode === 229) return 'composition';
  if (event.key === 'Process' || event.key === 'Dead') return 'composition';
  if (event.metaKey) return null;
  // Ctrl with Alt is AltGr only when the layout composes a character with it: the letter of
  // the keycap differs from the one typed. Otherwise it is an accelerator, such as Ctrl+Alt+F.
  if (event.ctrlKey && !(event.altKey && altGraphTypes(event))) return null;
  if (event.altKey && !event.ctrlKey && !apple) return null;
  // One character, as a printable key reports it: named keys such as `Enter` are longer.
  return [...event.key].length === 1 ? 'character' : null;
}
