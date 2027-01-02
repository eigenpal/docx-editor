// The prompt that the caret is directly before, and outside.
//
// Text typed at the start of a `w:showingPlcHdr` prompt (ECMA-376 Part 1, §17.5.2.39) replaces
// the prompt. Text that replaces a range ending at that prompt does not: the range holds nothing
// of the prompt's control (`w:sdt`, CT_SdtRun, §17.5.2.31). After the first letter the caret is at
// the prompt's start in both cases, so the surface keeps which side it is on until it moves.
// Text typed directly before a control that holds a value has the same two sides.

import {
  findNode,
  type OoxmlElement,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { leavesEmptiedControl } from '../store/store/covered-control-delete.ts';
import {
  contentControlContentOf,
  isShowingInlinePlaceholder,
  isTemporaryControl,
  refusesTypedContent,
} from '../store/store/tree-op-nodes.ts';
import { isWholePrompt } from '../store/store/tracked-content-control-value.ts';
import { effectiveTextBias } from '../store/store/tree-op-trailing-edge-site.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import {
  insertOwnerOf,
  replacementOwnerOf,
  strikesNothing,
  valueAfterPromptOwner,
} from './content-control-prompt-landing.ts';
import { contentControlRecordsInPart } from '../layout/content-control-boundary-layout.ts';
import {
  forgetEmptiedPrompt,
  inlinePromptsIn,
  promptsIn,
  type Prompt,
} from './surface-prompt-deletion.ts';
import {
  contentControlPropertiesOf,
  contentControlsIn,
} from '../store/package/content-control-nodes.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { controlsStruckWhole } from '../store/store/tree-op-validate-controls.ts';
import { retractedLengthOf } from '../store/store/tree-op-retraction.ts';
import type { InlineInsertionBias } from '../store/store/text-edit-op-types.ts';
import type { TypingContinuation } from './surface-typing-continuation.ts';
import { rangeHoldsInlineDrawing } from './selected-drawing-record.ts';
import { partOfNodeId } from './surface-scope.ts';

type Session = Parameters<typeof partOfNodeId>[0];

export interface TypingPromptBoundary {
  /**
   * Keep `controlId` as the control the caret is before and outside. Without an id, keep the
   * control at `emptiedAt`, the caret after a replaced range, when it takes no typed text.
   */
  retainPromptBoundary(controlId?: string, emptiedAt?: SemanticPosition): void;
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
    retainPromptBoundary: (controlId, emptiedAt) => {
      boundaryId = controlId ?? (emptiedAt && controlWithoutTextAt(session, emptiedAt));
    },
    clearPromptBoundary: () => {
      boundaryId = undefined;
      forgetEmptiedPrompt();
      typingContinuation?.reselected();
    },
  };
}

/**
 * The control that starts at `position` and takes no typed text, such as a drop-down list
 * (`w:dropDownList`, ECMA-376 Part 1, §17.5.2.15). Text typed there goes before it.
 */
function controlWithoutTextAt(session: Session, position: SemanticPosition): string | undefined {
  const part = partOfNodeId(session, position.paragraphId);
  return controlsStartingAt(session, position).find((id) => {
    const control = part && findNode(part, id);
    return control && refusesTypedContent(control);
  });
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
 * tell which side of a control edge in the range the text is on, or that a drawing went. A prompt is
 * one unit, so the letters that are left of it are not a value.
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
  if (promptsIn(part!, head.paragraphId).some(({ start, end }) => start <= from && end >= to))
    return true;
  return contentControlsIn(paragraph).some(({ node }) => {
    const span = offsets.spanOf(node);
    return span !== null && (holds(span.start) || holds(span.end));
  });
}

/**
 * The ordered range `[from, to)` grown over the prompt (`w:showingPlcHdr`, ECMA-376 Part 1,
 * §17.5.2.39) that it starts in. A prompt is one unit, so what replaces the range leaves no part of
 * it as text. A `tracked` edit at a caret in the prompt also strikes it whole. A range or a caret
 * inside a block prompt always takes the whole prompt. Null when the range already holds the
 * prompt or goes past a block one, and for a prompt that holds a pending change or whose lock guards
 * its content (`ST_Lock`, §17.18.49). `sdtLocked` guards the control only.
 */
export function rangeOverWholePrompt(
  session: Session,
  { from, to }: { readonly from: SemanticPosition; readonly to: SemanticPosition },
  tracked: boolean
): SemanticSelection | null {
  const sameParagraph = from.paragraphId === to.paragraphId;
  const caret = sameParagraph && from.offset === to.offset;
  const outer = promptHeldAt(session, from, caret);
  const inner = outer?.block && inlinePromptHeldAt(session, from);
  const prompt = inner || outer;
  if (!prompt || prompt.contentLocked || prompt.struck) return null;
  const past = !(sameParagraph && to.offset <= prompt.end);
  const content = promptContent(session, prompt);
  if (!content || !isWholePrompt(content)) return null;
  // A control in a block prompt keeps its own edges, so the edit stays in the smaller one.
  if (prompt.block && contentControlsIn(content).length > 0) return null;
  const whole = { ...from, offset: prompt.start };
  // A block control holds the whole paragraph, so each place in the paragraph is in the prompt. A
  // range past the control does not grow. It would then hold the whole control and remove it, and
  // the rejection of a suggestion does not bring the control back.
  if (prompt.block) {
    const selected = from.offset === prompt.start && to.offset === prompt.end;
    return past || selected ? null : { anchor: whole, head: { ...to, offset: prompt.end } };
  }
  if (caret && (!tracked || from.offset === prompt.start)) return null;
  const endsInside = !past && to.offset < prompt.end;
  if (from.offset === prompt.start && !endsInside) return null;
  return { anchor: whole, head: endsInside ? { ...to, offset: prompt.end } : to };
}

/**
 * `plan`, an untracked deletion of `range`, for a range that starts in a block prompt, also at its
 * end, and goes past its paragraph. Without a range, or for other ranges, the plan stays as it is.
 * What replaces the range takes the whole prompt, so the text of the prompt before the range also
 * goes, and the new content starts where the prompt starts.
 */
export function withStartOfBlockPrompt<Plan extends RangePlan & { readonly replaceAt?: unknown }>(
  session: Session,
  plan: Plan,
  range: { readonly from: SemanticPosition; readonly to: SemanticPosition } | null
): Plan {
  if (!range || range.from.paragraphId === range.to.paragraphId) return plan;
  const { from } = range;
  const { paragraphId, offset } = from;
  const prompt = promptHeldAt(session, from, true);
  if (!prompt?.block || prompt.contentLocked || prompt.struck || prompt.start >= offset)
    return plan;
  const content = promptContent(session, prompt);
  if (!content || !isWholePrompt(content) || contentControlsIn(content).length > 0) return plan;
  const { start } = prompt;
  const rest: TreeDocOp = { op: 'deleteText', paragraphId, start, end: offset };
  const at = { ...from, offset: start };
  return { ...plan, ops: [...plan.ops, rest], collapseTo: at, replaceAt: at };
}

/**
 * What shows the prompt: the paragraph in a block control, as another paragraph of the control can
 * hold a value or a pending change, or the content of an inline control.
 */
function promptContent(session: Session, prompt: Prompt): OoxmlElement | null {
  if (!prompt.block) return contentControlContentOf(prompt.control) ?? null;
  const part = partOfNodeId(session, prompt.paragraphId);
  const paragraph = part && findNode(part, prompt.paragraphId);
  return paragraph?.kind === 'paragraph' ? paragraph : null;
}

/** What a typing plan knows about the control that text replacing the range goes before. */
export interface BesidePlan {
  /** The prompt the edit is outside. */
  readonly outsidePromptId?: string;
  /** The prompt the range ends at. Its caret stays outside, so later letters keep the prompt. */
  readonly nextPromptId?: string;
  /** The control the range ends at, which the caret is before and outside after the edit. */
  readonly nextControlId?: string;
  /**
   * The side of that control for an insertion that comes after the deletion, or the side of the
   * prompt that ends where the range starts.
   */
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
  if (next.taken) {
    if (tracked) return Object.assign(plan, { composesAsTyping: true as const });
    const textOwnerId = insertion.text && ownerOfUnwrapped(session, from, to);
    return textOwnerId
      ? Object.assign(plan, { textOwnerId, composesAsTyping: true as const })
      : plan;
  }
  if (next.prompt) {
    if (tracked)
      return Object.assign(plan, { nextControlId: next.id, edgeBias: { before: next.id } });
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
 * The innermost control that the range `[from, to)` leaves and that holds text before a temporary
 * control (`w:temporary`, ECMA-376 Part 1, §17.5.2.43) at `from`. The deletion takes that one, so
 * the control ends at `from`. The offset alone then names the prompt that starts at `to`.
 */
function ownerOfUnwrapped(
  session: Session,
  from: SemanticPosition,
  to: SemanticPosition
): string | undefined {
  const { paragraphId, offset } = from;
  if (!unwrapsControlAt(session, from, to)) return undefined;
  const end = to.paragraphId === paragraphId ? to.offset : Infinity;
  const part = partOfNodeId(session, paragraphId) ?? session.part();
  const owner = contentControlRecordsInPart(part, new Set([paragraphId]))
    .filter(({ range }) => range?.paragraphId === paragraphId)
    .filter(({ range }) => range!.start < offset && offset < range!.end && range!.end <= end)
    .sort((a, b) => b.nestingDepth - a.nestingDepth)[0];
  return owner && replacementOwnerOf(owner, session);
}

/**
 * Adds to `plan`, an untracked deletion of `[from, to)`, the side of a prompt that ends at `from`.
 * The prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) is not part of the edit, but after
 * the deletion the offset alone would name it. Content that is not `text` belongs to no control, so
 * it also goes after a prompt that the range starts with and goes past, and after a control that
 * only held a temporary prompt (`w:temporary`, §17.5.2.43).
 */
export function withPriorPrompt(
  session: Session,
  plan: { readonly ops: readonly TreeDocOp[] } & BesidePlan,
  from: SemanticPosition,
  to: SemanticPosition,
  text: boolean
): void {
  if (plan.ops.length === 0 || plan.outsidePromptId) return;
  sideOfPriorPrompt(session, plan, from, to, text);
  const next = text ? undefined : controlLeftAtEnd(session, plan.ops, from, to);
  if (!next) return;
  const after = typeof plan.edgeBias === 'object' && 'after' in plan.edgeBias;
  Object.assign(plan, after ? { ...next, edgeBias: plan.edgeBias } : next);
}

function sideOfPriorPrompt(
  session: Session,
  plan: { readonly ops: readonly TreeDocOp[] } & BesidePlan,
  from: SemanticPosition,
  to: SemanticPosition,
  text: boolean
): void {
  const sided = plan.edgeBias !== undefined || plan.nextPromptId !== undefined;
  if (sided && text) return;
  const part = partOfNodeId(session, from.paragraphId);
  const paragraph = part && findNode(part, from.paragraphId);
  if (paragraph?.kind !== 'paragraph') return;
  const offsets = paragraphOffsetIndex(paragraph);
  const controls = contentControlsIn(paragraph);
  const prompts = promptsIn(part!, from.paragraphId);
  const end = from.paragraphId === to.paragraphId ? to.offset : Infinity;
  /**
   * The side after `control`, and after each control that ends with it. Content that is not text
   * also goes after each control that the range goes to the end of.
   */
  const after = (control: Prompt['control']): InlineInsertionBias => {
    const stop = text ? offsets.spanOf(control)?.end : end;
    const held = controls.find((entry) => entry.node === control)?.ancestors ?? [];
    const outer = held.find((node) => offsets.spanOf(node)!.end <= stop!);
    return { after: (outer ?? control).id };
  };
  const prior = prompts.find(
    (prompt) => prompt.end === from.offset && prompt.start < prompt.end && !prompt.block
  );
  // A prompt that the edit empties stays there, and the new content goes after it.
  const emptied = prompts.find(
    ({ start, block, control }) => start === from.offset && !block && !goesWith(plan.ops, control)
  );
  const starting = controls.filter(({ node }) => offsets.spanOf(node)?.start === from.offset);
  const left = starting.find(({ node }) => !goesWith(plan.ops, node))?.node;
  // An emptied control at the end of the range takes the new content, and so does an emptied prompt
  // that the range holds when the content is text.
  const taken =
    valueLeftAfter(session, plan.ops, from, to, true) !== undefined ||
    (text &&
      prompts.some(
        ({ start, end: stop, control }) =>
          start > from.offset && stop <= end && !goesWith(plan.ops, control)
      ));
  const unwraps = !taken && unwrapsControlAt(session, from, to);
  const held =
    unwraps || prompts.some(({ start, end: stop }) => start === from.offset && start < stop);
  // A control that held a temporary prompt has no prompt to show. It is empty, so the new content
  // goes after it.
  const shell = held
    ? starting.find(({ node }) => !goesWith(plan.ops, node) && offsets.spanOf(node)!.end <= end)
        ?.node
    : undefined;
  const last = partOfNodeId(session, to.paragraphId) ?? part!;
  const promptAtEnd = promptsIn(last, to.paragraphId).find(
    ({ start, block, struck }) => start === to.offset && !block && !struck
  );
  /** The new content goes after `control`. The caret stays outside a prompt that the range ends at. */
  const goAfter = (control: Prompt['control']) =>
    Object.assign(plan, {
      edgeBias: after(control),
      ...(promptAtEnd ? { nextPromptId: promptAtEnd.control.id } : {}),
    });
  if (sided) {
    if (shell) goAfter(shell);
    return;
  }
  if (!prior || prior.struck) {
    if (emptied) {
      if (!emptied.struck && !text && emptied.end < end) goAfter(emptied.control);
    } else if (shell && (!text || promptAtEnd)) goAfter(shell);
    return;
  }
  // A control that starts with the range and goes past it keeps what replaces the range.
  if (starting.some(({ node }) => offsets.spanOf(node)!.end > end)) {
    if (unwraps && shell) goAfter(shell);
    else Object.assign(plan, { edgeBias: 'right' as const });
    return;
  }
  if (emptied) {
    goAfter(emptied.control);
    return;
  }
  // An emptied control that held a value takes the new content. Text that it takes names it, so
  // text here is for a control that takes none, such as a list, and goes before that control.
  const leftId = left?.id ?? valueLeftAfter(session, plan.ops, from, to);
  if (!leftId || text) {
    // The emptied control then shows its prompt, and the caret stays outside it.
    const edgeBias = after(prior.control);
    Object.assign(plan, { edgeBias, ...(leftId ? { nextPromptId: leftId } : {}) });
    return;
  }
  // An emptied control that started with a prompt is empty too, so the new content goes after it.
  const empty = shell ?? controls.find(({ node }) => node.id === leftId)!.node;
  const startsWithPrompt = prompts.some(({ start }) => start === offsets.spanOf(empty)!.start);
  if (startsWithPrompt || (left && unwraps)) goAfter(empty);
  else Object.assign(plan, { edgeBias: 'right' as const });
}

/**
 * The side before the outermost control that starts where the range `[from, to)` ends, when `ops`
 * delete all of the range's content. Content that belongs to no control goes there, after each
 * control that the edit empties, and the caret stays outside. Undefined beside a block prompt, or
 * one that holds a pending change.
 */
function controlLeftAtEnd(
  session: Session,
  ops: readonly TreeDocOp[],
  from: SemanticPosition,
  to: SemanticPosition
): BesidePlan | undefined {
  const first = partOfNodeId(session, from.paragraphId);
  const beside = ({ start, end, block }: Prompt) =>
    !block && start < end && (start === from.offset || end === from.offset);
  if (!first) return undefined;
  if (!promptsIn(first, from.paragraphId).some(beside) && !unwrapsControlAt(session, from, to))
    return undefined;
  const part = partOfNodeId(session, to.paragraphId);
  const prompt = part && promptsIn(part, to.paragraphId).find(({ start }) => start === to.offset);
  if (prompt?.block || prompt?.struck) return undefined;
  const id = outermostBefore(session, from, to, false, prompt?.control.id);
  if (id === undefined || !deletesWholeRange(session, ops, from, to, true)) return undefined;
  if (emptiesValue(session, ops, from, to)) return undefined;
  const nextPromptId = id === prompt?.control.id ? id : undefined;
  return { nextControlId: id, nextPromptId, edgeBias: { before: id } };
}

/**
 * Whether `ops`, the deletion of `[from, to)`, empty a control that starts with a value. That
 * control then shows a placeholder (`w:showingPlcHdr`, §17.5.2.39) and takes the new content. One
 * that starts with a prompt stays empty.
 */
function emptiesValue(
  session: Session,
  ops: readonly TreeDocOp[],
  from: SemanticPosition,
  to: SemanticPosition
): boolean {
  const empties = (paragraphId: string, start: number, end: number) => {
    const part = partOfNodeId(session, paragraphId);
    const paragraph = part && findNode(part, paragraphId);
    if (paragraph?.kind !== 'paragraph') return false;
    const offsets = paragraphOffsetIndex(paragraph);
    const prompts = promptsIn(part!, paragraphId);
    return contentControlsIn(paragraph).some(({ node, ancestors }) => {
      const span = offsets.spanOf(node);
      if (!span || span.start < start || span.end > end || span.start === span.end) return false;
      if ([node, ...ancestors].some((control) => goesWith(ops, control))) return false;
      return !prompts.some((prompt) => prompt.start === span.start);
    });
  };
  if (from.paragraphId === to.paragraphId) return empties(from.paragraphId, from.offset, to.offset);
  return empties(from.paragraphId, from.offset, Infinity) || empties(to.paragraphId, 0, to.offset);
}

/**
 * The innermost control that ends where the range `[from, to)` ends, when `ops` empty it and delete
 * all that the range holds before it. After the deletion it starts at `from`.
 */
function valueLeftAfter(
  session: Session,
  ops: readonly TreeDocOp[],
  from: SemanticPosition,
  to: SemanticPosition,
  outer = false
): string | undefined {
  const { paragraphId } = from;
  const part = partOfNodeId(session, paragraphId);
  const paragraph = part && findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph' || to.paragraphId !== paragraphId) return undefined;
  const offsets = paragraphOffsetIndex(paragraph);
  const ending = contentControlsIn(paragraph).filter(({ node }) => {
    const span = offsets.spanOf(node);
    if (!span || span.start === span.end || (outer && goesWith(ops, node))) return false;
    return span.start > from.offset && span.end === to.offset;
  });
  const control = ending.at(-1)?.node;
  if (!control || goesWith(ops, control) || isShowingInlinePlaceholder(control)) return undefined;
  const { start } = offsets.spanOf(control)!;
  const before = ops.filter((op) => op.op !== 'deleteText' || op.start < start);
  return deletesWholeRange(session, before, from, { paragraphId, offset: start })
    ? control.id
    : undefined;
}

/**
 * In editing mode, the control that takes the text that replaces `[from, to)` when a prompt ends at
 * `from`: the control whose value the range starts with, or the one that `ops` leave empty there.
 */
export function valueOwnerAfterPrompt(
  session: Session,
  ops: readonly TreeDocOp[],
  from: SemanticPosition,
  to: SemanticPosition
): string | undefined {
  const starting = valueAfterPromptOwner({ anchor: from, head: to }, session);
  if (starting || ops.length === 0) return starting;
  const part = partOfNodeId(session, from.paragraphId);
  const prompts = part ? promptsIn(part, from.paragraphId) : [];
  if (!prompts.some(({ end, block }) => end === from.offset && !block)) return undefined;
  const left = valueLeftAfter(session, ops, from, to);
  const record = contentControlRecordsInPart(part!, new Set([from.paragraphId])).find(
    ({ id }) => id === left
  );
  return record && replacementOwnerOf(record, session);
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
  const start = tracked || text ? undefined : promptHeldAt(session, from);
  const held = start && !goesWith(plan.ops, start.control);
  const whole = tracked || text ? undefined : firstPromptLeftIn(session, from, to, plan.ops);
  if (whole && insertion.inline) return { ...cut, outsidePromptId: whole };
  // A paragraph break cannot divide a control, so it goes before each control that the range holds
  // whole, and after a control that the range leaves.
  const around = whole && controlsAroundIn(session, whole, from, to);
  if (around && !around.left) {
    const side = { nextControlId: around.outer, edgeBias: { before: around.outer } };
    return { ...cut, outsidePromptId: whole, ...(around.outer === whole ? {} : side) };
  }
  if (!tracked && !held && !deletesWholeRange(session, plan.ops, from, to))
    return withNextControl(session, cut, from, to, insertion);
  const outer = outermostBefore(session, from, to, tracked, id);
  if (outer === undefined || outer === id) return { ...cut, outsidePromptId: id };
  return { ...cut, outsidePromptId: id, nextControlId: outer, edgeBias: { before: outer } };
}

/**
 * The outermost control that holds the control `id` and that the range `[from, to)` holds whole.
 * `left`: the range starts in a control that holds `id`, and ends after that control.
 */
function controlsAroundIn(
  session: Session,
  id: string,
  { paragraphId, offset }: SemanticPosition,
  to: SemanticPosition
): { readonly outer: string; readonly left: boolean } {
  const part = partOfNodeId(session, paragraphId);
  const paragraph = part && findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return { outer: id, left: false };
  const offsets = paragraphOffsetIndex(paragraph);
  const end = paragraphId === to.paragraphId ? to.offset : Infinity;
  const control = contentControlsIn(paragraph).find(({ node }) => node.id === id);
  const passed = (control?.ancestors ?? []).filter((node) => offsets.spanOf(node)!.end <= end);
  const outer = passed.find((node) => offsets.spanOf(node)!.start >= offset);
  const left = passed.some((node) => offsets.spanOf(node)!.start < offset);
  return { outer: outer?.id ?? id, left };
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

/** Whether a temporary control that holds no other control holds `from` and ends by `to`. */
function unwrapsControlAt(session: Session, from: SemanticPosition, to: SemanticPosition): boolean {
  const part = partOfNodeId(session, from.paragraphId);
  const paragraph = part && findNode(part, from.paragraphId);
  if (paragraph?.kind !== 'paragraph') return false;
  const offsets = paragraphOffsetIndex(paragraph);
  const end = from.paragraphId === to.paragraphId ? to.offset : Infinity;
  const controls = contentControlsIn(paragraph);
  return controls.some(({ node }) => {
    const span = offsets.spanOf(node);
    if (!span || span.start > from.offset || span.end <= from.offset || span.end > end)
      return false;
    return isTemporaryControl(node) && !controls.some(({ ancestors }) => ancestors.includes(node));
  });
}

/** The prompt that holds the character after `position`. `atEnd`: also a block prompt that ends there. */
function promptHeldAt(session: Session, { paragraphId, offset }: SemanticPosition, atEnd = false) {
  const part = partOfNodeId(session, paragraphId) ?? session.part();
  return promptsIn(part, paragraphId).find(
    ({ start, end, block }) => start <= offset && (offset < end || (atEnd && block))
  );
}

/** The inline prompt that holds the character after `position`, also inside a block prompt. */
function inlinePromptHeldAt(session: Session, { paragraphId, offset }: SemanticPosition) {
  const part = partOfNodeId(session, paragraphId);
  const paragraph = part && findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return undefined;
  return inlinePromptsIn(part!, paragraph).find(
    ({ start, end }) => start <= offset && offset < end
  );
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
    holds: (start: number, end: number) => boolean,
    struck?: ReadonlySet<string>
  ) =>
    contentControlRecordsInPart(side, new Set([paragraphId])).some(
      (record) =>
        record.range?.paragraphId === paragraphId &&
        holds(record.range.start, record.range.end) &&
        !removesControl(ops, record.id) &&
        !struck?.has(record.id) &&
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
          (strikes(from.offset, to.offset) && !strikes(from.offset, start) && endsStrike(end))),
      // A control that the deletion strikes whole is deleted content, so the text goes beside it.
      controlsStruckWhole(last, paragraph, from.offset, to.offset)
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
