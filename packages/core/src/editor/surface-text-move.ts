// Move or copy the selected text to another point of the same story, as one undo step.
//
// A drag of selected text ends here. A drop is ONE write when it can be: the removal of the
// selection and the landing of its copy go to the store as one transaction
// (`surface-fragment-move.ts`), with the copy as a fragment package in memory. So the document
// lays out once, and one undo step holds the drop. The removal is the cut lane's plan,
// and the landing is the paste lane's fragment insert, so the drop keeps what those lanes keep:
// run and paragraph properties, and tables a selection covers whole.
//
// A drop that the single write does not take goes through the cut and paste lanes, in one history
// group: a move in a collaboration session, a cut that another lane owns (a locked or prompted
// control), a drop at the end of the last paragraph of a container, which splits it first, a
// landing inside field codes, and a write that the store refuses. Each lane then refuses in its own
// words. A protected range (`w:permStart`, CT_PermStart, ECMA-376 Part 1 §17.13.7.2), a locked
// content control (`w:lock`, CT_Lock, §17.5.2.23), document protection (`w:documentProtection`,
// CT_DocProtect, §17.15.1.29), or a generated table of contents refuses in the lane that meets it.
// In suggesting mode both paths write a tracked deletion (`w:del`, CT_RunTrackChange, §17.13.5.14)
// at the source and a tracked insertion (`w:ins`, CT_RunTrackChange, §17.13.5.18) at the drop
// point. The engine does not write move revisions (`w:moveFrom`, §17.13.5.22, and `w:moveTo`,
// §17.13.5.25) for a drag.
//
// The move runs only in the main document text, where the paste lane lands the embedded
// fragment. Other stories paste plain text, which would drop run properties and fields, so a
// move there refuses. A copy that cannot carry its whole fragment, such as one over the size
// budget, refuses too: the source is never removed for a reduced copy.
//
// The removal comes first, from the selection the reader made, so undo puts that selection
// back. A drop point after the selection is then carried across the removal, and the carried
// point must still have the same text after it. Before any write, the drop point meets the
// checks that lock typing at a caret: protection, a table of contents, and locked or bound
// content controls. When the paste of the lanes still refuses, the removal is undone. The undo
// leaves a redo step, because the history has no way to drop one; only a refusal that these
// checks do not foresee takes this path. The single write leaves nothing to undo.
//
// A move in one container adds and removes no paragraph. A selection of whole paragraphs (`w:p`, CT_P,
// §17.3.1.22) moves them with their paragraph marks: the removal also takes the mark that
// separates them from their neighbor, and a drop at a paragraph end lands before the next
// paragraph. A selection across parts of paragraphs joins the paragraphs at its ends after the
// removal, and its last paragraph's content joins the paragraph at the drop point.
//
// A selection of whole words in one paragraph keeps one space between words at both places
// (`surface-move-spacing.ts`): the removal takes one space beside the words, and the landing
// adds a space where a word meets them. The landed words stay selected without those spaces.

import {
  paragraphTextFromLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '../layout/semantic-interaction.ts';
import type { OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import { allParagraphs } from '../binding/story-paragraphs.ts';
import { paragraphIndexIn } from '../layout/document-order.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import type { PaginatedSurface, ScaleMutableSurface } from './paginated-surface-contract.ts';
import type { CopyFlavours } from './clipboard-copy-payload.ts';
import { runWithHistoryGroup } from './history-group-scope.ts';
import { linkDrag } from './clipboard-cut-link.ts';
import { fragmentFromHtml, withOpenFragmentEnd } from './clipboard-fragment-codec.ts';
import { partOfNodeId } from './surface-scope.ts';
import { createWriteLockRead } from './write-lock.ts';
import {
  holdsWholeWords,
  landingSpaces,
  spacedLanding,
  spacedRemoval,
} from './surface-move-spacing.ts';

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

/** The part that holds a paragraph, by its id. */
type PartOf = (id: string) => OoxmlPart;

/** The parts that the surface's stories hold now. */
const partsOf =
  (surface: PaginatedSurface): PartOf =>
  (id) =>
    partOfNodeId(surface.session, id) ?? surface.session.part();

/** A paragraph's text as the ops address it, or null when the story no longer holds it. */
function textOf(surface: PaginatedSurface | PartOf, id: string): string | null {
  const partOf = typeof surface === 'function' ? surface : partsOf(surface);
  return paragraphTextOf(partOf(id), id);
}

/** Where `id` is in `order`, or -1: the first match, as `indexOf` finds it. */
type OrderPosition = (order: readonly string[], id: string) => number;

/** A scan, for an order built for one lookup, where an index would cost more than it saves. */
const scanPosition: OrderPosition = (order, id) => order.indexOf(id);

/** The paragraph after (`1`) or before (`-1`) `id` in the same container, or null. */
function sibling(
  surface: PaginatedSurface | PartOf,
  order: readonly string[],
  id: string,
  step: 1 | -1,
  position: OrderPosition = paragraphIndexIn
) {
  const next = order[position(order, id) + step];
  if (next === undefined) return null;
  const part = (typeof surface === 'function' ? surface : partsOf(surface))(id);
  const parent = parentNodeOf(part, id);
  return parent && parentNodeOf(part, next) === parent ? next : null;
}

/** The checks a move makes before it writes, and what they found. */
interface MoveStart {
  readonly order: readonly string[];
  /** Story order of two points: negative when `a` comes first. */
  compare(a: SemanticPosition, b: SemanticPosition): number;
  /** Whether a selection holds the drop point, its edges included. */
  inside(selection: SemanticSelection): boolean;
  /** Whether both ends of a selection are in the story. */
  known(selection: SemanticSelection): boolean;
}

/** The selection in document order. */
function orderedIn(start: MoveStart, selection: SemanticSelection) {
  return start.compare(selection.anchor, selection.head) <= 0
    ? { from: selection.anchor, to: selection.head }
    : { from: selection.head, to: selection.anchor };
}

/**
 * Move the selection to `target`, or copy it there with `copy`. One write lands the move when
 * it can, and one history group holds the writes of the cut and paste lanes otherwise, so one
 * undo takes the move back. The moved text is selected after the move.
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
  // The story order is the layout's body order, which carries its index. Rank points through
  // it instead of a second map over every paragraph for each drop.
  const order = host.paragraphOrder();
  const rank = (id: string) => paragraphIndexIn(order, id);
  const compare = (a: SemanticPosition, b: SemanticPosition) =>
    rank(a.paragraphId) - rank(b.paragraphId) || a.offset - b.offset;
  const start: MoveStart = {
    order,
    compare,
    inside: (selection) => {
      const range = orderedIn(start, selection);
      return compare(range.from, target) <= 0 && compare(target, range.to) <= 0;
    },
    known: (selection) =>
      rank(selection.anchor.paragraphId) >= 0 && rank(selection.head.paragraphId) >= 0,
  };
  if (!start.known(surface.state().selection)) return refuse(surface, TEXT_DRAG_STALE_REASON);
  if (rank(target.paragraphId) < 0) return refuse(surface, TEXT_DRAG_OTHER_STORY_REASON);
  // A drop on the selection, its edges included, leaves the text where it is.
  if (start.inside(surface.state().selection)) return { ok: true, outcome: 'inside' };
  return moveInOneWrite(host, start, target, copy) ?? moveThroughLanes(host, start, target, copy);
}

/**
 * The drop as one write (`surface-fragment-move.ts`), or null when the cut and paste lanes
 * must make it. Null writes nothing and leaves the selection as the drag found it.
 */
function moveInOneWrite(
  host: TextMoveHost,
  start: MoveStart,
  target: SemanticPosition,
  copy: boolean
): TextMoveResult | null {
  const surface = host.surface as Partial<ScaleMutableSurface> & PaginatedSurface;
  if (!surface.copyFragment || !surface.moveFragment || !surface.takesDrop?.(!copy)) return null;
  const dragged = surface.state().selection;
  const before = surface.refusalCount();
  const flavours = surface.copyFragment();
  if (flavours.reason) {
    return { ok: false, reason: surface.refusalSince(before) ?? flavours.reason };
  }
  if (flavours.oversized) return refuse(surface, TEXT_DRAG_TOO_LARGE_REASON);
  // The copy grows a selection over the whole prompt it holds part of; the move takes that.
  const selection = surface.state().selection;
  const restore = (): null => {
    surface.setSelection(dragged, { preventScroll: true });
    return null;
  };
  const fragment = flavours.fragment;
  if (!fragment || !start.known(selection)) return restore();
  if (start.inside(selection)) return { ok: true, outcome: 'inside' };
  const { from, to } = orderedIn(start, selection);
  if (start.compare(from, to) === 0) return restore();
  const plan = planMove(surface, start.order, from, to, target, copy, fragment.lastMarkCovered);
  if (plan === 'inside') return { ok: true, outcome: 'inside' };
  // A split adds a paragraph that the landing would have to name before it exists.
  if (plan.split) return restore();
  const lock = lockAt(surface, plan.drop);
  if (lock) {
    surface.setSelection({ anchor: from, head: to }, { preventScroll: true });
    return refuse(surface, lock);
  }
  const after = start.compare(plan.drop, plan.start) > 0 && !copy;
  const following = (textOf(surface, plan.drop.paragraphId) ?? '').slice(plan.drop.offset);
  const endText = textOf(surface, plan.end.paragraphId);
  const joins = surface.editingMode() !== 'suggest';
  let landed = plan.drop;
  if (!copy) surface.setSelection({ anchor: plan.start, head: plan.end }, { preventScroll: true });
  const result = surface.moveFragment({
    fragment: { bytes: fragment.bytes, lastMarkCovered: fragment.lastMarkCovered && !plan.openEnd },
    remove: !copy,
    landing: (story) => {
      const partOf: PartOf = () => story;
      if (copy) {
        const spaced = spacedLanding(plan.spaced, plan.drop, textOf(partOf, plan.drop.paragraphId));
        landed = spaced.at;
        return { ops: spaced.ops, ...landed };
      }
      // This order exists for this landing only, so a scan finds its few points.
      const order = allParagraphs(story).map((paragraph) => paragraph.id);
      const mark = leftoverMarkIn(partOf, order, plan, scanPosition);
      const ops: TreeDocOp[] = mark
        ? [
            {
              op: 'joinParagraphs',
              firstId: mark.anchor.paragraphId,
              secondId: mark.head.paragraphId,
            },
          ]
        : [];
      // The text of a paragraph once the join applies: in editing mode the second paragraph
      // joins the first, and in suggesting mode the join is only proposed.
      const joined = (id: string): string | null => {
        const text = textOf(partOf, id);
        if (!mark || !joins) return text;
        if (id === mark.head.paragraphId) return null;
        if (id !== mark.anchor.paragraphId) return text;
        return (text ?? '') + (textOf(partOf, mark.head.paragraphId) ?? '');
      };
      if (after) {
        const carried = carryDrop(plan, endText, joined(plan.drop.paragraphId));
        if (joined(carried.paragraphId)?.slice(carried.offset) !== following) return null;
        landed = carried;
      }
      const spaced = spacedLanding(plan.spaced, landed, joined(landed.paragraphId));
      landed = spaced.at;
      return { ops: [...ops, ...spaced.ops], ...landed };
    },
    // The space after the words is written before the fragment lands, so the end is the words'.
    selectionAfter: (end) => ({ anchor: landed, head: end }),
  });
  if (result === 'fallback') return restore();
  return { ok: true, outcome: copy ? 'copied' : 'moved' };
}

/** The drop through the cut and paste lanes, in one history group. */
function moveThroughLanes(
  host: TextMoveHost,
  move: MoveStart,
  target: SemanticPosition,
  copy: boolean
): TextMoveResult {
  const { surface } = host;
  const { compare, inside, known } = move;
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
  const { from, to } = orderedIn(move, selection);
  if (compare(from, to) === 0) return refuse(surface, TEXT_DRAG_STALE_REASON);
  const plan = planMove(surface, move.order, from, to, target, copy, fragment.lastMarkCovered);
  if (plan === 'inside') return { ok: true, outcome: 'inside' };
  const { start, end, split } = plan;
  let drop = plan.drop;
  const open = plan.openEnd ? withOpenFragmentEnd(flavours.html!) : flavours.html!;
  // A move of whole paragraphs (`w:p`, CT_P, §17.3.1.22) links its removal and its landing as
  // a cut and the paste of it. In a collaboration session the landed characters are then moved
  // copies of the removed ones, and text a peer types into the removed paragraphs follows them.
  // A move of part of a paragraph stays unlinked: there, text beside the moved characters
  // stays where it is, and a linked copy would take it along.
  const wholeParagraphs = plan.previous !== null || plan.next !== null;
  const link = copy || !wholeParagraphs ? null : linkDrag(surface.session, open);
  const html = link?.html ?? open;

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
    const removal = () => surface.deleteSelection({ cut: true });
    if (!write(() => (link ? link.remove(removal) : removal()))) return failed();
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
  const spaces = plan.spaced
    ? landingSpaces(textOf(surface, drop.paragraphId) ?? '', drop.offset)
    : { before: false, after: false };
  surface.setSelection(at(drop), { preventScroll: true });
  if (split) {
    if (!write(() => surface.splitParagraph())) return failed();
    drop = surface.state().selection.head;
  }
  // The spaces go in before the paste, as the single write puts them: the space after the
  // words first, then the space before them, with the drop point between the two.
  for (const side of [spaces.after, spaces.before]) {
    if (!side) continue;
    surface.setSelection(at(drop), { preventScroll: true });
    if (!write(() => surface.insertPlainText(' '))) return failed();
  }
  if (spaces.before) drop = { ...drop, offset: drop.offset + 1 };
  surface.setSelection(at(drop), { preventScroll: true });
  const paste = () => surface.pasteRich(flavours.text, html);
  if (!write(() => (link ? link.land(paste) : paste()))) return failed();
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
  // Each pointer move previews a drop. The body order carries its index, so a preview on a
  // late page compares points without a scan.
  const order = host.paragraphOrder();
  if (paragraphIndexIn(order, target.paragraphId) < 0) {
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
  /** Whether the selection is whole words of one paragraph, which keep one space at each place. */
  readonly spaced: boolean;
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
  let start = previous ? { paragraphId: previous, offset: lengthOf(surface, previous) } : from;
  let end = next ? { paragraphId: next, offset: 0 } : to;
  const text = from.paragraphId === to.paragraphId ? textOf(surface, from.paragraphId) : null;
  const spaced = !whole && text !== null && holdsWholeWords(text, from.offset, to.offset);
  if (spaced && !copy) {
    const range = spacedRemoval(text, from.offset, to.offset);
    start = { paragraphId: from.paragraphId, offset: range.from };
    end = { paragraphId: from.paragraphId, offset: range.to };
  }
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
    spaced,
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
  return leftoverMarkIn(partsOf(surface), order, plan);
}

/** {@link leftoverMark}, read from the parts that `partOf` names. */
function leftoverMarkIn(
  surface: PartOf,
  order: readonly string[],
  plan: Pick<MovePlan, 'start' | 'end' | 'previous' | 'next'>,
  position: OrderPosition = paragraphIndexIn
): SemanticSelection | null {
  const { start, end, previous, next } = plan;
  let leftover: string | null = null;
  if (previous) {
    const after = sibling(surface, order, previous, 1, position);
    leftover = after !== null && textOf(surface, after) === '' ? after : null;
  } else if (
    !next &&
    start.paragraphId !== end.paragraphId &&
    textOf(surface, end.paragraphId) !== null &&
    sibling(surface, order, start.paragraphId, 1, position) === end.paragraphId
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
  const ai = paragraphIndexIn(order, a.paragraphId);
  const bi = paragraphIndexIn(order, b.paragraphId);
  return ai < bi || (ai === bi && a.offset <= b.offset);
}

function lengthOf(surface: PaginatedSurface | PartOf, id: string): number {
  return textOf(surface, id)?.length ?? 0;
}

function refuse(surface: PaginatedSurface, reason: string): TextMoveResult {
  (surface as ScaleMutableSurface).publishRefusal(reason);
  return { ok: false, reason };
}
