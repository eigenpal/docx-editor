// Leave a selected drawing for a text caret, as a caret key or a typed character does.
//
// An inline drawing (`wp:inline`, CT_Inline, ECMA-376 Part 1 §20.4.2.8) holds one position
// in its run, so a caret key treats it as a one-character selection: Left and Right collapse
// to its visual side, and Up and Down move from it. A floating drawing (`wp:anchor`,
// CT_Anchor, §20.4.2.3) keeps its caret keys, which nudge it.

import type { NavigationCommand } from '@docx-editor.dev/core/layout';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { DrawingSelectionIntent } from './paginated-surface-state.ts';
import { resolveSelectedDrawingRecord } from './selected-drawing-record.ts';

type Position = { readonly paragraphId: string; readonly offset: number };

/**
 * Drop the object selection of the selected drawing and move the caret by `command`.
 *
 * Without a command the caret goes before an inline drawing, or stays at a floating drawing's
 * anchor. With a command it acts on an inline drawing only, and answers false for a floating
 * one. False when no drawing is selected; nothing moves then.
 */
export function leaveSelectedDrawing(
  surface: PaginatedSurface,
  setIntent: (intent: DrawingSelectionIntent) => void,
  command?: NavigationCommand,
  extend = false
): boolean {
  const record = resolveSelectedDrawingRecord(surface);
  if (!record) return false;
  if (record.kind !== 'inlineDrawing') {
    if (command) return false;
    setIntent({ kind: 'none' });
    return true;
  }
  const before: Position = { paragraphId: record.paragraphId, offset: record.start };
  const after: Position = { paragraphId: record.paragraphId, offset: record.start + 1 };
  // A host selection write that moves the caret marks it `programmatic`, so the text intent
  // goes in after the write: the caret beside the drawing must not select it again.
  const select = (anchor: Position, head: Position): void => {
    surface.setSelection({ anchor, head });
    setIntent({ kind: 'none' });
  };
  // A host write can select the drawing from the offset after it; text goes before it.
  if (!command) {
    select(before, before);
    return true;
  }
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
