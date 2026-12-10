// Where typed text lands beside a prompt.
//
// The store replaces a `w:showingPlcHdr` prompt whole when text is inserted at either of
// its edges, so the characters go where the prompt began, not where the caret was pressed.
// The surface asks the same question the store answers, before the write, so the caret it
// places afterwards counts from the landing rather than from an offset the replacement
// made stale — which had left it past the paragraph's new end, with every later keystroke
// landing in the wrong place.

import type { OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import type { ContentControlBoundaryRecord, SemanticLayout } from '../layout/semantic-records.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import { placeholderControlForInsertion } from '../store/store/tree-op-content-controls.ts';
import { namedPlaceholderControl } from '../store/store/named-placeholder-control.ts';
import { isStruckControl } from '../store/store/struck-control-owner.ts';
import { partOfNodeId } from './surface-scope.ts';

/**
 * The caret offset after `textLength` characters land at `offset` in `paragraphId`. A tracked
 * insertion keeps the prompt, as the store does, so the text lands at `offset` itself. An
 * insertion that names its control (`inside`) replaces only that control's prompt.
 */
export function promptInsertionLanding(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  textLength: number,
  tracked = false,
  inside?: string
): number {
  if (tracked) return offset + textLength;
  const prompt =
    inside === undefined
      ? placeholderControlForInsertion(part, paragraphId, offset)
      : namedPlaceholderControl(part, paragraphId, inside);
  return (prompt?.offset ?? offset) + textLength;
}

/**
 * The control that OWNS a keystroke at the caret, or `undefined` when the text should land
 * where the store's default puts it. A text, date or list control is typed into, so its
 * trailing edge is still "inside". A content-locked or data-bound chip, a checkbox or a
 * picture is an atom: nothing is typed into it, and a caret at either edge types beside it.
 * The store's `refusesTypedContent` names the same kinds and places that text beside the
 * control. It reads each control's own lock, where this reads the inherited one; an inner
 * control under a locked outer one is refused either way. A control that a tracked deletion
 * strikes whole (`isStruckControl`) owns no keystroke either; `session` finds its part.
 */
export function insertOwnerOf(
  control: ContentControlBoundaryRecord | null,
  session: Parameters<typeof partOfNodeId>[0]
): string | undefined {
  if (!control) return undefined;
  // A control struck whole is deleted content: the text lands beside the deletion instead.
  const part = partOfNodeId(session, control.id);
  if (part && isStruckControl(part, control.id)) return undefined;
  if (control.effectiveLock === 'contentLocked' || control.effectiveLock === 'sdtContentLocked') {
    return undefined;
  }
  if (control.bound) return undefined;
  // A check box, a picture, and a drop-down list take no typed text (`refusesTypedContent`).
  if (['checkbox', 'picture', 'dropdown'].includes(control.controlType)) return undefined;
  return control.id;
}

/**
 * The keyboard's `insertText`, owned by the control the caret sits in when one does. Named,
 * the control's trailing edge means "the end of the field", so typing after the last character
 * of a control stays inside it; unnamed, the store's default lands the text beside
 * the control, which is right for a hyperlink and wrong for a form field.
 */
export function typedInsertText(
  target: { readonly paragraphId: string; readonly offset: number },
  text: string,
  inside: string | undefined
): TreeDocOp {
  return {
    op: 'insertText',
    paragraphId: target.paragraphId,
    offset: target.offset,
    text,
    ...(inside === undefined ? {} : { inside }),
  };
}

/**
 * Where typing goes when the selection is exactly one inline prompt (`w:showingPlcHdr`,
 * ECMA-376 Part 1, §17.5.2.39), as the arrow keys and a click select it. The insert names
 * that control and replaces its prompt, with no deletion first. Adjacent prompts share their
 * edges, so after a deletion the offset alone would name the prompt before it. Null for any
 * other selection, in suggesting mode (`tracked`), and for a control that typing cannot enter.
 */
export function selectedPromptTyping(
  layout: SemanticLayout,
  selection: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0],
  tracked: boolean
): { readonly target: { paragraphId: string; offset: number }; readonly inside: string } | null {
  const { anchor, head } = selection;
  if (tracked || anchor.paragraphId !== head.paragraphId || anchor.offset === head.offset)
    return null;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  const control = (layout.contentControls ?? []).find(
    (record) =>
      record.placeholder &&
      record.range?.paragraphId === head.paragraphId &&
      record.range.start === from &&
      record.range.end === to
  );
  const inside = control ? insertOwnerOf(control, session) : undefined;
  return inside ? { target: { paragraphId: head.paragraphId, offset: from }, inside } : null;
}

/** Where typed text goes: the ops that clear the way, the insertion point, and its owner. */
export function typingDestination(
  plan: {
    readonly ops: readonly TreeDocOp[];
    readonly replaceAt?: { readonly paragraphId: string; readonly offset: number };
    readonly collapseTo: { readonly paragraphId: string; readonly offset: number };
    readonly outsidePromptId?: string;
  },
  prompt: ReturnType<typeof selectedPromptTyping>,
  caretOwner: () => string | undefined
): {
  readonly ops: readonly TreeDocOp[];
  readonly target: { readonly paragraphId: string; readonly offset: number };
  readonly inside: string | undefined;
} {
  if (prompt) return { ops: [], target: prompt.target, inside: prompt.inside };
  // In SUGGESTING the deletion keeps the characters it strikes, so the replacement goes
  // after them — only then are the two halves adjacent, which is what lets the pane
  // fold them into one `Replaced "x" with "y"` card. The plan's `replaceAt` owns that
  // rule for every replacing lane, including where the range spans paragraph marks.
  const target = plan.replaceAt ?? plan.collapseTo;
  // The caret's own control OWNS the insert: at a control's trailing edge the store's
  // default lands beside it (right for a link), but typing stays inside a control.
  const inside = !plan.outsidePromptId && plan.ops.length === 0 ? caretOwner() : undefined;
  return { ops: plan.ops, target, inside };
}
