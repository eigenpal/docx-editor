// The prompt that the caret is directly before, and outside.
//
// Text typed at the start of a `w:showingPlcHdr` prompt (ECMA-376 Part 1, §17.5.2.39) replaces
// the prompt. Text that replaces a range ending at that prompt does not: the range holds nothing
// of the prompt's control (`w:sdt`, CT_SdtRun, §17.5.2.31). After the first letter the caret is at
// the prompt's start in both cases, so the surface keeps which side it is on until it moves.
// Text typed directly before a control that holds a value has the same two sides.

import { findNode, type OoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import { leavesEmptiedControl } from '../store/store/covered-control-delete.ts';
import { isTemporaryControl } from '../store/store/tree-op-nodes.ts';
import { effectiveTextBias } from '../store/store/tree-op-trailing-edge-site.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import {
  insertOwnerOf,
  replacementOwnerOf,
  strikesNothing,
} from './content-control-prompt-landing.ts';
import { contentControlRecordsInPart } from '../layout/content-control-boundary-layout.ts';
import { forgetEmptiedPrompt, promptsIn, type Prompt } from './surface-prompt-deletion.ts';
import {
  contentControlPropertiesOf,
  contentControlsIn,
} from '../store/package/content-control-nodes.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { retractedLengthOf } from '../store/store/tree-op-retraction.ts';
import type { InlineInsertionBias } from '../store/store/text-edit-op-types.ts';
import type { TypingContinuation } from './surface-typing-continuation.ts';
import { rangeHoldsInlineDrawing } from './selected-drawing-record.ts';
import { partOfNodeId } from './surface-scope.ts';

type Session = Parameters<typeof partOfNodeId>[0];

export interface TypingPromptBoundary {
  /** Keep `controlId` as the control the caret is before and outside. */
  retainPromptBoundary(controlId?: string): void;
  /** An explicit selection, also at the same position. It tells the typing continuation. */
  clearPromptBoundary(): void;
  /** The retained control while it shows a prompt and the caret is still at its start. */
  promptBoundary(): string | undefined;
  /** As `promptBoundary`, also for a control that holds a value. */
  controlBoundary(): string | undefined;
  /** Whether the caret is at this position and outside a control that starts there. */
  outsideControlAt(paragraphId: string, offset: number): boolean;
  /** Whether the caret ends typed text and is outside a control that starts there. */
  typedBeside(): boolean;
}

export function createTypingPromptBoundary({
  session,
  selection: selectionOf,
  typingContinuation,
}: {
  readonly session: Session;
  selection(): SemanticSelection;
  readonly typingContinuation?: Pick<TypingContinuation, 'reselected' | 'staysBeside'>;
}): TypingPromptBoundary {
  let boundaryId: string | undefined;
  /** The retained control, when the selection is a caret that `startsAt` finds at its start. */
  const boundaryWhere = (startsAt: (caret: SemanticPosition, controlId: string) => boolean) => {
    const { anchor, head } = selectionOf();
    const collapsed = anchor.paragraphId === head.paragraphId && anchor.offset === head.offset;
    return boundaryId && collapsed && startsAt(head, boundaryId) ? boundaryId : undefined;
  };
  const controlBoundary = () =>
    boundaryWhere((caret, controlId) => controlsStartingAt(session, caret).includes(controlId));
  const promptBoundary = () =>
    boundaryWhere(({ paragraphId, offset }, controlId) =>
      promptsIn(partOfNodeId(session, paragraphId) ?? session.part(), paragraphId).some(
        ({ control, start, struck }) => control.id === controlId && start === offset && !struck
      )
    );
  return {
    promptBoundary,
    controlBoundary,
    outsideControlAt: (paragraphId, offset) => {
      const { head } = selectionOf();
      return head.paragraphId === paragraphId && head.offset === offset && !!controlBoundary();
    },
    typedBeside: () =>
      controlBoundary() !== undefined || !!typingContinuation?.staysBeside(selectionOf().head),
    retainPromptBoundary: (controlId) => {
      boundaryId = controlId;
    },
    clearPromptBoundary: () => {
      boundaryId = undefined;
      forgetEmptiedPrompt();
      typingContinuation?.reselected();
    },
  };
}

/** The inline controls that start at `offset`, the outermost first. */
function controlsStartingAt(
  session: Session,
  { paragraphId, offset }: SemanticPosition
): readonly string[] {
  const part = partOfNodeId(session, paragraphId);
  const paragraph = part && findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return [];
  const offsets = paragraphOffsetIndex(paragraph);
  return contentControlsIn(paragraph)
    .filter(({ node }) => offsets.spanOf(node)?.start === offset)
    .map(({ node }) => node.id);
}

/**
 * Whether a composition over the selection, in one paragraph, commits through typing. The browser
 * writes its text in one node and says nothing about the rest of the range, so the readback cannot
 * tell which side of a control edge in the range the text is on, or that a drawing went.
 */
export function rangeComposesAsTyping(
  session: Session,
  layout: SemanticLayout,
  selection: SemanticSelection
): boolean {
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId || anchor.offset === head.offset) return false;
  if (rangeHoldsInlineDrawing(layout, selection)) return true;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  const part = partOfNodeId(session, head.paragraphId);
  const paragraph = part && findNode(part, head.paragraphId);
  if (paragraph?.kind !== 'paragraph') return false;
  const offsets = paragraphOffsetIndex(paragraph);
  const holds = (offset: number) => offset > from && offset < to;
  return contentControlsIn(paragraph).some(({ node }) => {
    const span = offsets.spanOf(node);
    return span !== null && (holds(span.start) || holds(span.end));
  });
}

/** What a typing plan knows about the control that text replacing the range goes before. */
export interface BesidePlan {
  /** The prompt the edit is outside. */
  readonly outsidePromptId?: string;
  /** The prompt the range ends at. Its caret stays outside, so later letters keep the prompt. */
  readonly nextPromptId?: string;
  /** The control the range ends at, which the caret is before and outside after the edit. */
  readonly nextControlId?: string;
  /** The side of that control for an insertion that comes after the deletion. */
  readonly edgeBias?: InlineInsertionBias;
  /** A composition over the range goes where typed text goes. */
  readonly composesAsTyping?: true;
}

/** The parts of a range deletion plan that decide where the new text goes. */
interface RangePlan {
  readonly ops: readonly TreeDocOp[];
  readonly collapseTo?: SemanticPosition;
  readonly replaceAt?: SemanticPosition;
}

/** How the new text comes in: who suggests it, and whether a control can own it. */
interface Insertion {
  /** The author of a tracked insertion, or undefined in editing mode. */
  readonly author: string | undefined;
  /** One line of text. A break, a tab, or several lines belong to no control. */
  readonly text: boolean;
  /** One line of text, a line break, or a tab: it stays in the paragraph. */
  readonly inline: boolean;
}

/** `plan` with the control that starts where the range `[from, to)` ends. */
export function withNextControl<Plan extends { readonly ops: readonly TreeDocOp[] }>(
  session: Session,
  plan: Plan,
  from: SemanticPosition,
  to: SemanticPosition,
  insertion: Insertion
): Plan & BesidePlan {
  const next = controlAfterRange(session, from, to, plan.ops, insertion);
  if (!next) return plan;
  const tracked = insertion.author !== undefined;
  if (next.taken) return tracked ? Object.assign(plan, { composesAsTyping: true as const }) : plan;
  if (next.prompt) {
    // A tracked insertion follows the struck text, so beside a prompt it has its place.
    if (tracked) return Object.assign(plan, { nextControlId: next.id });
    // A control that the edit empties shows its prompt and takes the new text.
    if (!deletesWholeRange(session, plan.ops, from, to)) return plan;
    return Object.assign(plan, { nextPromptId: next.id, edgeBias: 'left' as const });
  }
  const edgeBias = { before: next.id };
  return Object.assign(plan, {
    nextControlId: next.id,
    ...(deletesWholeRange(session, plan.ops, from, to, tracked) ? { edgeBias } : {}),
  });
}

/**
 * `plan` for a range that ends inside `prompt`, which starts at `to`. The prompt is not part of the
 * edit, so a control that the edit empties takes what replaces the range `[from, to)`. A tracked
 * edit empties no control: a control that holds an end of that range takes its `text`.
 */
export function withCutPrompt<Plan extends RangePlan>(
  session: Session,
  plan: Plan,
  from: SemanticPosition,
  to: SemanticPosition,
  prompt: Pick<Prompt, 'control' | 'block'>,
  insertion: Insertion
): Plan & BesidePlan {
  // Read now: the plan finds `replaceAt` from the range that the caller shortened.
  const cut = { ...plan, replaceAt: plan.replaceAt ?? plan.collapseTo };
  const { id } = prompt.control;
  if (prompt.block) return { ...cut, outsidePromptId: id };
  const { author, text } = insertion;
  const tracked = author !== undefined;
  if (tracked && text && controlTakesText(session, from, to, plan.ops, insertion))
    return { ...cut, nextPromptId: id, edgeBias: 'left' };
  // A break or a tab goes before the first whole prompt that stays, so the cut prompt stays too.
  const held = tracked || text ? undefined : promptHeldAt(session, from);
  const whole = tracked || text ? undefined : firstPromptLeftIn(session, from, to, plan.ops);
  if (whole) return { ...cut, outsidePromptId: whole };
  if (!tracked && !held && !deletesWholeRange(session, plan.ops, from, to))
    return withNextControl(session, cut, from, to, insertion);
  const outer = outermostBefore(session, from, to, tracked, id);
  if (outer === undefined || outer === id) return { ...cut, outsidePromptId: id };
  return { ...cut, outsidePromptId: id, nextControlId: outer, edgeBias: { before: outer } };
}

/** The control that text with `plan` stays before, when the range ends at or in a prompt. */
export function outsideControlOf(plan: BesidePlan): string | undefined {
  return plan.outsidePromptId && (plan.nextControlId ?? plan.outsidePromptId);
}

/**
 * Whether `ops` delete all of `[from, to)`, so that what follows the range then starts at `from`.
 * A range can keep content, for example a control that cannot be edited (`w:lock`, §17.5.2.23). A
 * control that only loses its content stays and shows its placeholder (§17.5.2.39), which has text.
 * A tracked deletion only strikes that content.
 */
function deletesWholeRange(
  session: Session,
  ops: readonly TreeDocOp[],
  from: SemanticPosition,
  to: SemanticPosition,
  tracked = false
): boolean {
  const deleted = (paragraphId: string, start: number, end?: number): boolean => {
    const part = partOfNodeId(session, paragraphId);
    const paragraph = part && findNode(part, paragraphId);
    if (paragraph?.kind !== 'paragraph') return false;
    const offsets = paragraphOffsetIndex(paragraph);
    const stop = end ?? offsets.segments.at(-1)?.end ?? 0;
    if (!tracked && leavesEmptiedControl(paragraph, ops, start, stop, true)) return false;
    let left = stop - start;
    for (const op of ops) {
      if (op.op === 'deleteText' && op.paragraphId === paragraphId) left -= op.end - op.start;
      if (op.op !== 'removeContentControl' || op.keepContent !== false) continue;
      const control = contentControlsIn(paragraph).find(({ node }) => node.id === op.controlId);
      const span = control && offsets.spanOf(control.node);
      if (span) left -= span.end - span.start;
    }
    return left === 0;
  };
  if (from.paragraphId === to.paragraphId) return deleted(from.paragraphId, from.offset, to.offset);
  return (
    ops.some((op) => op.op === 'joinParagraphs' && op.secondId === to.paragraphId) &&
    deleted(from.paragraphId, from.offset) &&
    deleted(to.paragraphId, 0, to.offset)
  );
}

/**
 * The inline control that starts where the range `[from, to)` ends, when text that replaces the
 * range goes before it. `taken` when another control takes that text: a prompt that the range
 * starts in, or a control that holds one end of the range and not this control. A control that
 * `ops`, the deletion of the range, take away takes no text.
 */
function controlAfterRange(
  session: Session,
  from: SemanticPosition,
  to: SemanticPosition,
  ops: readonly TreeDocOp[],
  insertion: Insertion
): { readonly id: string; readonly prompt: boolean; readonly taken: boolean } | undefined {
  if (from.paragraphId === to.paragraphId && from.offset === to.offset) return undefined;
  const part = partOfNodeId(session, to.paragraphId) ?? session.part();
  const prompt = promptsIn(part, to.paragraphId).find(({ start }) => start === to.offset);
  if (prompt && (prompt.block || prompt.struck)) return undefined;
  const id = outermostBefore(session, from, to, insertion.author !== undefined, prompt?.control.id);
  if (id === undefined) return undefined;
  const taken = controlTakesText(session, from, to, ops, insertion);
  return { id, prompt: id === prompt?.control.id, taken };
}

/** Whether `ops` take the control away, or unwrap a temporary one (`w:temporary`, §17.5.2.43). */
function goesWith(ops: readonly TreeDocOp[], control: Prompt['control']): boolean {
  return isTemporaryControl(control) || removesControl(ops, control.id);
}

function removesControl(ops: readonly TreeDocOp[], id: string): boolean {
  return ops.some((op) => op.op === 'removeContentControl' && op.controlId === id);
}

/** The prompt that holds the character after `position`. */
function promptHeldAt(session: Session, { paragraphId, offset }: SemanticPosition) {
  const part = partOfNodeId(session, paragraphId) ?? session.part();
  return promptsIn(part, paragraphId).find(({ start, end }) => start <= offset && offset < end);
}

/** The first prompt in `[from, to)`, in the paragraph of `from`, whose control `ops` keep. */
function firstPromptLeftIn(
  session: Session,
  from: SemanticPosition,
  to: SemanticPosition,
  ops: readonly TreeDocOp[]
): string | undefined {
  const end = from.paragraphId === to.paragraphId ? to.offset : Infinity;
  const part = partOfNodeId(session, from.paragraphId) ?? session.part();
  return promptsIn(part, from.paragraphId).find(
    ({ start, control }) => start >= from.offset && start < end && !goesWith(ops, control)
  )?.control.id;
}

/**
 * Whether a prompt at `from`, or a control that holds one end of `[from, to)`, takes its text. A
 * break or tab that a control at `from` does not hold to `to` goes after that control. A tracked
 * insertion in the paragraph follows the struck text, so a control that holds all of it takes it.
 */
function controlTakesText(
  session: Session,
  from: SemanticPosition,
  to: SemanticPosition,
  ops: readonly TreeDocOp[],
  { author, text, inline }: Insertion
): boolean {
  const tracked = author !== undefined;
  const last = partOfNodeId(session, to.paragraphId) ?? session.part();
  const first = partOfNodeId(session, from.paragraphId) ?? last;
  const sameParagraph = from.paragraphId === to.paragraphId;
  const prompt = promptHeldAt(session, from);
  if (prompt && (tracked ? text && !sameParagraph : !isTemporaryControl(prompt.control)))
    return true;
  // Only an untracked deletion unwraps a temporary control (`w:temporary`, §17.5.2.43).
  const ownerOf = tracked && inline ? insertOwnerOf : replacementOwnerOf;
  const takesText = (
    side: OoxmlPart,
    paragraphId: string,
    holds: (start: number, end: number) => boolean
  ) =>
    contentControlRecordsInPart(side, new Set([paragraphId])).some(
      (record) =>
        record.range?.paragraphId === paragraphId &&
        holds(record.range.start, record.range.end) &&
        !removesControl(ops, record.id) &&
        ownerOf(record, session) !== undefined
    );
  const paragraph = findNode(last, to.paragraphId);
  if (tracked && inline && sameParagraph && paragraph?.kind === 'paragraph') {
    const strikes = (start: number, end: number) =>
      start < end && !strikesNothing(paragraph, start, end, author);
    // Struck text after the control, also of another author, goes before the new text.
    const endsStrike = (end: number) =>
      retractedLengthOf(paragraph, end, to.offset, author) === to.offset - end;
    return takesText(
      last,
      to.paragraphId,
      (start, end) =>
        from.offset < end &&
        end <= to.offset &&
        ((start <= from.offset && end === to.offset) ||
          (strikes(from.offset, to.offset) && !strikes(from.offset, start) && endsStrike(end)))
    );
  }
  return (
    takesText(
      last,
      to.paragraphId,
      (start, end) =>
        start < to.offset &&
        end === to.offset &&
        (!tracked || (sameParagraph && start < from.offset))
    ) ||
    (text &&
      takesText(
        first,
        from.paragraphId,
        (start, end) =>
          start <= from.offset && from.offset < end && (!sameParagraph || end <= to.offset)
      ))
  );
}

/**
 * The prompt at `offset`, where text that a control took now ends, when the edit unwrapped that
 * control (`w:temporary`, ECMA-376 Part 1, §17.5.2.43). Later text follows the text, not the prompt.
 */
function promptAfterUnwrapped(
  session: Session,
  controlId: string | undefined,
  paragraphId: string,
  offset: number
): string | undefined {
  const part = partOfNodeId(session, paragraphId);
  if (!part || controlId === undefined || findNode(part, controlId)) return undefined;
  return promptsIn(part, paragraphId).find(
    ({ start, block, struck }) => start === offset && !block && !struck
  )?.control.id;
}

/**
 * The control that text typed or pasted with `plan` now ends at, and outside, for the next text.
 * A prompt goes first, because the rules above decide which text it can take.
 */
export function controlBeside(
  session: Session,
  plan: BesidePlan,
  controlId: string | undefined,
  paragraphId: string,
  offset: number
): string | undefined {
  return (
    outsideControlOf(plan) ??
    plan.nextPromptId ??
    (controlId === undefined ? plan.nextControlId : undefined) ??
    promptAfterUnwrapped(session, controlId, paragraphId, offset) ??
    valueStartingAt(session, paragraphId, offset)
  );
}

/**
 * The outermost inline control that starts at `to` once `[from, to)` is deleted, and not before
 * `from`. A tracked deletion keeps the struck text, so only a control that starts at `to` counts.
 * The edit unwraps a temporary control (`w:temporary`, §17.5.2.43) that it cuts. With `promptId`, the
 * control shows that prompt or holds it.
 */
function outermostBefore(
  session: Session,
  from: SemanticPosition,
  to: SemanticPosition,
  tracked: boolean,
  promptId?: string
): string | undefined {
  const part = partOfNodeId(session, to.paragraphId);
  const paragraph = part && findNode(part, to.paragraphId);
  if (paragraph?.kind !== 'paragraph') return promptId;
  const offsets = paragraphOffsetIndex(paragraph);
  const controls = contentControlsIn(paragraph);
  const prompt = controls.find(({ node }) => node.id === promptId);
  const startsAfter = from.paragraphId === to.paragraphId ? from.offset : -1;
  const found = controls.find(({ node }) => {
    if (prompt && node !== prompt.node && !prompt.ancestors.includes(node)) return false;
    const span = offsets.spanOf(node);
    if (!span) return false;
    if (span.start === to.offset) return true;
    const cut = span.start > startsAfter && span.start < to.offset && span.end > to.offset;
    return cut && !tracked && !contentControlPropertiesOf(node).temporary;
  });
  return found?.node.id ?? promptId;
}

/** The outermost control at `offset` that shows no prompt. */
function valueStartingAt(
  session: Session,
  paragraphId: string,
  offset: number
): string | undefined {
  const part = partOfNodeId(session, paragraphId);
  if (!part || promptsIn(part, paragraphId).some(({ start }) => start === offset)) return undefined;
  return controlsStartingAt(session, { paragraphId, offset })[0];
}

/**
 * New text that stays before the control at its offset: `promptId`, which the edit is outside, or
 * else `controlId`, which the caret is outside. The next letters after a keystroke join that
 * keystroke's run (`bias: 'preceding'`) when a run can take them. Text that another control owns
 * (`inside`) already has its place, and beside a prompt it only names the side.
 */
export function besideControl(
  session: Session,
  op: TreeDocOp,
  promptId: string | undefined,
  controlId: string | undefined
): TreeDocOp {
  if (op.op !== 'insertText') return op;
  if (op.inside !== undefined) return promptId === undefined ? op : { ...op, bias: 'left' };
  const before = promptId ?? controlId;
  if (before === undefined) return op;
  // A text form field (`w:ffData`, ECMA-376 Part 1, §17.16.17) has its own insertion rules.
  if (op.textFormFieldId !== undefined) return { ...op, bias: 'left' };
  const part = partOfNodeId(session, op.paragraphId);
  const paragraph = part && findNode(part, op.paragraphId);
  const joined =
    paragraph?.kind === 'paragraph' ? effectiveTextBias(paragraph, op.offset, op.bias) : undefined;
  return { ...op, bias: joined ?? { before } };
}
