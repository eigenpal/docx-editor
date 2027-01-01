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
// (`bias: 'preceding'`). Backspace and Delete from that caret keep it while typed text of
// the same streak stays before the caret, so fixing a typo does not end the word. At the
// streak's start the run that ends there is not the typed one, so the memory ends. Any
// caret move or click, undo, or other edit forgets it, so a caret the reader places at a
// link's end still types after the link, also after a typo there and Backspace. A peer's
// edit that carries the caret carries the memory with it. Text form fields (`w:ffData`, §17.16.17)
// own their insertion rules, so the memory stays out of them.

import type { TreeDocOp } from '@docx-editor.dev/core/store';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';

/** The caret a keystroke left, for the next keystroke. */
export interface TypingContinuation {
  /** Record the caret a typed insertion of `length` characters left. A range forgets. */
  landed(selection: SemanticSelection, length?: number): void;
  /**
   * Forget the caret: the reader moved it, or another edit ran. A deletion passes the
   * selection it starts from, and a deletion from the remembered caret keeps it.
   */
  clear(deletingFrom?: SemanticSelection): void;
  /**
   * A pointer press on the pages: a mouse or pen click places a new caret, so the memory
   * ends, after `flush` lands the keys typed before it (without scrolling: the press
   * hit-tests the view next). A touch press can be a scroll or a long press, so it ends
   * the memory only through the caret move a tap makes.
   */
  pressed(event: Event, flush: () => void): void;
  /** Follow a caret that a peer's edit carried from `from` to `to`. */
  carried(from: SemanticSelection, to: SemanticSelection): void;
  /** Whether text typed at `position` continues the last keystroke. */
  continuesAt(position: SemanticPosition): boolean;
  /**
   * {@link continuesAt}, unless the reader selected that caret again: text typed there stays
   * outside a content control that starts there (`w:sdt`, CT_SdtRun, §17.5.2.31).
   */
  staysBeside(position: SemanticPosition): boolean;
  /** An explicit selection, which can be at the same position and so moves no caret. */
  reselected(): void;
  /**
   * A typed `insertText` with `bias: 'preceding'` when it continues the last keystroke,
   * else the op as given. Call it for every typed insertion, because it also notes the
   * streak for `landed`. `eligible` is false when the insertion replaces a selection; an op
   * that already names a bias, an owner (`inside`), or a text form field never changes.
   */
  continued(op: TreeDocOp, eligible: boolean): TreeDocOp;
}

/**
 * `suspended` is true while the caret is in a context with its own insertion rules (an
 * active text form field); typed text there never continues.
 */
export function createTypingContinuation(
  suspended: () => boolean = () => false
): TypingContinuation {
  let caret: SemanticPosition | null = null;
  // A deletion from the remembered caret: text typed at or before it, in its paragraph,
  // continues while it stays after the streak's start. Typing records an exact caret again.
  let deleted: SemanticPosition | null = null;
  // Where the streak's first keystroke landed.
  let start: SemanticPosition | null = null;
  // The streak a continuing insertion at `at` extends, read when its op is built: the
  // commit that follows clears the caret before `landed` records the new one.
  let extending: { at: SemanticPosition; start: SemanticPosition } | null = null;
  let selectedAgain = false;
  const caretOf = (selection: SemanticSelection): SemanticPosition | null =>
    selection.anchor.paragraphId === selection.head.paragraphId &&
    selection.anchor.offset === selection.head.offset
      ? selection.head
      : null;
  const same = (a: SemanticPosition | null, b: SemanticPosition | null): boolean =>
    a !== null && b !== null && a.paragraphId === b.paragraphId && a.offset === b.offset;
  const continuesAt = (position: SemanticPosition): boolean =>
    start !== null &&
    start.paragraphId === position.paragraphId &&
    (same(caret, position) ||
      (deleted !== null &&
        deleted.paragraphId === position.paragraphId &&
        position.offset <= deleted.offset &&
        position.offset > start.offset));
  const forget = (): void => {
    caret = deleted = start = null;
  };
  return {
    landed(selection, length = 0) {
      const head = caretOf(selection);
      const kept = extending;
      extending = null;
      selectedAgain = false;
      if (head === null) return forget();
      const from = { paragraphId: head.paragraphId, offset: head.offset - length };
      start = kept !== null && same(kept.at, from) ? kept.start : from;
      caret = head;
      deleted = null;
    },
    clear(deletingFrom) {
      const from = deletingFrom ? caretOf(deletingFrom) : null;
      if (from === null || !continuesAt(from)) return forget();
      deleted = from;
      caret = null;
    },
    pressed(event, flush) {
      if ((event as PointerEvent).pointerType === 'touch') return;
      flush();
      forget();
    },
    carried(from, to) {
      const before = caretOf(from);
      const after = caretOf(to);
      if (before === null || after === null || !continuesAt(before) || start === null) {
        return forget();
      }
      if (after.paragraphId !== before.paragraphId) return forget();
      // A peer's edit before the caret moves the streak's start by the same amount.
      start = {
        paragraphId: after.paragraphId,
        offset: start.offset + after.offset - before.offset,
      };
      if (caret !== null) caret = after;
      if (deleted !== null) deleted = after;
    },
    continuesAt,
    staysBeside: (position) => !selectedAgain && continuesAt(position),
    reselected() {
      selectedAgain = true;
    },
    continued(op, eligible) {
      const continues = op.op === 'insertText' && continuesAt(op);
      extending =
        continues && start !== null
          ? { at: { paragraphId: op.paragraphId, offset: op.offset }, start }
          : null;
      return continues &&
        eligible &&
        op.bias === undefined &&
        op.inside === undefined &&
        op.textFormFieldId === undefined &&
        !suspended()
        ? { ...op, bias: 'preceding' }
        : op;
    },
  };
}
