// The prompt that the caret is directly before, and outside.
//
// Text typed at the start of a `w:showingPlcHdr` prompt (ECMA-376 Part 1, §17.5.2.39) replaces
// the prompt. Text that replaces a range ending at that prompt does not: the range holds nothing
// of the prompt's control (`w:sdt`, CT_SdtRun, §17.5.2.31). After the first letter the caret is at
// the prompt's start in both cases, so the surface keeps which side it is on until it moves.
// Text typed directly before a control that holds a value has the same two sides.

import { findNode, type OoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import { insertsBesideControl } from '../store/store/tree-op-prompt-bias.ts';
import { effectiveTextBias } from '../store/store/tree-op-trailing-edge-site.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import { replacementOwnerOf } from './content-control-prompt-landing.ts';
import { contentControlRecordsInPart } from '../layout/content-control-boundary-layout.ts';
import { forgetEmptiedPrompt, promptsIn } from './surface-prompt-deletion.ts';
import { contentControlsIn } from '../store/package/content-control-nodes.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import type { TypingContinuation } from './surface-typing-continuation.ts';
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
 * The inline prompt that starts where the range `[from, to)` ends, when text that replaces the
 * range goes before it. Undefined when another control takes that text: a prompt that the range
 * starts in, or a control that holds one end of the range and not the prompt.
 */
export function promptAfterRange(
  session: Session,
  from: SemanticPosition,
  to: SemanticPosition
): string | undefined {
  if (from.paragraphId === to.paragraphId && from.offset === to.offset) return undefined;
  const part = partOfNodeId(session, to.paragraphId) ?? session.part();
  const next = promptsIn(part, to.paragraphId).find(
    ({ start, block, struck }) => start === to.offset && !block && !struck
  );
  if (!next) return undefined;
  const first = partOfNodeId(session, from.paragraphId) ?? part;
  if (promptsIn(first, from.paragraphId).some((p) => p.start <= from.offset && from.offset < p.end))
    return undefined;
  const sameParagraph = from.paragraphId === to.paragraphId;
  const takesText = (
    side: OoxmlPart,
    paragraphId: string,
    holds: (start: number, end: number) => boolean
  ) =>
    contentControlRecordsInPart(side, new Set([paragraphId])).some(
      (record) =>
        record.range?.paragraphId === paragraphId &&
        holds(record.range.start, record.range.end) &&
        replacementOwnerOf(record, session) !== undefined
    );
  const owned =
    takesText(part, to.paragraphId, (start, end) => start < to.offset && end === to.offset) ||
    takesText(
      first,
      from.paragraphId,
      (start, end) =>
        start <= from.offset && from.offset < end && (!sameParagraph || end <= to.offset)
    );
  return owned ? undefined : next.control.id;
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
  plan: { readonly outsidePromptId?: string; readonly nextPromptId?: string },
  controlId: string | undefined,
  paragraphId: string,
  offset: number
): string | undefined {
  return (
    plan.outsidePromptId ??
    plan.nextPromptId ??
    promptAfterUnwrapped(session, controlId, paragraphId, offset) ??
    valueStartingAt(session, paragraphId, offset)
  );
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
 * keystroke's run (`bias: 'preceding'`) when a run can take them. A rich text control takes text
 * with `bias: 'left'`, so text before its value joins the run before the control. Text that
 * another control owns already has its place.
 */
export function besideControl(
  session: Session,
  op: TreeDocOp,
  promptId: string | undefined,
  controlId: string | undefined
): TreeDocOp {
  if (op.op !== 'insertText') return op;
  const beside = promptId ?? (op.inside === undefined ? controlId : undefined);
  if (beside === undefined) return op;
  const part = partOfNodeId(session, op.paragraphId);
  const paragraph = part && findNode(part, op.paragraphId);
  if (paragraph?.kind !== 'paragraph') return { ...op, bias: 'left' };
  const joined = (bias: typeof op.bias) => effectiveTextBias(paragraph, op.offset, bias);
  const control = promptId === undefined ? findNode(part!, beside) : null;
  const entered = control && !insertsBesideControl(paragraph, op.offset, control, 'left');
  return { ...op, bias: joined(op.bias) ?? (entered ? joined('preceding') : undefined) ?? 'left' };
}
