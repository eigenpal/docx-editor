// The selected drawing's overlay target, reference-stable while it holds the same values.
//
// Adapters store the target in component state and ask for it after every selection change
// and document change: inside a text box that is every keystroke. A new object each time
// re-renders the overlay and re-runs every effect keyed on it, though nothing moved.

import {
  freshSelectedDrawingOverlayTarget,
  type SelectedDrawingOverlayTarget,
} from './docx-editor-images.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { Editor } from '../contracts/editor.ts';
import { caretKeyCommand } from './caret-key-command.ts';

const lastTargets = new WeakMap<PaginatedSurface, SelectedDrawingOverlayTarget>();

/**
 * The painted geometry of the selected drawing, for the resize/move overlay — or null.
 *
 * Stricter than `selectedImageStateOf`: it also requires a COLLAPSED selection, because a
 * range that merely contains a drawing is a text selection, and drawing handles over it would
 * claim an object the user did not single out. Answers the same object as the previous call
 * for this surface while every value is the same.
 */
export function selectedDrawingOverlayTargetOf(
  surface: PaginatedSurface | null
): SelectedDrawingOverlayTarget | null {
  const next = freshSelectedDrawingOverlayTarget(surface);
  if (!surface) return next;
  if (!next) {
    lastTargets.delete(surface);
    return null;
  }
  const previous = lastTargets.get(surface);
  if (previous && samePlainData(previous, next)) return previous;
  lastTargets.set(surface, next);
  return next;
}

/** Structural equality for the frozen plain data a target holds: numbers, strings, records. */
function samePlainData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      samePlainData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
  );
}

/** Key and modifier state of one keydown on the drawing overlay, from a DOM or framework event. */
export interface DrawingOverlayKeys {
  /** The `KeyboardEvent.key` value, such as `ArrowLeft` or `a`. */
  readonly key: string;
  /** Alt or Option. With an arrow key, the overlay resizes the drawing instead. */
  readonly altKey: boolean;
  /** Ctrl. With an arrow key it moves by word; with another key it is a shortcut. */
  readonly ctrlKey: boolean;
  /** Command or Windows. With an arrow key it moves by line or to the document edge. */
  readonly metaKey: boolean;
  /** Shift. With a caret key it extends a text selection that includes the drawing. */
  readonly shiftKey: boolean;
}

/**
 * Hand a keydown on the selected drawing's overlay to the text, where the key means text.
 *
 * A caret key on an inline drawing leaves it for a text caret. Left Arrow and Right Arrow put
 * the caret on that visual side of the drawing, and Up Arrow and Down Arrow move it to the
 * line above or below. Home, End, and the Ctrl, Command, and Shift forms move as they do in
 * the text. A typed character on an inline drawing of an editable document types before it.
 * The text then takes the keyboard.
 *
 * Returns true when the key was handled; the adapter then cancels the event. Alt with an
 * arrow key and every key on a floating drawing are not handled, so the adapter can resize
 * or nudge the drawing.
 *
 * @public
 */
export function leaveDrawingByOverlayKey(editor: Editor, event: DrawingOverlayKeys): boolean {
  const surface = (editor as { surface?: PaginatedSurface | null }).surface;
  if (!surface) return false;
  // Alt with an arrow key resizes the drawing in the overlay.
  const arrow = event.key.startsWith('Arrow');
  const command = arrow && event.altKey ? null : caretKeyCommand(event);
  // AltGr reports Ctrl and Alt together and types a character.
  const altGraph = event.ctrlKey && event.altKey;
  const chord = (event.ctrlKey || event.metaKey) && !altGraph;
  if (command) {
    if (!surface.leaveSelectedDrawing(command, event.shiftKey)) return false;
    editor.focus();
    return true;
  }
  // One character, as a printable key reports it: named keys such as `Enter` are longer.
  // Only an inline drawing: a floating drawing's anchor is text the reader cannot see from it.
  if (chord || [...event.key].length !== 1) return false;
  if (freshSelectedDrawingOverlayTarget(surface)?.kind !== 'inline') return false;
  // A read-only document takes no text; the key stays with the frame.
  if (!editor.snapshot().editable || !surface.leaveSelectedDrawing()) return false;
  editor.focus();
  surface.type(event.key);
  return true;
}
