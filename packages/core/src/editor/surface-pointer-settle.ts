// How a pointer selection gesture settled, for the format painter (`surface-format-painter.ts`).

import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { PositionRange } from './surface-atomic-controls.ts';

/** How a pointer selection gesture settled. */
export interface SelectionSettle {
  /**
   * False when the release ended a click that placed a caret or selected a word, so a further
   * click of the same multi-click can still select more: a double-click selects the word and
   * a triple-click the paragraph. True for a drag, a Shift extension, and a paragraph click.
   */
  readonly final: boolean;
}

/** Whether a further click of the same multi-click could not grow the settled selection. */
export function gestureSettledFinal(
  gesture: {
    readonly granularity: 'character' | 'word' | 'paragraph';
    readonly anchorRange: PositionRange;
    /** What the press selected, or `final` for a press no further click can grow. */
    readonly pressed?: SemanticSelection | 'final';
  },
  selection: SemanticSelection,
  cellSelected: boolean
): boolean {
  if (gesture.pressed === 'final' || gesture.granularity === 'paragraph' || cellSelected) {
    return true;
  }
  const { anchor, head } = selection;
  // Compared with what the press itself selected, which atomic controls can widen.
  const pressed = gesture.pressed ?? {
    anchor: gesture.anchorRange.from,
    head: gesture.anchorRange.to,
  };
  const same = (a: typeof anchor, b: typeof anchor) =>
    a.paragraphId === b.paragraphId && a.offset === b.offset;
  return !(
    (same(anchor, pressed.anchor) && same(head, pressed.head)) ||
    (same(anchor, pressed.head) && same(head, pressed.anchor))
  );
}
