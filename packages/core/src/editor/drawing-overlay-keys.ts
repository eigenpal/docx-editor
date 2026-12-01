// Keys on the focused selection overlay of a drawing that belong to the text: caret keys on an
// inline drawing, and typed text. See `surface-drawing-leave.ts` for the rules and citations.

import type { Editor } from '../contracts/editor.ts';
import { caretKeyCommand } from './caret-key-command.ts';
import { drawingTypingKey } from './drawing-typing-key.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { resolveSelectedDrawingRecord } from './selected-drawing-record.ts';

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
  /** The legacy key code: 229 while an input method takes the key. */
  readonly keyCode?: number;
  /** True for a key inside a composition. */
  readonly isComposing?: boolean;
  /** The physical key, such as `KeyF`. It tells AltGr from a Ctrl+Alt accelerator. */
  readonly code?: string;
  /** Whether a modifier is down; AltGr reports `AltGraph`. */
  getModifierState?(key: string): boolean;
}

/**
 * What the adapter does with a key after {@link leaveDrawingByOverlayKey}.
 *
 * - `handled`: the text took the key. Cancel the event.
 * - `composing`: an input method or a dead key starts a composition. The text has the
 *   keyboard now; let the event continue, so the browser composes there.
 * - `unhandled`: the key is the overlay's own, such as an arrow key on a floating drawing.
 *
 * @public
 */
export type DrawingOverlayKeyOutcome = 'handled' | 'composing' | 'unhandled';

/**
 * Hand a keydown on the selected drawing's overlay to the text, where the key means text.
 *
 * A caret key on an inline drawing leaves it for a text caret. Left Arrow and Right Arrow put
 * the caret on that visual side of the drawing, and Up Arrow and Down Arrow move it to the
 * line above or below. Home, End, and the Ctrl, Command, and Shift forms move as they do in
 * the text.
 *
 * Typed text replaces a selected inline drawing, as it replaces selected text, in one undo
 * step. On a shape that holds text, such as a text box, it replaces the shape's text. A
 * floating picture, a read-only document, and a shape that refuses text keep the key. Alt
 * alone with a letter is an accelerator outside Apple platforms, and types nothing.
 *
 * Alt with an arrow key and every key on a floating drawing are `unhandled`, so the adapter
 * can resize or nudge the drawing.
 *
 * @public
 */
export function leaveDrawingByOverlayKey(
  editor: Editor,
  event: DrawingOverlayKeys
): DrawingOverlayKeyOutcome {
  const surface = (editor as { surface?: PaginatedSurface | null }).surface;
  if (!surface) return 'unhandled';
  // Alt with an arrow key resizes the drawing in the overlay.
  const arrow = event.key.startsWith('Arrow');
  const command = arrow && event.altKey ? null : caretKeyCommand(event);
  if (command) {
    if (!surface.leaveSelectedDrawing(command, event.shiftKey)) return 'unhandled';
    editor.focus();
    return 'handled';
  }
  const typing = drawingTypingKey(event);
  // A read-only document takes no text; the key stays with the frame.
  if (!typing || !editor.snapshot().editable) return 'unhandled';
  const drawing = resolveSelectedDrawingRecord(surface);
  if (!drawing || !surface.selectDrawingForTyping()) return 'unhandled';
  editor.focus();
  if (typing === 'composition') return 'composing';
  const revision = surface.session.packageRevision();
  // The typing lane, so the keys that follow in the text join this one in one undo step.
  surface.enqueueType(event.key);
  surface.flushPendingInput();
  // A refused character, such as one in a locked content control, keeps an inline drawing
  // selected, so the next key acts on it again. A text box keeps its open text.
  const inBody = surface.state().selection.head.paragraphId === drawing.paragraphId;
  if (
    drawing.kind === 'inlineDrawing' &&
    inBody &&
    surface.session.packageRevision() === revision
  ) {
    surface.selectDrawing(drawing.drawingNodeId, drawing.paragraphId);
  }
  return 'handled';
}

/**
 * Whether a key typed in the pages goes to the drawing overlay first: the reader selected a
 * drawing as an object. The pages keep the keyboard for a selected drawing, so an input method composes
 * in the document; the overlay still takes its own keys, such as a nudge, from there. False
 * while the caret is in text, including the text of an open text box.
 *
 * @public
 */
export function overlayTakesPageKeys(editor: Editor): boolean {
  const surface = (editor as { surface?: PaginatedSurface | null }).surface;
  if (!surface || surface.activeScope().kind === 'frame') return false;
  // A drawing the reader selected; a caret a host write put at a drawing keeps text keys.
  if (surface.drawingSelectionIntent().kind !== 'pointer') return false;
  return resolveSelectedDrawingRecord(surface) !== null;
}
