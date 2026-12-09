// Text typed on after a keystroke goes where that keystroke went.
//
// The store puts text typed at the end of a hyperlink (`w:hyperlink`, `CT_Hyperlink`,
// ECMA-376 Part 1 §17.16.22) or a field result (`w:fldChar`, §17.16.18) after the wrapper.
// That is the rule for a caret the reader placed there. A keystroke over a selection that
// ends at the link's end puts its letter inside the link, in the run of the text it
// replaced. The caret then sits at the link's end, and without this module the next
// letters went after the link: "teh" retyped as "the" left "t" linked and "he" not.
//
// So the surface remembers the caret a keystroke left. Text typed at that same caret, with
// no move and no other edit between, asks the store to join the run that ends there
// (`bias: 'preceding'`). Backspace and Delete from that caret keep it, at the caret they
// leave, so fixing a typo does not end the word. Any caret move or other edit forgets it,
// so a caret the reader places at a link's end still types after the link. A peer's edit
// that carries the caret carries the memory with it.

import type { TreeDocOp } from '@docx-editor.dev/core/store';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';

/** The caret a keystroke left, for the next keystroke. */
export interface TypingContinuation {
  /** Record the caret a typed insertion left. A range forgets instead. */
  landed(selection: SemanticSelection): void;
  /**
   * Forget the caret: the reader moved it, or another edit ran. A deletion passes the
   * selection it starts from, and a deletion from the remembered caret keeps it.
   */
  clear(deletingFrom?: SemanticSelection): void;
  /** Follow a caret that a peer's edit carried from `from` to `to`. */
  carried(from: SemanticSelection, to: SemanticSelection): void;
  /** Whether text typed at `position` continues the last keystroke. */
  continuesAt(position: SemanticPosition): boolean;
  /**
   * A typed `insertText` with `bias: 'preceding'` when it continues the last keystroke and
   * `eligible` (a caret with no prompt or named control), else the op as given.
   */
  continued(op: TreeDocOp, eligible: boolean): TreeDocOp;
}

export function createTypingContinuation(): TypingContinuation {
  let caret: SemanticPosition | null = null;
  // A deletion from the remembered caret: text typed at or before it, in its paragraph,
  // continues. Typing records an exact caret again.
  let deleted: SemanticPosition | null = null;
  const caretOf = (selection: SemanticSelection): SemanticPosition | null =>
    selection.anchor.paragraphId === selection.head.paragraphId &&
    selection.anchor.offset === selection.head.offset
      ? selection.head
      : null;
  const same = (a: SemanticPosition | null, b: SemanticPosition | null): boolean =>
    a !== null && b !== null && a.paragraphId === b.paragraphId && a.offset === b.offset;
  const continuesAt = (position: SemanticPosition): boolean =>
    same(caret, position) ||
    (deleted !== null &&
      deleted.paragraphId === position.paragraphId &&
      position.offset <= deleted.offset);
  return {
    landed(selection) {
      caret = caretOf(selection);
      deleted = null;
    },
    clear(deletingFrom) {
      const from = deletingFrom ? caretOf(deletingFrom) : null;
      deleted = from !== null && continuesAt(from) ? from : null;
      caret = null;
    },
    carried(from, to) {
      const before = caretOf(from);
      const after = caretOf(to);
      const follows = before !== null && continuesAt(before);
      caret = caret !== null && follows ? after : null;
      deleted = deleted !== null && follows ? after : null;
    },
    continuesAt,
    continued: (op, eligible) =>
      eligible &&
      op.op === 'insertText' &&
      op.bias === undefined &&
      op.inside === undefined &&
      op.textFormFieldId === undefined &&
      continuesAt(op)
        ? { ...op, bias: 'preceding' }
        : op,
  };
}
