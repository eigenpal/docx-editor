// Where typed text lands beside a prompt.
//
// The store replaces a `w:showingPlcHdr` prompt whole when text is inserted at either of
// its edges, so the characters go where the prompt began, not where the caret was pressed.
// The surface asks the same question the store answers, before the write, so the caret it
// places afterwards counts from the landing rather than from an offset the replacement
// made stale — which had left it past the paragraph's new end, with every later keystroke
// landing in the wrong place.

import {
  findNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import type { ContentControlBoundaryRecord } from '../layout/semantic-records.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import { placeholderControlForInsertion } from '../store/store/tree-op-content-controls.ts';
import { namedPlaceholderControl } from '../store/store/named-placeholder-control.ts';
import { leavesEmptiedControl } from '../store/store/covered-control-delete.ts';
import { isStruckControl } from '../store/store/struck-control-owner.ts';
import { isTemporaryControl, showsPlaceholderIn } from '../store/store/tree-op-nodes.ts';
import { trackedPromptSpan } from '../store/store/tracked-content-control-value.ts';
import { retractedLengthOf, struckLengthOf } from '../store/store/tree-op-retraction.ts';
import { contentControlRecordsInPart } from '../layout/content-control-boundary-layout.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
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
 * Whether a control goes at its first edit (`w:temporary`, ECMA-376 Part 1, 17.5.2.43). Text that
 * replaces its value then has no control to name: the deletion comes first and unwraps it.
 */
function goesAtFirstEdit(
  control: ContentControlBoundaryRecord,
  session: Parameters<typeof partOfNodeId>[0]
): boolean {
  const part = partOfNodeId(session, control.id);
  const node = part && findNode(part, control.id);
  return !!node && isTemporaryControl(node);
}

/** {@link insertOwnerOf} for text that replaces a range the control holds, after the deletion. */
export function replacementOwnerOf(
  control: ContentControlBoundaryRecord,
  session: Parameters<typeof partOfNodeId>[0]
): string | undefined {
  return goesAtFirstEdit(control, session) ? undefined : insertOwnerOf(control, session);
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
 * The controls in `paragraphId` that show a prompt, innermost first. They come from the
 * paragraph's own part, because the layout has no records for footnotes and endnotes.
 */
const promptRecordsAt = (part: OoxmlPart, paragraphId: string) =>
  contentControlRecordsInPart(part, new Set([paragraphId]))
    .filter(({ id }) => showsPlaceholderIn(findNode(part, id)!, paragraphId, part))
    .sort((a, b) => b.nestingDepth - a.nestingDepth);

/** Text that goes into one control's prompt: no deletion first, and the insert names its owner. */
export interface PromptTextPlan {
  readonly ops: readonly TreeDocOp[];
  readonly collapseTo: { readonly paragraphId: string; readonly offset: number };
  readonly textOwnerId: string;
  readonly landsAt?: number;
  readonly composesAsTyping: true;
}

/**
 * Typing in editing mode when the selection is exactly one inline prompt (`w:showingPlcHdr`,
 * ECMA-376 Part 1, §17.5.2.39), as the arrow keys and a click select it. The insert names
 * that control and replaces its prompt, with no deletion first. Adjacent prompts share their
 * edges, so after a deletion the offset alone would name the prompt before it. Null for any
 * other selection, and for a control that typing cannot enter.
 */
function selectedPromptPlan(
  selection: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0]
): PromptTextPlan | null {
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId || anchor.offset === head.offset) return null;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  const part = partOfNodeId(session, head.paragraphId);
  const control = (part ? promptRecordsAt(part, head.paragraphId) : []).find(
    (record) =>
      record.range?.paragraphId === head.paragraphId &&
      record.range.start === from &&
      record.range.end === to
  );
  const textOwnerId = insertOwnerOf(control ?? null, session);
  if (textOwnerId === undefined) return null;
  const collapseTo = { paragraphId: head.paragraphId, offset: from };
  return { ops: [], collapseTo, textOwnerId, composesAsTyping: true };
}

/**
 * Typing in suggesting mode when the selection is in the prompt of a control: at an edge, in
 * the middle, over a part, or over all of it. As in editing mode the text replaces the whole
 * prompt, but the store strikes the prompt and keeps it, so the text goes after it. Null when
 * the selection reaches outside the prompt, or the control cannot hold the proposal.
 *
 * A range names its own prompt, the innermost one that holds it. Adjacent prompts share an edge,
 * so the control at the caret (`caretOwner`) can be the one after it.
 */
function trackedPromptPlan(
  selection: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0],
  author: string,
  caretOwner: (() => string | undefined) | undefined
): PromptTextPlan | null {
  const { anchor, head } = selection;
  const { paragraphId } = head;
  if (anchor.paragraphId !== paragraphId) return null;
  const part = partOfNodeId(session, paragraphId);
  const paragraph = part && findNode(part, paragraphId);
  if (!part || paragraph?.kind !== 'paragraph') return null;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  /** The prompt of `controlId`, when it holds the whole selection. */
  const holding = (controlId: string) => {
    const span = trackedPromptSpan(part, paragraphId, controlId);
    return span && span.start <= from && span.end >= to ? span : null;
  };
  const controlId =
    from < to
      ? insertOwnerOf(
          promptRecordsAt(part, paragraphId).find(({ id }) => holding(id)) ?? null,
          session
        )
      : caretOwner?.();
  const span = controlId === undefined ? null : holding(controlId);
  if (controlId === undefined || !span) return null;
  // The strike removes a prompt that is the author's own pending text, so what follows moves.
  const landsAt = span.end - retractedLengthOf(paragraph, span.start, span.end, author);
  const collapseTo = { paragraphId, offset: span.end };
  return { ops: [], collapseTo, textOwnerId: controlId, landsAt, composesAsTyping: true };
}

/** The plan for typed text whose selection is in one prompt, in suggesting mode (`author`) or not. */
export const promptTextPlan = (
  selection: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0],
  author: string | undefined,
  caretOwner: (() => string | undefined) | undefined
): PromptTextPlan | null =>
  author
    ? trackedPromptPlan(selection, session, author, caretOwner)
    : selectedPromptPlan(selection, session);

/**
 * The innermost control that takes typed text and whose value the range ends: text that replaces
 * the range is part of that value (`w:sdtContent`, ECMA-376 Part 1, 17.5.2.36).
 */
export function valueOwnerOf(
  { anchor, head }: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0]
): string | undefined {
  const { paragraphId } = head;
  if (anchor.paragraphId !== paragraphId || anchor.offset === head.offset) return undefined;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  const part = partOfNodeId(session, paragraphId);
  const records = part ? contentControlRecordsInPart(part, new Set([paragraphId])) : [];
  const control = records
    .filter(({ range }) => range?.paragraphId === paragraphId && range.end === to)
    .filter(({ range }) => range!.start <= from)
    .sort((a, b) => b.nestingDepth - a.nestingDepth)[0];
  return insertOwnerOf(control ?? null, session);
}

/**
 * In editing mode, the control whose value the range starts with, when a prompt ends there.
 * The offset alone names the prompt there, so the text that replaces the range names the control.
 * The range is in document order, and it can end in a later paragraph.
 */
export function valueAfterPromptOwner(
  { anchor, head }: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0]
): string | undefined {
  const { paragraphId, offset: from } = anchor;
  const to = head.paragraphId === paragraphId ? head.offset : Infinity;
  const part = partOfNodeId(session, paragraphId);
  if (!part || from === to) return undefined;
  if (!promptRecordsAt(part, paragraphId).some(({ range }) => range?.end === from))
    return undefined;
  const controls = contentControlRecordsInPart(part, new Set([paragraphId]))
    .filter(({ range }) => range?.paragraphId === paragraphId && range.start === from)
    .filter((record) => !goesAtFirstEdit(record, session))
    .sort((a, b) => b.nestingDepth - a.nestingDepth);
  // A range past the control's end empties the control, and the text fills it.
  const control = controls.find(({ range }) => range!.end >= to) ?? controls[0];
  return insertOwnerOf(control ?? null, session);
}

/**
 * {@link valueAfterPromptOwner} for several lines of text, when `ops`, the untracked deletion of the
 * range, leave that control empty. The lines fill it, as one line does, and a paragraph break cannot
 * divide it. Unnamed, they would replace the prompt before it.
 */
export function emptiedAfterPromptOwner(
  selection: SemanticSelection,
  ops: readonly TreeDocOp[],
  session: Parameters<typeof partOfNodeId>[0]
): string | undefined {
  const { anchor, head } = selection;
  const part = partOfNodeId(session, anchor.paragraphId);
  const paragraph = part && findNode(part, anchor.paragraphId);
  if (paragraph?.kind !== 'paragraph') return undefined;
  const end = anchor.paragraphId === head.paragraphId ? head.offset : Infinity;
  if (!leavesEmptiedControl(paragraph, ops, anchor.offset, end)) return undefined;
  // The lines go after a prompt that the range goes past, and after a control that only held a
  // temporary prompt: neither has a value.
  const passes = promptRecordsAt(part!, anchor.paragraphId).some(
    (record) =>
      record.range?.start === anchor.offset &&
      (record.range.end < end || goesAtFirstEdit(record, session))
  );
  if (passes) return undefined;
  return valueAfterPromptOwner(selection, session);
}

/**
 * {@link valueOwnerOf} when the deletion strikes nothing new: the selected text is the author's
 * own pending text, which goes, or it is struck already. No new struck text then holds the
 * insertion in the control, so the insertion must name the control.
 */
export function pendingValueOwner(
  selection: SemanticSelection,
  session: Parameters<typeof partOfNodeId>[0],
  author: string
): string | undefined {
  const { anchor, head } = selection;
  const part = partOfNodeId(session, head.paragraphId);
  const paragraph = part && findNode(part, head.paragraphId);
  if (anchor.paragraphId !== head.paragraphId || paragraph?.kind !== 'paragraph') return undefined;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  return strikesNothing(paragraph, from, to, author) ? valueOwnerOf(selection, session) : undefined;
}

/**
 * Whether a tracked deletion of `[from, to)` strikes nothing new: the text is `author`'s own
 * pending insertion (`w:ins`, ECMA-376 Part 1, 17.13.5.18), which goes, or it is struck already.
 */
export function strikesNothing(
  paragraph: OoxmlParagraphNode,
  from: number,
  to: number,
  author: string
): boolean {
  const gone = retractedLengthOf(paragraph, from, to, author);
  return gone + struckLengthOf(paragraph, from, to) === to - from;
}

/**
 * {@link insertOwnerOf} for the control at the caret. In suggesting mode (`author`), a caret at
 * the start of a prompt can also end the author's own pending text (`w:ins`, ECMA-376 Part 1,
 * 17.13.5.18). The next letter then continues that text, and the prompt stays.
 *
 * `continues`: the letter follows typed text that ends at the caret. A control that starts there
 * does not hold that text, as when the first letter unwraps a temporary control before it
 * (`w:temporary`, 17.5.2.43). The letter stays with the text.
 */
export function typedTextOwner(
  control: ContentControlBoundaryRecord | null,
  { paragraphId, offset }: SemanticPosition,
  session: Parameters<typeof partOfNodeId>[0],
  author: string | undefined,
  continues = false
): string | undefined {
  const { range } = control ?? {};
  if (continues && range?.paragraphId === paragraphId && range.start === offset) return undefined;
  const owner = insertOwnerOf(control, session);
  if (!owner || !author || offset === 0) return owner;
  const part = partOfNodeId(session, paragraphId);
  const paragraph = part && findNode(part, paragraphId);
  if (!part || paragraph?.kind !== 'paragraph') return owner;
  if (retractedLengthOf(paragraph, offset - 1, offset, author) === 0) return owner;
  const startsHere = promptRecordsAt(part, paragraphId).some(
    ({ id, range }) => id === owner && range?.start === offset
  );
  return startsHere ? undefined : owner;
}

/** Where typed text goes: the ops that clear the way, the insertion point, and its owner. */
export function typingDestination(
  plan: {
    readonly ops: readonly TreeDocOp[];
    readonly replaceAt?: { readonly paragraphId: string; readonly offset: number };
    readonly collapseTo: { readonly paragraphId: string; readonly offset: number };
    readonly outsidePromptId?: string;
    readonly textOwnerId?: string;
  },
  caretOwner: () => string | undefined,
  session: Parameters<typeof partOfNodeId>[0]
): {
  readonly ops: readonly TreeDocOp[];
  readonly target: { readonly paragraphId: string; readonly offset: number };
  readonly inside: string | undefined;
} {
  // In SUGGESTING the deletion keeps the characters it strikes, so the replacement goes
  // after them — only then are the two halves adjacent, which is what lets the pane
  // fold them into one `Replaced "x" with "y"` card. The plan's `replaceAt` owns that
  // rule for every replacing lane, including where the range spans paragraph marks.
  const target = plan.replaceAt ?? plan.collapseTo;
  // The caret's own control OWNS the insert: at a control's trailing edge the store's
  // default lands beside it (right for a link), but typing stays inside a control.
  // A range from an empty block control into the next paragraph also has no ops. Its text goes
  // into that paragraph, which the control does not hold.
  const atCaret = !plan.outsidePromptId && plan.ops.length === 0 ? caretOwner() : undefined;
  const holds = atCaret && sharesParagraph(session, atCaret, target.paragraphId);
  return { ops: plan.ops, target, inside: plan.textOwnerId ?? (holds ? atCaret : undefined) };
}

/** Whether the control is in the paragraph (`CT_SdtRun`, 17.5.2.31) or holds it (17.5.2.29). */
function sharesParagraph(
  session: Parameters<typeof partOfNodeId>[0],
  controlId: string,
  paragraphId: string
): boolean {
  const part = partOfNodeId(session, paragraphId);
  const isIn = (id: string, holderId: string) => {
    let node = part && parentNodeOf(part, id);
    while (node && node.id !== holderId) node = parentNodeOf(part!, node.id);
    return !!node;
  };
  return isIn(controlId, paragraphId) || isIn(paragraphId, controlId);
}

/** The control whose prompt typed text replaces at the caret, or over the whole prompt. */
export function promptTakingText(
  session: Parameters<typeof partOfNodeId>[0],
  plan: Parameters<typeof typingDestination>[0],
  caretOwner?: () => string | undefined
): string | undefined {
  if (plan.ops.length > 0) return undefined;
  const { target, inside } = typingDestination(plan, caretOwner ?? (() => undefined), session);
  const part = inside && partOfNodeId(session, target.paragraphId);
  const control = part && findNode(part, inside);
  return control && showsPlaceholderIn(control, target.paragraphId, part) ? inside : undefined;
}
