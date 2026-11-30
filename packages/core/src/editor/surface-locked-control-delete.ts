// Backspace and Delete beside, or over, an inline control the caret treats as one unit.
//
// A control whose content is locked (`contentLocked`, `sdtContentLocked`) is never removed by
// the press that reaches it. The first press beside it SELECTS the whole control, so the reader
// sees what the next press will take; a second press, with the control selected, removes it.
// The store decides whether that removal is allowed: `contentLocked` lets the control go,
// `sdtContentLocked` refuses it. A checkbox or a picture still goes in one press, because its
// glyph is the whole control and there is nothing to show before it goes.
//
// A selection that covers a whole content-locked control removes it, together with the text
// around it in the same paragraph. Deleting the range as text alone touched the locked
// characters, so the store refused the whole edit.
//
// A selection that covers a whole unlocked inline control (`w:sdt`, CT_SdtRun, ECMA-376
// §17.5.2.31) and more removes it too. Deleting only its text left an empty `w:sdtContent`
// (§17.5.2.36) that drew nothing, so the reader could not see or reach it. A selection that
// holds exactly the control's content keeps the control: the store then shows its prompt
// (`w:showingPlcHdr`, §17.5.2.39). An `sdtLocked` control (`w:lock`, CT_Lock, §17.5.2.23) can
// never be removed, so a covering selection deletes its content on its own and the control
// stays with its prompt.
//
// The rule is the same with either `lockedControlNavigation` value.

import type {
  ContentControlBoundaryRecord,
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

function contentLockedInline(control: ContentControlBoundaryRecord): boolean {
  return (
    control.level === 'inline' &&
    control.range !== undefined &&
    control.range.start < control.range.end &&
    (control.effectiveLock === 'contentLocked' || control.effectiveLock === 'sdtContentLocked')
  );
}

/**
 * What `[from, to)` in one paragraph does with `control` as a whole, or null when it leaves the
 * control to the ordinary text rules.
 *
 * - `remove`: the control goes as a node. A content-locked control goes when the range holds
 *   it, exactly or with more. An unlocked one goes only when the range holds more than its
 *   content, on either side or across a paragraph mark (`crossesMark`).
 * - `empty`: the control stays and only its content goes, as its own deletion, so the store
 *   shows its prompt. An `sdtLocked` control can never be removed.
 *
 * A range of exactly an unlocked control's content returns null: deleting that text empties the
 * control, and the store shows its prompt.
 */
function coveredControlAction(
  control: ContentControlBoundaryRecord,
  from: number,
  to: number,
  crossesMark: boolean
): 'remove' | 'empty' | null {
  const range = control.range;
  if (control.level !== 'inline' || !range || range.start >= range.end) return null;
  if (range.start < from || range.end > to) return null;
  if (contentLockedInline(control)) return 'remove';
  if (control.effectiveLock === 'sdtLocked') return 'empty';
  if (control.effectiveLock !== 'unlocked') return null;
  return crossesMark || range.start > from || range.end < to ? 'remove' : null;
}

/**
 * The ops that remove `[from, to)` in one paragraph when it covers at least one whole control
 * that the range removes or empties (see `coveredControlAction`). Each outermost such control
 * goes as a node, or keeps its node and loses its content in a deletion of its own. The text
 * between them goes as text. Ops run from the end of the range back, so no op shifts the
 * offsets of the ops after it. Null when the range covers no such control.
 *
 * `crossesMark` is true when this paragraph is one piece of a range that crosses a paragraph
 * mark: a control that fills the piece is then still inside a larger range.
 */
export function coveredControlOps(
  layout: SemanticLayout,
  from: SemanticPosition,
  to: SemanticPosition,
  crossesMark = false
): TreeDocOp[] | null {
  const inParagraph = (layout.contentControls ?? []).filter(
    (control) => control.range?.paragraphId === from.paragraphId
  );
  const holdsUnremovable = (control: ContentControlBoundaryRecord): boolean =>
    inParagraph.some(
      (inner) =>
        inner !== control &&
        inner.nestingDepth > control.nestingDepth &&
        inner.range!.start >= control.range!.start &&
        inner.range!.end <= control.range!.end &&
        (inner.effectiveLock === 'sdtLocked' || inner.effectiveLock === 'sdtContentLocked')
    );
  const covered = inParagraph.flatMap((control) => {
    const action = coveredControlAction(control, from.offset, to.offset, crossesMark);
    // An unlocked control that holds a control locked against removal cannot go as a node:
    // the store refuses the removal. Its text goes as text, as before.
    if (action === 'remove' && !contentLockedInline(control) && holdsUnremovable(control))
      return [];
    return action ? [{ control, action }] : [];
  });
  const outermost = covered
    .filter(
      ({ control }) =>
        !covered.some(
          ({ control: other }) =>
            other !== control &&
            other.range!.start <= control.range!.start &&
            other.range!.end >= control.range!.end &&
            other.nestingDepth < control.nestingDepth
        )
    )
    .sort((a, b) => b.control.range!.start - a.control.range!.start);
  if (outermost.length === 0) return null;
  const paragraphId = from.paragraphId;
  const ops: TreeDocOp[] = [];
  let end = to.offset;
  for (const { control, action } of outermost) {
    const { start: controlStart, end: controlEnd } = control.range!;
    if (controlEnd < end) ops.push({ op: 'deleteText', paragraphId, start: controlEnd, end });
    ops.push(
      action === 'remove'
        ? { op: 'removeContentControl', controlId: control.id, keepContent: false }
        : { op: 'deleteText', paragraphId, start: controlStart, end: controlEnd }
    );
    end = controlStart;
  }
  if (from.offset < end) ops.push({ op: 'deleteText', paragraphId, start: from.offset, end });
  return ops;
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
  if (anchor.offset !== head.offset) {
    // A tracked range deletion is planned as text: the store strikes a covered control whole.
    if (input.tracked) return null;
    const [from, to] = anchor.offset < head.offset ? [anchor, head] : [head, anchor];
    const ops = coveredControlOps(input.layout, from, to);
    return ops ? { kind: 'remove', ops, collapseTo: from } : null;
  }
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
