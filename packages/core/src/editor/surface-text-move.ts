// Move or copy the selected text to another point of the same story, as one undo step.
//
// A drag of selected text ends here. The move is the cut and paste lanes the clipboard already
// uses, in one history group, so it keeps what those lanes keep: run and paragraph properties
// through the embedded fragment, tables a selection covers whole, and the refusals of each
// lane. A protected range (`w:permStart`, CT_PermStart, ECMA-376 Part 1 §17.13.7.2), a locked
// content control (`w:lock`, CT_Lock, §17.5.2.23), document protection (`w:documentProtection`,
// CT_DocProtect, §17.15.1.29), or a generated table of contents refuses in the lane that meets
// it. In suggesting mode the lanes write a tracked deletion (`w:del`, CT_RunTrackChange,
// §17.13.5.14) at the source and a tracked insertion (`w:ins`, CT_RunTrackChange, §17.13.5.18)
// at the drop point. The engine does not write move revisions (`w:moveFrom`, §17.13.5.22, and
// `w:moveTo`, §17.13.5.25) for a drag.
//
// The move runs only in the main document text, where the paste lane lands the embedded
// fragment. Other stories paste plain text, which would drop run properties and fields, so a
// move there refuses. A copy that cannot carry its whole fragment, such as one over the size
// budget, refuses too: the source is never removed for a reduced copy.
//
// The removal is written first, from the selection the reader made, so undo puts that
// selection back. A drop point after the selection is then carried across the removal, and the
// carried point must still have the same text after it. Before any write, the drop point meets
// the checks that lock typing at a caret: protection, a table of contents, and locked or bound
// content controls. When the paste still refuses, the removal is undone. The undo leaves a
// redo step, because the history has no way to drop one; only a refusal that these checks do
// not foresee takes this path.
//
// A move in one container adds and removes no paragraph. A selection of whole paragraphs (`w:p`, CT_P,
// §17.3.1.22) moves them with their paragraph marks: the removal also takes the mark that
// separates them from their neighbor, and a drop at a paragraph end lands before the next
// paragraph. A selection across parts of paragraphs joins the paragraphs at its ends after the
// removal, and its last paragraph's content joins the paragraph at the drop point.

import {
  paragraphTextFromLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '../layout/semantic-interaction.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import type { PaginatedSurface, ScaleMutableSurface } from './paginated-surface-contract.ts';
import type { CopyFlavours } from './clipboard-copy-payload.ts';
import { runWithHistoryGroup } from './history-group-scope.ts';
import { fragmentFromHtml, withOpenFragmentEnd } from './clipboard-fragment-codec.ts';
import { partOfNodeId } from './surface-scope.ts';
import { createWriteLockRead } from './write-lock.ts';

/** A drop point in another story than the dragged text. */
export const TEXT_DRAG_OTHER_STORY_REASON =
  'dragged text can be dropped only in the part of the document it came from';
/** A drag in a header, footer, note, or text box, where a paste keeps only plain text. */
export const TEXT_DRAG_BODY_ONLY_REASON = 'dragged text can move only in the main document text';
/** A selection whose copy cannot carry all of its content. */
export const TEXT_DRAG_TOO_LARGE_REASON =
  'the selection is too large to move by dragging; cut and paste it instead';
/** A selection whose copy has no embedded fragment. */
export const TEXT_DRAG_UNSUPPORTED_REASON =
  'this selection cannot move by dragging; cut and paste it instead';
/** The selection or the drop point changed while the move ran. */
export const TEXT_DRAG_STALE_REASON = 'the dragged text changed before the drop; drag it again';

/** What a drop did. `inside` is a drop on the selection itself, which changes nothing. */
export type TextMoveResult =
  | { readonly ok: true; readonly outcome: 'moved' | 'copied' | 'inside' }
  | { readonly ok: false; readonly reason: string };

/** The surface reads a move needs. */
export interface TextMoveHost {
  readonly surface: PaginatedSurface;
  /** Paragraph ids of the active story, in document order. */
  paragraphOrder(): readonly string[];
  /** The selection's clipboard flavours, with the whole fragment or no HTML at all. */
  copy(): CopyFlavours;
}

/** A refusal code meant for diagnostics, which a reader cannot act on. */
const CODE = /^[a-z0-9:_-]+$/;

const MODES = { edit: 'editing', suggest: 'suggesting', view: 'viewing' } as const;

const at = (position: SemanticPosition): SemanticSelection => ({
  anchor: position,
  head: position,
});

/** A paragraph's text as the ops address it, or null when the story no longer holds it. */
function textOf(surface: PaginatedSurface, id: string): string | null {
  return paragraphTextOf(partOfNodeId(surface.session, id) ?? surface.session.part(), id);
}

/** The paragraph after (`1`) or before (`-1`) `id` in the same container, or null. */
function sibling(surface: PaginatedSurface, order: readonly string[], id: string, step: 1 | -1) {
  const next = order[order.indexOf(id) + step];
  if (next === undefined) return null;
  const part = partOfNodeId(surface.session, id) ?? surface.session.part();
  const parent = parentNodeOf(part, id);
  return parent && parentNodeOf(part, next) === parent ? next : null;
}

/**
 * Move the selection to `target`, or copy it there with `copy`. One history group holds the
 * writes, so one undo takes the move back. The moved text is selected after the move.
 */
export function moveSelectedText(
  host: TextMoveHost,
  target: SemanticPosition,
  copy: boolean
): TextMoveResult {
  const { surface } = host;
  surface.flushPendingInput();
  if (surface.state().cellSelection) return refuse(surface, TEXT_DRAG_STALE_REASON);
  if (surface.activeScope().kind !== 'body' || surface.storyScope().kind !== 'body') {
    return refuse(surface, TEXT_DRAG_BODY_ONLY_REASON);
  }
  const order = host.paragraphOrder();
  const rank = new Map<string, number>();
  order.forEach((id, index) => rank.set(id, index));
  const compare = (a: SemanticPosition, b: SemanticPosition) =>
    (rank.get(a.paragraphId) ?? -1) - (rank.get(b.paragraphId) ?? -1) || a.offset - b.offset;
  const ordered = (selection: SemanticSelection) =>
    compare(selection.anchor, selection.head) <= 0
      ? { from: selection.anchor, to: selection.head }
      : { from: selection.head, to: selection.anchor };
  const inside = (selection: SemanticSelection) => {
    const range = ordered(selection);
    return compare(range.from, target) <= 0 && compare(target, range.to) <= 0;
  };
  const known = (selection: SemanticSelection) =>
    rank.has(selection.anchor.paragraphId) && rank.has(selection.head.paragraphId);
  if (!known(surface.state().selection)) return refuse(surface, TEXT_DRAG_STALE_REASON);
  if (!rank.has(target.paragraphId)) return refuse(surface, TEXT_DRAG_OTHER_STORY_REASON);
  // A drop on the selection, its edges included, leaves the text where it is.
  if (inside(surface.state().selection)) return { ok: true, outcome: 'inside' };

  const before = surface.refusalCount();
  const flavours = host.copy();
  if (flavours.reason) {
    return { ok: false, reason: surface.refusalSince(before) ?? flavours.reason };
  }
  const fragment = flavours.html ? fragmentFromHtml(flavours.html) : null;
  if (!fragment) {
    return refuse(
      surface,
      flavours.oversized ? TEXT_DRAG_TOO_LARGE_REASON : TEXT_DRAG_UNSUPPORTED_REASON
    );
  }
  // The copy grows a selection over the whole prompt it holds part of; the move takes that.
  const selection = surface.state().selection;
  if (!known(selection)) return refuse(surface, TEXT_DRAG_STALE_REASON);
  if (inside(selection)) return { ok: true, outcome: 'inside' };
  const { from, to } = ordered(selection);
  if (compare(from, to) === 0) return refuse(surface, TEXT_DRAG_STALE_REASON);
  const plan = planMove(surface, order, from, to, target, copy, fragment.lastMarkCovered);
  if (plan === 'inside') return { ok: true, outcome: 'inside' };
  const { start, end, split } = plan;
  let drop = plan.drop;
  const html = plan.openEnd ? withOpenFragmentEnd(flavours.html!) : flavours.html!;

  const group = Symbol('textDrag');
  // Whether a write landed. The writes share one history group, so one undo takes them back.
  let wrote = false;
  const write = (run: () => unknown): boolean => {
    const revision = surface.session.packageRevision();
    runWithHistoryGroup(surface, group, run);
    const landed = surface.session.packageRevision() !== revision;
    wrote ||= landed;
    return landed;
  };
  const original: SemanticSelection = { anchor: from, head: to };
  const failed = (given?: string): TextMoveResult => {
    const published = surface.refusalSince(before);
    const reason =
      given ?? (published && !CODE.test(published) ? published : TEXT_DRAG_STALE_REASON);
    if (wrote) surface.undo();
    surface.setSelection(original, { preventScroll: true });
    return refuse(surface, reason);
  };

  // The locks that refuse typing at a caret refuse the drop before anything is written.
  const lock = lockAt(surface, drop);
  if (lock) return failed(lock);

  if (!copy) {
    const following = (textOf(surface, drop.paragraphId) ?? '').slice(drop.offset);
    const endText = textOf(surface, end.paragraphId);
    surface.setSelection({ anchor: start, head: end }, { preventScroll: true });
    if (!write(() => surface.deleteSelection({ cut: true }))) return failed();
    const mark = leftoverMark(surface, host.paragraphOrder(), plan);
    if (mark) {
      surface.setSelection(mark, { preventScroll: true });
      // A join the store refuses leaves one extra paragraph mark; the moved text is intact.
      write(() => surface.deleteSelection());
    }
    if (compare(drop, start) > 0) {
      const carried = carryDrop(plan, endText, textOf(surface, drop.paragraphId));
      if (textOf(surface, carried.paragraphId)?.slice(carried.offset) !== following) {
        return failed();
      }
      drop = carried;
    }
  }
  surface.setSelection(at(drop), { preventScroll: true });
  if (split) {
    if (!write(() => surface.splitParagraph())) return failed();
    drop = surface.state().selection.head;
  }
  if (!write(() => surface.pasteRich(flavours.text, html))) return failed();
  surface.setSelection(
    { anchor: drop, head: surface.state().selection.head },
    { preventScroll: true }
  );
  return { ok: true, outcome: copy ? 'copied' : 'moved' };
}

/** What a drop at a point would do, read while the drag is held. Writes nothing. */
export interface TextDropPreview {
  /** Why a drop here refuses, or null when it moves or copies the text, or changes nothing. */
  readonly reason: string | null;
  /** Where the text lands: whole paragraphs land before the paragraph after the point. */
  readonly drop: SemanticPosition;
}

/**
 * Read where a drop at `target` lands and whether it refuses, without a write and without the
 * copy that the drop itself makes. The checks are the ones the drop makes before it writes.
 */
export function previewTextDrop(
  host: Omit<TextMoveHost, 'copy'>,
  target: SemanticPosition,
  copy: boolean
): TextDropPreview {
  const { surface } = host;
  if (surface.activeScope().kind !== 'body' || surface.storyScope().kind !== 'body') {
    return { reason: TEXT_DRAG_BODY_ONLY_REASON, drop: target };
  }
  const order = host.paragraphOrder();
  if (!order.includes(target.paragraphId)) {
    return { reason: TEXT_DRAG_OTHER_STORY_REASON, drop: target };
  }
  const { anchor, head } = surface.state().selection;
  const forward = notAfter(order, anchor, head);
  const from = forward ? anchor : head;
  const to = forward ? head : anchor;
  if (within(order, from, target, to)) return { reason: null, drop: target };
  // The copy covers the last paragraph mark when the selection reaches its paragraph's end,
  // measured on the layout text as the copy measures it.
  const covered = to.offset >= paragraphTextFromLayout(surface.layout(), to.paragraphId).length;
  const plan = planMove(surface, order, from, to, target, copy, covered);
  if (plan === 'inside') return { reason: null, drop: target };
  return { reason: lockAt(surface, plan.drop), drop: plan.drop };
}

/**
 * Why typing at `position` refuses, or null: protection, a table of contents, and locked or
 * bound content controls. The read sees a caret at `position` and leaves the selection as it is.
 */
function lockAt(surface: PaginatedSurface, position: SemanticPosition): string | null {
  const probe: PaginatedSurface = Object.create(surface, {
    state: { value: () => ({ ...surface.state(), selection: at(position) }) },
  });
  const lock = createWriteLockRead()({
    container: null,
    surface: probe,
    hostMode: undefined,
    editingMode: MODES[surface.editingMode()],
  });
  return lock?.reason ?? null;
}

/** Where a move takes its text from and where it lands. */
export interface MovePlan {
  /** The first removed point: the selection start, or the end of `previous`. */
  readonly start: SemanticPosition;
  /** The last removed point: the selection end, or the start of the paragraph after it. */
  readonly end: SemanticPosition;
  /** The paragraph before whole paragraphs that end their container, whose mark joins them. */
  readonly previous: string | null;
  /** The paragraph after whole paragraphs, whose start ends the removal. */
  readonly next: string | null;
  /** The point the text lands at, before the removal is carried across it. */
  readonly drop: SemanticPosition;
  /** Whether the drop paragraph splits first, at the end of the last paragraph of a container. */
  readonly split: boolean;
  /** Whether the fragment's last paragraph mark opens, so its content joins the drop paragraph. */
  readonly openEnd: boolean;
}

/**
 * Plan a move of `from`..`to` to `target`. Whole paragraphs travel with their marks: the
 * removal takes the mark that separates them from a neighbor in the same container, and a drop
 * at a paragraph end lands before the next paragraph. Returns `inside` for a drop that leaves
 * the paragraphs where they are.
 */
export function planMove(
  surface: PaginatedSurface,
  order: readonly string[],
  from: SemanticPosition,
  to: SemanticPosition,
  target: SemanticPosition,
  copy: boolean,
  lastMarkCovered: boolean
): MovePlan | 'inside' {
  const whole = lastMarkCovered && from.offset === 0;
  const next = whole ? sibling(surface, order, to.paragraphId, 1) : null;
  const previous = whole && !next ? sibling(surface, order, from.paragraphId, -1) : null;
  const paragraphs = whole && (copy || next !== null || previous !== null);
  const start = previous ? { paragraphId: previous, offset: lengthOf(surface, previous) } : from;
  const end = next ? { paragraphId: next, offset: 0 } : to;
  let drop = target;
  let split = false;
  if (paragraphs && target.offset >= lengthOf(surface, target.paragraphId)) {
    const following = sibling(surface, order, target.paragraphId, 1);
    if (following) drop = { paragraphId: following, offset: 0 };
    else split = true;
  }
  if (paragraphs && !copy && within(order, start, drop, end)) return 'inside';
  return {
    start,
    end,
    previous,
    next,
    drop,
    split,
    openEnd: lastMarkCovered && (!paragraphs || split),
  };
}

/**
 * The paragraph mark a removal left that a move must not leave behind, as a selection over it,
 * or null. That is the empty paragraph after the last whole paragraphs of a container, or the
 * mark between the two partial paragraphs at the selection's ends. A delete of that mark alone
 * joins the two paragraphs and keeps the leftover paragraph's list and indent properties out of
 * the joined one, where Backspace at its start would first remove its numbering or indent.
 */
export function leftoverMark(
  surface: PaginatedSurface,
  order: readonly string[],
  plan: Pick<MovePlan, 'start' | 'end' | 'previous' | 'next'>
): SemanticSelection | null {
  const { start, end, previous, next } = plan;
  let leftover: string | null = null;
  if (previous) {
    const after = sibling(surface, order, previous, 1);
    leftover = after !== null && textOf(surface, after) === '' ? after : null;
  } else if (
    !next &&
    start.paragraphId !== end.paragraphId &&
    textOf(surface, end.paragraphId) !== null &&
    sibling(surface, order, start.paragraphId, 1) === end.paragraphId
  ) {
    leftover = end.paragraphId;
  }
  if (!leftover) return null;
  const joinFrom = previous ?? start.paragraphId;
  return {
    anchor: { paragraphId: joinFrom, offset: lengthOf(surface, joinFrom) },
    head: { paragraphId: leftover, offset: 0 },
  };
}

/**
 * Carry a drop point after the removed text across the removal. Text removed from the start of
 * the drop paragraph shifts the point left. A removal that took the drop paragraph's mark joined
 * it into the start paragraph. In suggesting mode the deleted text stays, and nothing moves.
 * `endText` and `dropText` are the end paragraph's text before and the drop paragraph's text
 * after the removal (null when the removal took the paragraph).
 */
export function carryDrop(
  plan: Pick<MovePlan, 'start' | 'end' | 'drop'>,
  endText: string | null,
  dropText: string | null
): SemanticPosition {
  const { start, end, drop } = plan;
  if (drop.paragraphId !== end.paragraphId || dropText === endText) return drop;
  if (dropText !== null && endText !== null) {
    return {
      paragraphId: drop.paragraphId,
      offset: drop.offset - endText.length + dropText.length,
    };
  }
  return { paragraphId: start.paragraphId, offset: start.offset + drop.offset - end.offset };
}

/** Whether `point` lies in `from`..`to`, both included, by story order. */
function within(
  order: readonly string[],
  from: SemanticPosition,
  point: SemanticPosition,
  to: SemanticPosition
): boolean {
  return notAfter(order, from, point) && notAfter(order, point, to);
}

/** Whether `a` comes before `b` or is `b`, by story order. */
function notAfter(order: readonly string[], a: SemanticPosition, b: SemanticPosition): boolean {
  const ai = order.indexOf(a.paragraphId);
  const bi = order.indexOf(b.paragraphId);
  return ai < bi || (ai === bi && a.offset <= b.offset);
}

function lengthOf(surface: PaginatedSurface, id: string): number {
  return textOf(surface, id)?.length ?? 0;
}

function refuse(surface: PaginatedSurface, reason: string): TextMoveResult {
  (surface as ScaleMutableSurface).publishRefusal(reason);
  return { ok: false, reason };
}
