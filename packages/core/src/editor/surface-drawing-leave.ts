// Leave a selected drawing for a text caret, as a caret key does, or give it to typed text.
//
// An inline drawing (`wp:inline`, CT_Inline, ECMA-376 Part 1 §20.4.2.8) holds one position
// in its run, "like a character glyph", so a selected one is a one-character selection: a
// caret key collapses it to its visual side or moves from it, and typed text replaces it. A
// floating drawing (`wp:anchor`, CT_Anchor, §20.4.2.3) keeps its caret keys, which nudge it.
// Text typed on a shape that holds text (`w:txbxContent`, CT_TxbxContent, §20.4.2.38) goes
// into that text, as a paste does.

import type { NavigationCommand } from '@docx-editor.dev/core/layout';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { DrawingSelectionIntent } from './paginated-surface-state.ts';
import { resolveSelectedDrawingRecord } from './selected-drawing-record.ts';
import { drawingPasteTarget, selectTextBoxForPaste } from './drawing-paste-target.ts';
import type { createTextboxEditing } from './surface-textbox-editing.ts';

type Position = { readonly paragraphId: string; readonly offset: number };

/**
 * Drop the object selection of the selected inline drawing and move the caret by `command`.
 * False when no drawing is selected, or for a floating one; nothing moves then.
 */
export function leaveSelectedDrawing(
  surface: PaginatedSurface,
  setIntent: (intent: DrawingSelectionIntent) => void,
  command: NavigationCommand,
  extend = false
): boolean {
  const record = resolveSelectedDrawingRecord(surface);
  if (record?.kind !== 'inlineDrawing') return false;
  const before: Position = { paragraphId: record.paragraphId, offset: record.start };
  const after: Position = { paragraphId: record.paragraphId, offset: record.start + 1 };
  // A host selection write that moves the caret marks it `programmatic`, so the text intent
  // goes in after the write: the caret beside the drawing must not select it again.
  const select = (anchor: Position, head: Position): void => {
    surface.setSelection({ anchor, head });
    setIntent({ kind: 'none' });
  };
  if (command === 'left' || command === 'right') {
    // The drawing as a text range, collapsed to the side the key names: the visual side, so
    // ArrowRight in a right-to-left paragraph lands before the drawing in logical order.
    select(before, after);
    surface.navigate(command, false);
    if (!extend) return true;
    const edge = surface.state().selection.head;
    select(edge.offset === before.offset ? after : before, edge);
    surface.navigate(command, true);
    return true;
  }
  // Every other motion starts before the drawing. That offset is on the drawing's line, which
  // the offset after it is not when the drawing ends a line: there it also starts the next
  // line, and Down from it skipped a line. A Shift motion anchors at the far edge, so the
  // range it extends holds the drawing.
  const anchor = extend && BACKWARD.has(command) ? after : before;
  select(anchor, before);
  surface.navigate(command, extend);
  return true;
}

/** The motions toward the start of the story: a Shift motion anchors after the drawing. */
const BACKWARD: ReadonlySet<NavigationCommand> = new Set([
  'left',
  'up',
  'wordLeft',
  'lineStart',
  'pageUp',
  'documentStart',
]);

/**
 * Make typed text replace the selected drawing, as typed text replaces a selected range.
 *
 * An inline drawing becomes a text selection of its one position, so the next character,
 * composition, or paste replaces it in one undo step; in suggesting mode the drawing is
 * proposed for deletion. A shape that holds text opens with its text selected, so the text
 * replaces that text. False, with the selection kept, when no drawing is selected, the
 * document is open for viewing, the drawing is a floating picture, or the shape refuses text:
 * a floating picture's anchor is not where the reader sees it, so text there would be lost to
 * view, and replacing the picture would delete content the keystroke cannot show.
 */
export function selectDrawingForTyping(
  surface: PaginatedSurface,
  textbox: ReturnType<typeof createTextboxEditing> | null,
  setIntent: (intent: DrawingSelectionIntent) => void
): boolean {
  const target = drawingPasteTarget(surface, 'text');
  if (!target) return false;
  if (target.kind === 'textBox') {
    if (!selectTextBoxForPaste(surface, textbox, target.drawingNodeId)) return false;
    setIntent({ kind: 'none' });
    return true;
  }
  if (target.kind !== 'replace') return false;
  surface.setSelection({
    anchor: { paragraphId: target.paragraphId, offset: target.offset },
    head: { paragraphId: target.paragraphId, offset: target.offset + 1 },
  });
  setIntent({ kind: 'none' });
  return true;
}
