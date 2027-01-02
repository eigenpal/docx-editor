// Delete and Backspace treat a `w:showingPlcHdr` prompt as one unit.
//
// A prompt is what an empty control shows, not text to edit one character at a time: the first
// typed character replaces it whole, and the control shows it again whenever it is empty. So a
// press never takes some prompt characters and leaves the rest. Deleting them one at a time left
// "ck here to enter text." on the page, still flagged as the prompt.
//
// - When a press empties a typed value and its prompt comes back, the next Backspace or Delete
//   removes the control, data-bound or not. A caret put at the prompt's start from before the
//   control is outside it, so there Backspace takes the text before and Delete selects.
// - A press from a caret that reaches only prompt characters from elsewhere selects the whole
//   prompt. The next press, with the prompt selected, removes the control: an inline control
//   goes with its prompt, and a block control leaves its paragraph behind, empty.
// - In suggesting mode the first press proposes the inline control's deletion, as one revision.
//   A block control has no such revision, so there the press only selects its prompt.
// - A range that takes part of a prompt takes only the text around it, and the prompt stays.
// - A range that covers a whole inline control and more removes the control with the rest, as
//   far as its lock allows: the store refuses to remove an `sdtLocked` one.
// - A press never removes a locked control (any `w:lock`) from its prompt, and a range that
//   takes part of a locked prompt does nothing.
// - Copy and cut take the whole prompt when the selection holds part of it, so the clipboard
//   holds what a cut removes.

import {
  findNode,
  parentNodeOf,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import type {
  SemanticLayout,
  SemanticPosition,
  SemanticSelection,
} from '@docx-editor.dev/core/layout';
import {
  contentControlPropertiesOf,
  contentControlsIn,
  lockForbidsEdit,
} from '../store/package/content-control-nodes.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../store/package/ooxml-tree.ts';
import { enclosingContentControls } from '../store/store/tree-op-content-controls.ts';
import { hasPlaceholderFlag, showsPlaceholderIn } from '../store/store/tree-op-nodes.ts';
import { paragraphLength, paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';

/** A deletion a press plans: its ops, and where the caret goes after them. */
export interface PlannedDeletion {
  readonly ops: readonly TreeDocOp[];
  readonly collapseTo: SemanticPosition;
}

/** A prompt a paragraph shows: `[start, end)` of its text, and its control. */
export interface Prompt {
  readonly control: OoxmlNode;
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
  /** A block control: the prompt is the whole paragraph. */
  readonly block: boolean;
  /** Any `w:lock`. A press never removes or splits a locked control's prompt. */
  readonly locked: boolean;
  /** A `w:lock` that guards the content (`ST_Lock`, §17.18.49). `sdtLocked` guards the control only. */
  readonly contentLocked: boolean;
  /** Already inside a proposed deletion. */
  readonly struck: boolean;
}

/** What a press does with the prompts it reaches. */
export type PromptPress =
  | { readonly kind: 'plan'; readonly plan: PlannedDeletion }
  /** The press reached only prompt characters; `prompt` is the one it reached. */
  | {
      readonly kind: 'reached';
      readonly prompt: Prompt;
      /** The caret sat at the prompt's start: the press removes the control. */
      readonly fromStart?: boolean;
    }
  /** The press would take part of a locked prompt, so it does nothing. */
  | { readonly kind: 'refused' };

function struckAt(part: OoxmlPart, nodeId: string): boolean {
  for (let node = parentNodeOf(part, nodeId); node; node = parentNodeOf(part, node.id)) {
    if (node.kind === 'revisionDelete') return true;
    if (node.kind === 'paragraph') return false;
  }
  return false;
}

/**
 * Whether the ordered range `[from, to)` reaches an editable prompt (`w:showingPlcHdr`, ECMA-376
 * Part 1, 17.5.2.39) in its first or last paragraph. `except` names the prompt the range ends in
 * from outside, which is exempt only in the last paragraph. A struck prompt is already proposed
 * for deletion, and a prompt with locked content (`w:lock`, 17.5.2.23) keeps the lock's refusal.
 */
export function rangeReachesPrompt(
  partOf: (paragraphId: string) => OoxmlPart | null,
  from: { readonly paragraphId: string; readonly offset: number },
  to: { readonly paragraphId: string; readonly offset: number },
  except?: string
): boolean {
  const reaches = (paragraphId: string, low: number, high: number, exempt?: string) => {
    const part = partOf(paragraphId);
    return (
      part !== null &&
      promptsIn(part, paragraphId).some((prompt) => {
        const lock = contentControlPropertiesOf(prompt.control).lock;
        return (
          !prompt.struck &&
          lock !== 'contentLocked' &&
          lock !== 'sdtContentLocked' &&
          prompt.control.id !== exempt &&
          prompt.end > low &&
          prompt.start < high
        );
      })
    );
  };
  if (from.paragraphId === to.paragraphId)
    return reaches(from.paragraphId, from.offset, to.offset, except);
  return (
    reaches(from.paragraphId, from.offset, Number.POSITIVE_INFINITY) ||
    reaches(to.paragraphId, Number.NEGATIVE_INFINITY, to.offset, except)
  );
}

/** Whether an editable prompt starts at `position`, so content placed there goes before it. */
export function promptStartsAt(
  part: OoxmlPart | null,
  position: { readonly paragraphId: string; readonly offset: number }
): boolean {
  return (
    part !== null &&
    promptsIn(part, position.paragraphId).some(
      (prompt) => !prompt.struck && !prompt.block && prompt.start === position.offset
    )
  );
}

/** Whether a caret at `position` is in a prompt that takes content: a block one, or between an inline one's ends. */
export function caretInPrompt(
  part: OoxmlPart | null,
  { paragraphId, offset }: { readonly paragraphId: string; readonly offset: number }
): boolean {
  return (
    part !== null &&
    promptsIn(part, paragraphId).some(
      ({ start, end, block, contentLocked, struck }) =>
        !contentLocked && !struck && (block || (start < offset && offset < end))
    )
  );
}

/**
 * Whether a control on the layout shows a prompt. A control around paragraphs can show one in only
 * some of them, which the layout record does not say, so its flag is read from `part`.
 */
export function showsPrompts(layout: SemanticLayout, part: OoxmlPart): boolean {
  return !!layout.contentControls?.some(({ id, level, placeholder }) => {
    if (placeholder || level === 'inline') return placeholder;
    const control = findNode(part, id);
    return control !== null && hasPlaceholderFlag(control);
  });
}

/** Every prompt a paragraph shows, in document order. A block prompt holds the whole paragraph. */
export function promptsIn(
  part: OoxmlPart,
  paragraphId: string,
  removed: ReadonlySet<string> = new Set()
): Prompt[] {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return [];
  const enclosing = [...enclosingContentControls(part, paragraphId)]
    .reverse()
    .find((control) => !removed.has(control.id) && showsPlaceholderIn(control, paragraphId, part));
  if (!enclosing) return inlinePromptsIn(part, paragraph, removed);
  return [promptOf(part, enclosing, paragraphId, { start: 0, end: paragraphLength(paragraph) })];
}

/** The prompts of the inline controls in `paragraph`, also those that a block prompt holds. */
export function inlinePromptsIn(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  removed: ReadonlySet<string> = new Set()
): Prompt[] {
  const offsets = paragraphOffsetIndex(paragraph);
  return contentControlsIn(paragraph).flatMap(({ node }) => {
    const shown = !removed.has(node.id) && showsPlaceholderIn(node, paragraph.id, part);
    const span = shown ? offsets.spanOf(node) : null;
    return span && span.start < span.end ? [promptOf(part, node, paragraph.id, span, true)] : [];
  });
}

function promptOf(
  part: OoxmlPart,
  control: OoxmlNode,
  paragraphId: string,
  { start, end }: { readonly start: number; readonly end: number },
  inline = false
): Prompt {
  const { lock } = contentControlPropertiesOf(control);
  return {
    control,
    paragraphId,
    start,
    end,
    block: !inline,
    locked: lock !== 'unlocked',
    contentLocked: lockForbidsEdit(lock),
    struck: struckAt(part, inline ? control.id : paragraphId),
  };
}

/** The prompt a selection holds exactly, whichever way it points, or null. */
export function promptSelected(part: OoxmlPart, selection: SemanticSelection): Prompt | null {
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId) return null;
  const start = Math.min(anchor.offset, head.offset);
  const end = Math.max(anchor.offset, head.offset);
  if (start === end) return null;
  return (
    promptsIn(part, head.paragraphId).find(
      (prompt) => prompt.start === start && prompt.end === end
    ) ?? null
  );
}

/** Whether a block control holds more than one paragraph; bounded, like every tree walk. */
function holdsSeveralParagraphs(control: OoxmlNode): boolean {
  const stack: OoxmlNode[] = [control];
  let paragraphs = 0;
  for (let visited = 0; stack.length > 0 && visited < 10_000; visited++) {
    const node = stack.pop()!;
    if (node.kind === 'paragraph' && ++paragraphs > 1) return true;
    if ('children' in node && node.kind !== 'paragraph') stack.push(...node.children);
  }
  return false;
}

/**
 * The ops that remove a prompt's control, or null when a press must leave it: it is locked,
 * already proposed for deletion, or a block control of several paragraphs. A tracked removal is
 * a deletion of the control's text, which the store proposes as one revision holding the
 * control. A block control has no such revision, so suggesting mode only selects its prompt.
 */
export function promptRemoval(
  prompt: Prompt,
  tracked: boolean,
  direction: 'backward' | 'forward'
): PlannedDeletion | null {
  if (prompt.locked || prompt.struck) return null;
  if (prompt.block && (tracked || holdsSeveralParagraphs(prompt.control))) return null;
  const { paragraphId, start, end } = prompt;
  const text: TreeDocOp = { op: 'deleteText', paragraphId, start, end };
  if (tracked) {
    const offset = direction === 'backward' ? start : end;
    return { ops: [text], collapseTo: { paragraphId, offset } };
  }
  const collapseTo = { paragraphId, offset: start };
  return prompt.block
    ? { ops: [{ op: 'removeContentControl', controlId: prompt.control.id }, text], collapseTo }
    : {
        ops: [{ op: 'removeContentControl', controlId: prompt.control.id, keepContent: false }],
        collapseTo,
      };
}

interface Piece {
  readonly start: number;
  readonly end: number;
}

/** The parts of `[start, end)` outside every span, in document order. */
function outside(start: number, end: number, spans: readonly Piece[]): Piece[] {
  const pieces: Piece[] = [];
  let at = start;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.end <= at || span.start >= end) continue;
    if (span.start > at) pieces.push({ start: at, end: span.start });
    at = Math.max(at, span.end);
  }
  if (at < end) pieces.push({ start: at, end });
  return pieces;
}

/** A `[start, end)` deletion covers the whole inline prompt, and more on at least one side. */
function covers(op: Piece, prompt: Prompt): boolean {
  return (
    !prompt.block &&
    op.start <= prompt.start &&
    op.end >= prompt.end &&
    (op.start < prompt.start || op.end > prompt.end)
  );
}

/**
 * Where the last press emptied a typed value. The immutable part it left behind scopes the note:
 * any later edit makes a new part, and a caret move forgets the note (`forgetEmptiedPrompt`).
 */
let emptiedPrompt: {
  readonly part: OoxmlPart;
  readonly controlId: string;
  readonly offset: number;
} | null = null;

/** Notes that the press which produced `part` emptied `controlId`, and its prompt came back. */
export function noteEmptiedPrompt(part: OoxmlPart, controlId: string, offset: number): void {
  emptiedPrompt = { part, controlId, offset };
}

/** Forgets the emptied control: the caret moved, so it may now sit before the control. */
export function forgetEmptiedPrompt(): void {
  emptiedPrompt = null;
}

/**
 * The inline prompt a one-character press leaves from its start, when the press before it
 * emptied that control. A caret put at the same offset from before the control is not in it.
 */
function promptPressedFromStart(
  part: OoxmlPart,
  plan: PlannedDeletion,
  key: 'backward' | 'forward'
): Prompt | undefined {
  const emptied = emptiedPrompt?.part === part ? emptiedPrompt : null;
  const [op] = plan.ops;
  if (!emptied || plan.ops.length !== 1 || op?.op !== 'deleteText') return undefined;
  const offset = key === 'backward' ? op.end : op.start;
  if (offset !== emptied.offset) return undefined;
  return promptsIn(part, op.paragraphId).find(
    (prompt) => !prompt.block && prompt.start === offset && prompt.control.id === emptied.controlId
  );
}

/**
 * What a press from a caret that reached only `prompt` does: from its start it removes the
 * control (`removal`), and otherwise it selects the prompt. In suggesting mode it proposes the
 * control's deletion, and steps over a prompt that is already proposed.
 */
export function reachedPromptPress(
  prompt: Prompt,
  direction: 'backward' | 'forward',
  tracked: boolean,
  fromStart: boolean,
  removal: (
    prompt: Prompt,
    tracked: boolean,
    direction: 'backward' | 'forward'
  ) => PlannedDeletion | null
):
  | { readonly kind: 'select'; readonly selection: SemanticSelection }
  | ({ readonly kind: 'remove' } & PlannedDeletion) {
  const start = { paragraphId: prompt.paragraphId, offset: prompt.start };
  const end = { paragraphId: prompt.paragraphId, offset: prompt.end };
  const backward = direction === 'backward';
  if (tracked && prompt.struck) {
    const past = backward ? start : end;
    return { kind: 'select', selection: { anchor: past, head: past } };
  }
  const removed = tracked || fromStart ? removal(prompt, tracked, direction) : null;
  if (removed) return { kind: 'remove', ...removed };
  return {
    kind: 'select',
    selection: backward ? { anchor: end, head: start } : { anchor: start, head: end },
  };
}

/**
 * The deletion with the prompt rule applied (see the header), or null when no prompt is
 * involved and the plan stands as it is.
 */
export function keepPromptsWhole(
  part: OoxmlPart,
  plan: PlannedDeletion,
  tracked: boolean,
  /** The key of a one-character press from a caret, to apply the prompt-start rule. */
  key?: 'backward' | 'forward'
): PromptPress | null {
  const edge = key ? promptPressedFromStart(part, plan, key) : undefined;
  if (edge) return { kind: 'reached', prompt: edge, fromStart: true };
  const removed = new Set(
    plan.ops.flatMap((op) => (op.op === 'removeContentControl' ? [op.controlId] : []))
  );
  const taken = new Set<string>();
  let changed = false;
  let refused = false;
  let reached: Prompt | null = null;
  const ops = plan.ops.flatMap((op): TreeDocOp[] => {
    if (op.op !== 'deleteText') return [op];
    const prompts = promptsIn(part, op.paragraphId, removed).filter(
      (prompt) => prompt.start < op.end && prompt.end > op.start
    );
    if (prompts.length === 0) return [op];
    changed = true;
    const partial = prompts.filter((prompt) => !covers(op, prompt));
    for (const prompt of prompts) if (covers(op, prompt)) taken.add(prompt.control.id);
    if (partial.some((prompt) => prompt.locked)) refused = true;
    reached ??= partial[0] ?? null;
    // A tracked deletion over a whole control proposes the control with the text around it, so
    // only the prompts it takes part of are cut out. An untracked one removes the control as a
    // node, because deleting its text left an empty control behind.
    const items = outside(op.start, op.end, tracked ? partial : prompts).map((piece) => ({
      start: piece.start,
      op: { ...op, ...piece } as TreeDocOp,
    }));
    if (!tracked) {
      for (const prompt of prompts) {
        if (!covers(op, prompt)) continue;
        const controlId = prompt.control.id;
        items.push({
          start: prompt.start,
          op: { op: 'removeContentControl', controlId, keepContent: false },
        });
      }
    }
    // From the end back, so no op moves the offsets of the ops after it.
    return items.sort((a, b) => b.start - a.start).map((item) => item.op);
  });
  if (!changed) return null;
  if (ops.length === 0 && reached) return { kind: 'reached', prompt: reached };
  if (refused) return { kind: 'refused' };
  // A caret that would land inside a kept prompt goes to its end, where the deleted text began.
  const { paragraphId, offset } = plan.collapseTo;
  const around = promptsIn(part, paragraphId, removed).find(
    (prompt) => !taken.has(prompt.control.id) && offset >= prompt.start && offset < prompt.end
  );
  return {
    kind: 'plan',
    plan: { ops, collapseTo: around ? { paragraphId, offset: around.end } : plan.collapseTo },
  };
}

/**
 * The selection grown to hold every prompt it holds part of, or null when it needs no change.
 * Copy and cut read it, so the clipboard and the deletion agree on what the range takes.
 */
export function selectionOverPrompts(
  part: OoxmlPart,
  selection: SemanticSelection,
  ordered: { readonly from: SemanticPosition; readonly to: SemanticPosition }
): SemanticSelection | null {
  const grow = (position: SemanticPosition, side: 'start' | 'end'): SemanticPosition => {
    const inside = promptsIn(part, position.paragraphId).find(
      (prompt) => position.offset > prompt.start && position.offset < prompt.end
    );
    return inside ? { paragraphId: position.paragraphId, offset: inside[side] } : position;
  };
  const from = grow(ordered.from, 'start');
  const to = grow(ordered.to, 'end');
  if (from === ordered.from && to === ordered.to) return null;
  const forward =
    selection.anchor.paragraphId === ordered.from.paragraphId &&
    selection.anchor.offset === ordered.from.offset;
  return forward ? { anchor: from, head: to } : { anchor: to, head: from };
}
