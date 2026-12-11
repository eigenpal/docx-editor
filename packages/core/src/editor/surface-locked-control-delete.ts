// Backspace and Delete beside, or over, an inline control the caret treats as one unit.
//
// A control whose content is locked (`contentLocked`, `sdtContentLocked`) is never removed by
// the press that reaches it. The first press beside it SELECTS the whole control, so the reader
// sees what the next press will take; a second press, with the control selected, removes it.
// The store decides whether that removal is allowed: `contentLocked` lets the control go,
// `sdtContentLocked` refuses it. A checkbox or a picture still goes in one press, because its
// glyph is the whole control and there is nothing to show before it goes.
//
// A selection over controls is the range deletion's job (`covered-control-delete.ts`), which
// removes a control or keeps it with its prompt, as far as its lock allows.
//
// The rule is the same with either `lockedControlNavigation` value.

import type {
  SemanticLayout,
  SemanticPosition,
  SemanticSelection,
} from '@docx-editor.dev/core/layout';
import type { TreeDocOp } from '@docx-editor.dev/core/store';

/** An inline control beside the caret, as the store reports it. */
export interface InlineControlBesideCaret {
  readonly controlId: string;
  readonly start: number;
  readonly end: number;
  /** The control's content is locked: the first press selects it instead of removing it. */
  readonly contentLocked: boolean;
  /** The control is already proposed for deletion: the key steps over it. */
  readonly struck?: boolean;
}

/** What a Backspace or Delete does with an atomic inline control, when one is involved. */
export type AtomicControlDeletion =
  | { readonly kind: 'select'; readonly selection: SemanticSelection }
  | {
      readonly kind: 'remove';
      readonly ops: readonly TreeDocOp[];
      readonly collapseTo: SemanticPosition;
    };

export interface AtomicControlDeletionInput {
  readonly layout: SemanticLayout;
  readonly selection: SemanticSelection;
  readonly direction: 'backward' | 'forward';
  /** A collapsed caret as the reader sees it (hidden paragraph marks resolved). */
  readonly shown: (position: SemanticPosition) => SemanticPosition;
  /** The atomic inline control whose content ends (`before`) or starts (`after`) here. */
  readonly controlBeside: (
    position: SemanticPosition,
    side: 'before' | 'after'
  ) => InlineControlBesideCaret | null;
  /**
   * The deletion is tracked. A removal is then a tracked deletion of the control's characters,
   * which the store writes as one proposal holding the whole control.
   */
  readonly tracked?: boolean;
}

/**
 * What Backspace (`backward`) or Delete (`forward`) does with an atomic inline control, or
 * null when the key has no atomic control to act on and its ordinary rules apply.
 */
export function atomicControlDeletion(
  input: AtomicControlDeletionInput
): AtomicControlDeletion | null {
  const { anchor, head } = input.selection;
  if (anchor.paragraphId !== head.paragraphId) return null;
  // A range is the range deletion's job: it handles the controls the range covers.
  if (anchor.offset !== head.offset) return null;
  const position = input.shown(head);
  const backward = input.direction === 'backward';
  const control = input.controlBeside(position, backward ? 'before' : 'after');
  if (!control) return null;
  const start = { paragraphId: position.paragraphId, offset: control.start };
  const end = { paragraphId: position.paragraphId, offset: control.end };
  if (control.struck) {
    const past = backward ? start : end;
    return { kind: 'select', selection: { anchor: past, head: past } };
  }
  if (control.contentLocked) {
    return {
      kind: 'select',
      selection: backward ? { anchor: end, head: start } : { anchor: start, head: end },
    };
  }
  return {
    kind: 'remove',
    ops: input.tracked
      ? [
          {
            op: 'deleteText',
            paragraphId: position.paragraphId,
            start: control.start,
            end: control.end,
          },
        ]
      : [{ op: 'removeContentControl', controlId: control.controlId, keepContent: false }],
    // A tracked removal leaves the control in place, struck: a forward press moves past it,
    // or the next press would find the same control and strike nothing new.
    collapseTo: backward ? start : input.tracked ? end : position,
  };
}
