// Selection geometry and edit-op planning (paginated-surface seam).
//
// This module owns the pure reading of a semantic selection against the published layout —
// document order, clamping, the covered text — and the tree ops a destructive gesture
// produces. No DOM and no session here: the surface closure passes in its current layout,
// selection and part, so every function is a plain input-to-output computation.

import { selectionMarkRects } from '../layout/selection-rects.ts';
import type { TextMeasurer } from '../layout/semantic-records.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { hiddenMarkRemovedIds, type RevisionView } from './hidden-mark-joins.ts';
import { coveredControlDeleteOps } from '../store/store/covered-control-delete.ts';
import { leadingControlRefusesWholeStrike } from './tracked-leading-control.ts';
import { coveredTocRemoval, type CoveredTocRemoval } from './range-toc-removal.ts';
import { indexPositions, paragraphIndexIn } from '../layout/document-order.ts';
import {
  lockedBlockControlsHeldWhole,
  lockedBlocksUnwrappedFirst,
} from './locked-block-control-removal.ts';
import {
  edgeParagraphRule,
  paragraphsRemovableWhole,
  type EdgeParagraphRule,
} from '../store/store/range-paragraph-removal.ts';
import {
  lockedControlsReplacedWhole,
  partWithControlsUnwrapped,
} from './locked-control-replacement.ts';
import { mergedPredecessorsOf } from '../layout/line-segments.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import { bodyCopyText, fieldResultSpeller } from '../layout/field-copy-text.ts';
import {
  cellSelectionForRange,
  cellSelectionText,
  type CellSelection,
} from '../layout/semantic-cell-selection.ts';
import {
  controlsHoldingRange,
  coveredBlockPaths,
  coveredParagraphIdsIn,
  fullyCoveredBlocksIn,
  isContentControlContent,
  paragraphIdsUnder,
  removableContentControlsIn,
  removableTablesIn,
} from './range-deletion-coverage.ts';
import {
  findNode,
  paragraphOffsetIndex,
  paragraphTextOf,
  parentNodeOf,
  type FragmentCoverage,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  documentOrder,
  paragraphTextFromLayout,
  wordBoundary,
  type SemanticLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';

/** What counts as part of a word for a double-click and for the format painter. */
const WORD_CHARACTER = /[\p{L}\p{N}_'’]/u;

const isWordCharacter = (character: string | undefined): boolean =>
  character !== undefined && WORD_CHARACTER.test(character);

/**
 * The WORD one position sits in, as a range.
 *
 * A caret sits BETWEEN characters, so a position at a word's edge is ambiguous. The rule resolves
 * it by preferring the character to the right and falling back to the one on the left, which
 * is what stops a double-click at the end of a word from selecting the space after it instead
 * of the word itself.
 *
 * Shared rather than owned by the pointer, because two gestures ask it: a double-click, and
 * the format painter applied at a caret — it paints the word under a single click there.
 * Two answers to "which word is this" is two gestures that select differently.
 */
export function wordRangeAt(
  layout: SemanticLayout,
  position: SemanticPosition,
  /** Where a struck half meets a live one, so a word stops at the seam. See the caller. */
  stops: ReadonlySet<number>,
  /** The side of `position` the pointer was on, when the caller knows it. */
  side: 'before' | 'after' = 'after',
  /** The text to walk, when the caller bridges what the layout leaves out. */
  text: string = paragraphTextFromLayout(layout, position.paragraphId)
): { readonly from: SemanticPosition; readonly to: SemanticPosition } {
  const id = position.paragraphId;
  const offset = Math.max(0, Math.min(position.offset, text.length));
  let anchor = -1;
  if (side === 'before' && offset > 0 && isWordCharacter(text[offset - 1])) anchor = offset - 1;
  else if (isWordCharacter(text[offset])) anchor = offset;
  else if (offset > 0 && isWordCharacter(text[offset - 1])) anchor = offset - 1;

  if (anchor === -1) {
    // Neither side is a word: take the run of whitespace the pointer is in, or the single
    // character it is on, rather than reaching into a word that was not clicked.
    let from = offset;
    let to = offset;
    while (from > 0 && /\s/.test(text[from - 1] ?? '')) from -= 1;
    while (to < text.length && /\s/.test(text[to] ?? '')) to += 1;
    if (from === to && to < text.length) to += 1;
    return { from: { paragraphId: id, offset: from }, to: { paragraphId: id, offset: to } };
  }
  return {
    from: { paragraphId: id, offset: wordBoundary(text, anchor + 1, -1, stops) },
    to: { paragraphId: id, offset: wordBoundary(text, anchor, 1, stops) },
  };
}

export function collapsedAt(position: SemanticPosition): SemanticSelection {
  return { anchor: position, head: position };
}

/** The caret of a collapsed selection, or null for a range. */
export function caretPositionOf(
  selection: SemanticSelection
): { paragraphId: string; offset: number } | null {
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId || anchor.offset !== head.offset) return null;
  return { paragraphId: head.paragraphId, offset: head.offset };
}

/**
 * A selection as a history mark, or null when it spans paragraphs.
 *
 * A mark addresses ONE paragraph, and a cross-paragraph selection has no honest single-id
 * form; recording the head's paragraph would put the caret somewhere the user never had it.
 */
export function selectionMarkOf(
  selection: SemanticSelection
): { paragraphId: string; start: number; end: number } | null {
  if (selection.anchor.paragraphId !== selection.head.paragraphId) return null;
  const start = Math.min(selection.anchor.offset, selection.head.offset);
  const end = Math.max(selection.anchor.offset, selection.head.offset);
  return { paragraphId: selection.head.paragraphId, start, end };
}

// A direct w:body child (CT_Body, ECMA-376 Part 1 §17.2.2) cannot be
// inside w:tc (CT_Tc, §17.4.65). Skip the cell index for ordinary drags.
export function surfaceCellSelection(
  session: TreeDocxSessionView,
  layout: SemanticLayout,
  range: SemanticSelection
): CellSelection | null {
  if (range.anchor.paragraphId === range.head.paragraphId) return null;
  if (parentNodeOf(session.part(), range.anchor.paragraphId)?.kind === 'body') return null;
  return cellSelectionForRange(layout, range);
}

/**
 * The selection in DOCUMENT order, whichever way the user dragged it.
 *
 * `order` defaults to the body's document order; a header/footer scope passes its own
 * (scoped) paragraph order so a selection dragged inside furniture orders correctly instead
 * of falling back to indices from a document order it does not belong to.
 */
export function orderedRangeOf(
  layout: SemanticLayout,
  selection: SemanticSelection,
  order?: readonly string[]
): { from: SemanticPosition; to: SemanticPosition } {
  const { anchor, head } = selection;
  if (anchor.paragraphId === head.paragraphId) {
    return anchor.offset <= head.offset ? { from: anchor, to: head } : { from: head, to: anchor };
  }
  const effectiveOrder = order ?? documentOrder(layout);
  return paragraphIndexIn(effectiveOrder, anchor.paragraphId) <=
    paragraphIndexIn(effectiveOrder, head.paragraphId)
    ? { from: anchor, to: head }
    : { from: head, to: anchor };
}

/** A selection guaranteed to address content that exists at the current revision. */
export function clampedToDocument(
  layout: SemanticLayout,
  ids: readonly string[],
  next: SemanticSelection
): SemanticSelection {
  // Look up each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) in the same immutable story order.
  const fallback = ids[0];
  const clampPosition = (position: SemanticPosition): SemanticPosition => {
    const known = paragraphIndexIn(ids, position.paragraphId) >= 0;
    const paragraphId = known ? position.paragraphId : (fallback ?? position.paragraphId);
    // A SUBSTITUTED paragraph does not keep the old one's OFFSET. The offset was counted in a
    // paragraph this one has nothing to do with — a header's, on an undo taken from the body —
    // so carrying it over put the caret some arbitrary way into the first paragraph of the
    // document, for no reason the reader can see. Its start is the honest answer, and it is
    // where a fallback means to put them.
    const offset = known ? position.offset : 0;
    const length = paragraphTextFromLayout(layout, paragraphId).length;
    return { paragraphId, offset: Math.max(0, Math.min(offset, length)) };
  };
  return { anchor: clampPosition(next.anchor), head: clampPosition(next.head) };
}

/** The model text a document-ordered range covers, newline-separated per paragraph. */
export function selectedTextIn(
  layout: SemanticLayout,
  from: SemanticPosition,
  to: SemanticPosition,
  order?: readonly string[],
  atomText?: (paragraphId: string, offset: number) => string | null,
  paragraphText: (layout: SemanticLayout, paragraphId: string) => string = paragraphTextFromLayout,
  /** Whether a paragraph's mark is left out, joining it to the next one (a deleted mark). */
  markLeftOut?: (paragraphId: string) => boolean
): string {
  // An atom paints as U+FFFC in the model text; a caller can spell it for plain text.
  const spell = (paragraphId: string, text: string, start: number): string =>
    atomText === undefined || !text.includes('\uFFFC')
      ? text
      : text.replace(
          /\uFFFC/g,
          (atom, index: number) => atomText(paragraphId, start + index) ?? atom
        );
  if (from.paragraphId === to.paragraphId) {
    return spell(
      from.paragraphId,
      paragraphText(layout, from.paragraphId).slice(from.offset, to.offset),
      from.offset
    );
  }
  const effectiveOrder = order ?? documentOrder(layout);
  // Copy shares the w:p positions (CT_P, ECMA-376 Part 1 §17.3.1.22) with the rich fragment.
  const firstIndex = paragraphIndexIn(effectiveOrder, from.paragraphId);
  const lastIndex = paragraphIndexIn(effectiveOrder, to.paragraphId);
  if (firstIndex === -1 || lastIndex === -1) return '';
  const ids = effectiveOrder.slice(firstIndex, lastIndex + 1);
  let text = spell(
    from.paragraphId,
    paragraphText(layout, from.paragraphId).slice(from.offset),
    from.offset
  );
  for (let index = 1; index < ids.length; index += 1) {
    const paragraphId = ids[index]!;
    const whole = paragraphText(layout, paragraphId);
    // A break the reader cannot SEE is not one to copy. A resolved display mode draws a run
    // of paragraphs as one, so a newline here pasted two paragraphs out of a line that was
    // drawn as one — and the file the reader is looking at says the break is gone.
    const separator =
      mergedPredecessorsOf(layout, paragraphId).includes(ids[index - 1]!) ||
      markLeftOut?.(ids[index - 1]!)
        ? ''
        : '\n';
    text +=
      separator +
      spell(paragraphId, index === ids.length - 1 ? whole.slice(0, to.offset) : whole, 0);
  }
  return text;
}

/** The plain text of a range. Each computed field reads as its painted result. */
export function rangePlainText(
  layout: SemanticLayout,
  from: SemanticPosition,
  to: SemanticPosition,
  order: readonly string[]
): string {
  const fields = fieldResultSpeller(layout, paragraphTextFromLayout);
  const large =
    order.length >= 4096 &&
    paragraphIndexIn(order, to.paragraphId) - paragraphIndexIn(order, from.paragraphId) >=
      order.length / 2;
  const text = large ? bodyCopyText(layout, fields.markedText) : fields.markedText;
  return selectedTextIn(layout, from, to, order, fields.resultAt, text);
}

/** The plain text of a cell rectangle, as a grid, with each field as its painted result. */
export function cellsPlainText(layout: SemanticLayout, cells: CellSelection): string {
  return cellSelectionText(
    layout,
    cells,
    fieldResultSpeller(layout, paragraphTextFromLayout).spelledText
  );
}

/**
 * What removing a document-ordered range takes, and where the caret ends up.
 *
 * `collapseTo` is not always the range's start. A table the plan removes takes its cell
 * paragraphs with it, and if the range began in one of those the start no longer exists —
 * so the survivor is promoted and the caller must address THAT position. An op naming a
 * paragraph the same transaction deleted is refused, and one refused op vetoes the whole
 * atomic transaction: a paste over such a selection would silently do nothing at all.
 */
export interface RangeDeletionPlan {
  readonly ops: Parameters<TreeDocxSessionView['applyTreeOps']>[0];
  readonly collapseTo: SemanticPosition;
  /**
   * Where content REPLACING the range belongs, when it differs from `collapseTo`.
   *
   * In suggesting mode a deletion keeps the characters it strikes, so a replacement goes
   * AFTER them — in the last surviving paragraph of the range, past its struck head. Set by
   * the surface's plan wrapper, which owns the editing mode; `planRangeDeletion` itself
   * never sets it. Replacing lanes read `replaceAt ?? collapseTo`.
   */
  readonly replaceAt?: SemanticPosition;
}

type TreeOp = Parameters<TreeDocxSessionView['applyTreeOps']>[0][number];
/** Store unwrap op — typed in the content-control lane; planned here, validated there. */
type RemoveContentControlOp = {
  readonly op: 'removeContentControl';
  readonly controlId: string;
  readonly keepContent?: boolean;
};
type PlannedOp = TreeOp | RemoveContentControlOp;

/**
 * The coverage description a clipboard copy hands the store-lane extractor.
 *
 * ONLY DATA crosses the lane boundary: paragraph ids in document order, the edge offsets,
 * the covered set, and the fully-covered block set — the store never imports the layout
 * this reads. Returns null for a collapsed or unresolvable range.
 */
export function fragmentCoverageOf(
  layout: SemanticLayout,
  part: OoxmlPart,
  from: SemanticPosition,
  to: SemanticPosition,
  order?: readonly string[],
  /** A cut in suggesting mode: its tracked deletion keeps the atoms past the painted end. */
  tracked = false
): FragmentCoverage | null {
  const textOf = (paragraphId: string): string => paragraphTextFromLayout(layout, paragraphId);
  const across = from.paragraphId !== to.paragraphId;
  if (from.paragraphId === to.paragraphId && from.offset === to.offset) return null;
  const effectiveOrder = order ?? documentOrder(layout);
  const firstIndex = paragraphIndexIn(effectiveOrder, from.paragraphId);
  const lastIndex = paragraphIndexIn(effectiveOrder, to.paragraphId);
  if (firstIndex === -1 || lastIndex === -1 || firstIndex > lastIndex) return null;

  const paragraphIds = effectiveOrder.slice(firstIndex, lastIndex + 1);
  const covered = coveredParagraphIdsIn(textOf, effectiveOrder, firstIndex, lastIndex, from, to);
  const lastId = effectiveOrder[lastIndex]!;
  return {
    partName: part.name,
    paragraphIds,
    // The copy holds what a cut deletes (`planRangeDeletion`): across paragraphs, the atoms
    // past a painted end that the range reaches through text, and none past an end it starts at.
    startOffset:
      across && from.offset > 0 && from.offset === textOf(from.paragraphId).length
        ? reachPastPaintedEnd(layout, part, from.paragraphId, from.offset, textOf)
        : from.offset,
    endOffset:
      across && !tracked
        ? reachPastPaintedEnd(layout, part, to.paragraphId, to.offset, textOf)
        : to.offset,
    coveredParagraphIds: [...covered],
    fullyCoveredBlockIds: fullyCoveredBlocksIn(
      part,
      covered,
      covered.size === effectiveOrder.length ? covered : indexPositions(effectiveOrder)
    ),
    lastMarkCovered: to.offset === textOf(lastId).length,
  };
}

const NO_REWRITES: ReadonlyMap<string, string> = new Map();

/**
 * The plan that removes a document-ordered range, or an empty one when it is collapsed.
 *
 * A selection spanning paragraphs is trimmed at both ends and then JOINED back into one,
 * which is what makes selecting three paragraphs and typing behave like every other editor.
 * A `removal` keeps the edge paragraphs apart instead, unless the range takes only the first
 * paragraph's mark (`edgeParagraphRule`).
 * The order matters: trim first, remove blocks / unwrap controls, join last, so each join
 * sees the text that is meant to survive and the sibling sequence the removals leave behind.
 */
export function planRangeDeletion(
  layout: SemanticLayout,
  part: OoxmlPart,
  from: SemanticPosition,
  to: SemanticPosition,
  order?: readonly string[],
  view: RevisionView = { displayMode: layout.displayMode ?? 'all-markup', authorFilter: undefined },
  /** A tracked deletion: the store strikes a covered content-locked control whole. */
  tracked = false,
  /** Paragraphs that an earlier op of the plan rewrote, with their text: the layout is stale. */
  rewritten: ReadonlyMap<string, string> = NO_REWRITES,
  /**
   * The gesture only deletes (Backspace, Delete, Cut).
   * - A `contentLocked` control whose whole content the range holds then goes whole, also when
   *   the range stops at one of its boundaries: the control can be deleted only entirely
   *   (`ST_Lock`, ECMA-376 §17.18.49).
   * - A range across paragraphs removes a paragraph mark only with its whole paragraph
   *   (`range-paragraph-removal.ts`).
   * A replacement keeps the lock refusal and joins the first and last paragraphs.
   */
  removal = false,
  /**
   * The gesture types or pastes over the range. A `contentLocked` control whose whole content
   * the range holds is then unwrapped first, and its text replaced in its place.
   */
  replacement = false
): RangeDeletionPlan {
  // The control check, visible range and last painted offset all read
  // the same w:p (CT_P, §17.3.1.22) from this one layout.
  const textById = from.paragraphId === to.paragraphId ? null : new Map<string, string>();
  const textOf = (paragraphId: string): string => {
    const known = rewritten.get(paragraphId) ?? textById?.get(paragraphId);
    if (known !== undefined) return known;
    const text = paragraphTextFromLayout(layout, paragraphId);
    textById?.set(paragraphId, text);
    return text;
  };
  // A replacement unwraps each `contentLocked` control whose whole content it holds, then
  // replaces the range as plain text (`locked-control-replacement.ts`).
  if (replacement && !removal && !tracked) {
    const held = lockedControlsReplacedWhole(
      part,
      from,
      to,
      order ?? documentOrder(layout),
      textOf
    );
    const plain = held.length > 0 ? partWithControlsUnwrapped(part, held) : null;
    if (plain) {
      const rest = planRangeDeletion(layout, plain, from, to, order, view, false, rewritten);
      const unwraps: PlannedOp[] = held.map((controlId) => ({
        op: 'removeContentControl',
        controlId,
      }));
      return { ...rest, ops: [...unwraps, ...rest.ops] as RangeDeletionPlan['ops'] };
    }
  }
  // A covered control goes as a node, or loses its content in a deletion of its own, and only
  // the text around it goes as text (`covered-control-delete.ts`). A tracked deletion is
  // planned as text: the store strikes a control whole when the deletion reaches past both of
  // its boundaries, so each piece says whether the deletion goes on across a paragraph mark.
  const trimmed = (
    paragraphId: string,
    start: number,
    end: number,
    continuesBefore = false,
    continuesAfter = false
  ): PlannedOp[] => {
    if (!tracked) {
      const piece = { paragraphId, start, end, continuesBefore, continuesAfter };
      return (
        coveredControlDeleteOps(part, piece, { lockedSelection: removal }) ?? [
          { op: 'deleteText', paragraphId, start, end },
        ]
      );
    }
    return [
      {
        op: 'deleteText',
        paragraphId,
        start,
        end,
        ...(continuesBefore ? { continuesBefore } : {}),
        ...(continuesAfter ? { continuesAfter } : {}),
      },
    ];
  };
  // Only an untracked range across paragraphs takes the atoms past a painted end, in each
  // paragraph whose end it reaches through text: the atoms lie inside the range. A range that
  // starts at a painted end after text selects only the paragraph mark, so the atoms stay. A
  // tracked deletion places its replacement after the struck text it can see.
  const endOf = (paragraphId: string, offset: number): number =>
    tracked || rewritten.has(paragraphId)
      ? offset
      : reachPastPaintedEnd(layout, part, paragraphId, offset, textOf);
  if (from.paragraphId === to.paragraphId) {
    if (from.offset === to.offset) return { ops: [], collapseTo: from };
    // A selection of a whole paragraph that is all of a locked block control takes the
    // control: the plan below removes it whole.
    const whole =
      removal && !tracked && from.offset === 0 && to.offset === textOf(from.paragraphId).length;
    const held = whole
      ? lockedBlockControlsHeldWhole(
          part,
          new Set([from.paragraphId]),
          indexPositions(order ?? documentOrder(layout))
        )
      : null;
    if (!held || held.size === 0) {
      return { ops: trimmed(from.paragraphId, from.offset, to.offset), collapseTo: from };
    }
  }

  const effectiveOrder = order ?? documentOrder(layout);
  const firstIndex = paragraphIndexIn(effectiveOrder, from.paragraphId);
  const lastIndex = paragraphIndexIn(effectiveOrder, to.paragraphId);
  if (firstIndex === -1 || lastIndex === -1) return { ops: [], collapseTo: from };

  // FULLY covered: the range holds the whole paragraph, mark to mark. The endpoints qualify
  // only when the range reaches their far edge — a table is removed for containing text the
  // gesture actually covered, never for being adjacent to it.
  const covered = coveredParagraphIdsIn(textOf, effectiveOrder, firstIndex, lastIndex, from, to);
  // A covered table of contents goes whole, first; the rest is planned without it. `removeToc`
  // has no tracked form, so a tracked range keeps the text plan.
  const tocs = tracked ? null : coveredTocRemoval(part, covered, effectiveOrder);
  if (tocs) {
    const rest = rangeAfterTocRemoval(
      effectiveOrder,
      firstIndex,
      lastIndex,
      from,
      to,
      tocs,
      textOf
    );
    if (rest) {
      const restOrder = effectiveOrder.filter((id) => !tocs.deleted.has(id));
      const plan = rest.collapsed
        ? { ops: [], collapseTo: rest.from }
        : planRangeDeletion(
            layout,
            tocs.part,
            rest.from,
            rest.to,
            restOrder,
            view,
            false,
            tocs.kept,
            removal
          );
      return {
        ops: [...tocs.ops, ...plan.ops] as RangeDeletionPlan['ops'],
        collapseTo: plan.collapseTo,
      };
    }
  }

  // `deleteBlock` has no tracked form, so a tracked range strikes the cell text instead.
  const knownIds = indexPositions(effectiveOrder);
  const paths = coveredBlockPaths(part, covered);
  const removableTables = tracked
    ? new Map<string, readonly string[]>()
    : removableTablesIn(part, covered, knownIds, paths.tables);
  // A covered `contentLocked` block control goes whole, as a table does: its paragraphs get
  // no text deletion, which the lock refuses, and no join (`ST_Lock`, ECMA-376 §17.18.49).
  const lockedBlocks =
    removal && !tracked
      ? lockedBlockControlsHeldWhole(part, covered, knownIds, paths.controls)
      : new Map<string, readonly string[]>();
  // Controls that fill a cell or an unlocked wrapper go as wrappers first, then their text as
  // the container's own text.
  const unwrapFirst = lockedBlocksUnwrappedFirst(part, lockedBlocks);
  for (const controlId of unwrapFirst) lockedBlocks.delete(controlId);
  mergeLockedBlocks(removableTables, lockedBlocks);
  const tableOfParagraph = new Map<string, string>();
  for (const [tableId, paragraphs] of removableTables) {
    for (const id of paragraphs) tableOfParagraph.set(id, tableId);
  }
  const holders = controlsHoldingRange(part, from.paragraphId, to.paragraphId);
  const removableControls = removableContentControlsIn(
    part,
    covered,
    removableTables,
    knownIds,
    new Set(holders.map((node) => node.id)),
    paths.controls
  );

  // The SURVIVOR hosts the caret and everything joined into it, so it cannot be a paragraph
  // this plan removes. When the range starts inside a removable table, the first covered
  // paragraph outside every removable table is promoted in its place.
  let survivorIndex = firstIndex;
  if (tableOfParagraph.has(from.paragraphId)) {
    survivorIndex = -1;
    for (let index = firstIndex + 1; index <= lastIndex; index += 1) {
      if (!tableOfParagraph.has(effectiveOrder[index]!)) {
        survivorIndex = index;
        break;
      }
    }
    if (survivorIndex === -1 && lockedBlocks.size > 0) {
      // The range holds only whole blocks, and a locked control among them cannot be emptied:
      // they all go, and the caret lands beside them.
      const beside = paragraphBeside(effectiveOrder, firstIndex, lastIndex, textOf);
      if (beside) {
        return { ops: blockRemovalOps(removableTables, lockedBlocks), collapseTo: beside };
      }
    }
    if (survivorIndex === -1) {
      // Every covered paragraph sits inside one table — a document that IS a table. Nothing
      // outside it could host the caret, so that table stays and is emptied instead. Tables
      // nested inside it go with it, so they stay too rather than being removed piecemeal.
      const kept = tableOfParagraph.get(from.paragraphId)!;
      for (const id of removableTables.get(kept) ?? []) tableOfParagraph.delete(id);
      removableTables.delete(kept);
      // Controls that lived only under the kept table were skipped for removal already; any
      // that were collected independently stay planned — they are not under a removable table.
      survivorIndex = firstIndex;
    }
  }
  const survivorId = effectiveOrder[survivorIndex]!;

  /** Host a paragraph lands under after planned unwraps (removable control shells dissolve). */
  const eventualHost = (paragraphId: string): OoxmlElement | null => {
    let host = parentNodeOf(part, paragraphId);
    while (host && isContentControlContent(host)) {
      const control = parentNodeOf(part, host.id);
      if (!control || !removableControls.has(control.id)) break;
      host = parentNodeOf(part, control.id);
    }
    return host;
  };

  // Which paragraph marks a deleting gesture keeps (`range-paragraph-removal.ts`): a range
  // from inside the first paragraph keeps both edge paragraphs apart, and one from its start
  // removes the paragraphs before the last whole, so the last keeps its own properties
  // (`p`, ECMA-376 Part 1 §17.3.1.22). A start that a holding block control guards keeps the
  // first paragraph, emptied: deleting all of a control's text leaves an empty first and last
  // paragraph, ready to type into (`sdt`, §17.5.2.29). A replacement and a tracked deletion
  // join, as before.
  let rule: EdgeParagraphRule = 'join';
  let dropped: readonly string[] = [];
  if (removal && !tracked && survivorIndex === firstIndex) {
    const guardedStart =
      from.offset === 0 &&
      holders.some(
        (holder) => paragraphIdsUnder(holder).find((id) => knownIds.has(id)) === from.paragraphId
      );
    rule = edgeParagraphRule(
      from.offset,
      textOf(from.paragraphId).length,
      lastIndex - firstIndex - 1,
      guardedStart
    );
    if (rule === 'drop-covered') {
      dropped = effectiveOrder
        .slice(firstIndex, lastIndex)
        .filter((id) => !tableOfParagraph.has(id));
      const lastHost = eventualHost(to.paragraphId);
      const nodes = dropped.map((id) => findNode(part, id));
      const whole =
        !tableOfParagraph.has(to.paragraphId) &&
        lastHost !== null &&
        dropped.every((id) => eventualHost(id) === lastHost) &&
        nodes.every((node) => node?.kind === 'paragraph') &&
        paragraphsRemovableWhole(nodes as OoxmlElement[]);
      // A paragraph that cannot go whole keeps the join, which carries its marks.
      if (!whole) {
        rule = 'join';
        dropped = [];
      }
    }
  }
  const droppedIds = new Set(dropped);
  const collapseTo: SemanticPosition =
    rule === 'drop-covered'
      ? { paragraphId: to.paragraphId, offset: 0 }
      : survivorIndex === firstIndex
        ? from
        : { paragraphId: survivorId, offset: 0 };

  // A control unwrapped first goes before its text, which its lock guards while it exists.
  const ops: PlannedOp[] = [...unwrapFirst].map((controlId) => ({
    op: 'removeContentControl',
    controlId,
  }));
  // Whether the deletion goes on across a paragraph mark before and after each piece. A
  // tracked piece from offset 0 of the first paragraph also reaches past the paragraph start
  // when the range goes on past that paragraph: a struck mark (`w:del` in `w:pPr/w:rPr`,
  // ECMA-376 Part 1, §17.13.5.15) makes Accept remove the paragraph's content from its start.
  // The store then strikes a control that starts there whole (`w:sdt`, CT_SdtRun, §17.5.2.31,
  // inside one `w:del`, §17.13.5.14). Struck from inside, Accept left its empty shell in the
  // joined paragraph. A control there that the store cannot strike whole keeps the strike from
  // inside (`tracked-leading-control.ts`). Untracked, a range from a paragraph start keeps its
  // own rules (`edgeParagraphRule`).
  const reachesPastStart = (index: number, start: number): boolean =>
    tracked &&
    index === firstIndex &&
    start === 0 &&
    index < lastIndex &&
    !leadingControlRefusesWholeStrike(part, effectiveOrder[index]!);
  const continuation = (index: number, start: number): [boolean, boolean] => [
    index > firstIndex || reachesPastStart(index, start),
    index < lastIndex,
  ];
  // Text first, and only for paragraphs that will still be there — a paragraph inside a
  // removed table needs no trimming, and trimming it would be work the removal undoes.
  for (let index = firstIndex; index <= lastIndex; index += 1) {
    const id = effectiveOrder[index]!;
    if (tableOfParagraph.has(id) || droppedIds.has(id)) continue;
    const start = index === firstIndex ? from.offset : 0;
    const painted = index === lastIndex ? to.offset : textOf(id).length;
    const end = start < textOf(id).length || start === 0 ? endOf(id, painted) : painted;
    if (start < end) ops.push(...trimmed(id, start, end, ...continuation(index, start)));
  }
  // Then the blocks the range fully contains. Nothing in the paragraph vocabulary can do
  // this: a body paragraph and a cell paragraph have different parents, so collapsing
  // across a table is not a paragraph edit and the store refuses it. Without a structural
  // removal the text cleared everywhere while every row, cell and border stayed — pages of
  // blank table skeletons, and a paste over the selection that looked like a no-op.
  ops.push(...blockRemovalOps(removableTables, lockedBlocks));
  // Fully covered content controls unwrap (content kept) so emptied shells do not survive as
  // join boundaries. Lock refusal is the store's job on the atomic transaction.
  for (const controlId of removableControls) {
    if (!unwrapFirst.has(controlId)) ops.push({ op: 'removeContentControl', controlId });
  }

  // Then collapse the emptied paragraphs, WITHIN runs of consecutive sibling `w:p` elements
  // — reading a removed table OR a planned-unwrapped control as transparent, because by the
  // time a join applies those nodes are gone and the paragraphs either side really are
  // adjacent. A control this plan does not unwrap stays a boundary. A join the store still
  // refuses (across a table this plan did not remove, or out of a cell) is not planned at
  // all: it would veto the whole atomic transaction, and the honest reading of that gesture
  // is one empty paragraph left beside each block boundary the range did not fully cover.

  /**
   * Paragraph ids that become direct children of `host` after planned table deletes and
   * control unwraps — the sequence joins actually see.
   *
   * Inert body-level siblings (a misplaced `w:pBdr`, a leftover bookmark marker, …) are
   * recorded as barriers, not skipped. Skipping them made two paragraphs look adjacent here
   * while `joinParagraphs` still requires true child-index adjacency, which vetoed the whole
   * atomic delete (`not-adjacent-siblings`) and left every table standing.
   */
  // Paragraphs a hidden mark removed from the flow in this view, per host: invisible, so a
  // join may absorb them. Layout's own answer, asked only where something lies between.
  const removedUnder = new Map<string, ReadonlySet<string>>();
  const hiddenUnder = (host: OoxmlElement): ReadonlySet<string> => {
    let ids = removedUnder.get(host.id);
    if (!ids) removedUnder.set(host.id, (ids = hiddenMarkRemovedIds(host.children, view)));
    return ids;
  };
  // Keep the post-removal order of w:p (CT_P, §17.3.1.22) once
  // per host. A long selection checks each neighbouring pair.
  const sequences = new Map<
    OoxmlElement,
    { ids: string[]; positions: Map<string, number> | undefined }
  >();
  const eventualParagraphsUnder = (host: OoxmlElement) => {
    const known = sequences.get(host);
    if (known) return known;
    const ids: string[] = [];
    const visit = (nodes: readonly OoxmlNode[]): void => {
      for (const child of nodes) {
        if (child.kind === 'textValue') continue;
        if (removableTables.has(child.id)) continue;
        if (removableControls.has(child.id)) {
          const content = child.children.find(isContentControlContent);
          if (content && content.kind !== 'textValue') visit(content.children);
          continue;
        }
        if (child.kind === 'paragraph') {
          ids.push(child.id);
          continue;
        }
        // Opaque sibling or wrapper: do not bridge joins across it, and do not lift its
        // nested paragraphs into `host`'s sibling sequence.
        ids.push(`\0barrier:${child.id}`);
      }
    };
    visit(host.children);
    const positions = lastIndex - firstIndex > 1 ? new Map<string, number>() : undefined;
    if (positions) {
      // Match indexOf even for a repeated id.
      for (let i = ids.length - 1; i >= 0; i--) positions.set(ids[i]!, i);
    }
    const sequence = { ids, positions };
    sequences.set(host, sequence);
    return sequence;
  };

  // The paragraphs a join from `before` to `after` must absorb on the way — none when they
  // are consecutive — or null when something that is not a removed paragraph lies between.
  const bridgeBetween = (before: string, after: string): string[] | null => {
    const host = eventualHost(before);
    if (!host || eventualHost(after) !== host) return null;
    const { ids, positions } = eventualParagraphsUnder(host);
    const start = positions ? (positions.get(before) ?? -1) : ids.indexOf(before);
    const end = positions ? (positions.get(after) ?? -1) : ids.indexOf(after);
    if (start === -1 || end <= start) return null;
    const between = ids.slice(start + 1, end);
    if (between.length === 0) return between;
    const removed = hiddenUnder(host);
    return between.every((id) => removed.has(id)) ? between : null;
  };

  if (rule === 'drop-covered') {
    // Hidden paragraphs between the removed ones and the last lie inside the range too.
    const sequence = [...dropped, to.paragraphId];
    const hidden = sequence
      .slice(1)
      .flatMap((id, index) => bridgeBetween(sequence[index]!, id) ?? [])
      .filter((id) => {
        const node = findNode(part, id);
        return node?.kind === 'paragraph' && paragraphsRemovableWhole([node]);
      });
    // After the unwraps, so a paragraph that a removed control held is a plain sibling.
    for (const id of [...dropped, ...hidden]) ops.push({ op: 'deleteBlock', blockId: id });
    return { ops: ops as RangeDeletionPlan['ops'], collapseTo };
  }
  let groupHead = survivorId;
  let previous = survivorId;
  for (let index = survivorIndex + 1; index <= lastIndex; index += 1) {
    const id = effectiveOrder[index]!;
    if (tableOfParagraph.has(id)) continue; // going with its table; nothing to join
    if (rule === 'keep-edges' && index === lastIndex) {
      // The last paragraph keeps its mark: the first and last paragraphs stay apart. Hidden
      // paragraphs before it lie inside the range, so their marks go into the group.
      for (const joined of bridgeBetween(previous, id) ?? []) {
        ops.push({ op: 'joinParagraphs', firstId: groupHead, secondId: joined });
      }
      break;
    }
    const bridge = bridgeBetween(previous, id);
    if (bridge) {
      for (const joined of [...bridge, id]) {
        ops.push({ op: 'joinParagraphs', firstId: groupHead, secondId: joined });
      }
    } else {
      // Something this plan does not remove sits between: start a new join group on ITS far
      // side rather than joining across it.
      groupHead = id;
    }
    previous = id;
  }
  return { ops: ops as RangeDeletionPlan['ops'], collapseTo };
}

/**
 * Adds each locked block control to the blocks a range removes whole. A control inside a
 * removable table goes with the table, and a table inside a removed control goes with it.
 */
function mergeLockedBlocks(
  removable: Map<string, readonly string[]>,
  locked: Map<string, readonly string[]>
): void {
  for (const [controlId, paragraphs] of [...locked]) {
    const inner = new Set(paragraphs);
    const outer = [...removable.values()].some((taken) => taken.includes(paragraphs[0]!));
    if (outer) {
      locked.delete(controlId);
      continue;
    }
    for (const [tableId, taken] of [...removable]) {
      if (taken.every((id) => inner.has(id))) removable.delete(tableId);
    }
    removable.set(controlId, paragraphs);
  }
}

/** The ops that remove whole blocks: `deleteBlock` for a table, the node for a locked control. */
function blockRemovalOps(
  removable: ReadonlyMap<string, readonly string[]>,
  locked: ReadonlyMap<string, readonly string[]>
): PlannedOp[] {
  return [...removable.keys()].map((blockId) =>
    locked.has(blockId)
      ? { op: 'removeContentControl', controlId: blockId, keepContent: false }
      : { op: 'deleteBlock', blockId }
  );
}

/** The start of the paragraph after a range, else the end of the one before it. */
function paragraphBeside(
  order: readonly string[],
  firstIndex: number,
  lastIndex: number,
  textOf: (paragraphId: string) => string
): SemanticPosition | null {
  const next = order[lastIndex + 1];
  if (next !== undefined) return { paragraphId: next, offset: 0 };
  const previous = order[firstIndex - 1];
  return previous === undefined ? null : { paragraphId: previous, offset: textOf(previous).length };
}

/** The object replacement character: one model unit of an atom such as a drawing. */
const ATOM = '\uFFFC';

/**
 * Where a range that reaches the painted end of a paragraph ends in the model.
 *
 * Some atoms paint no span, so they take model offsets after the last painted character: an
 * anchored drawing (`wp:anchor`, ECMA-376 Part 1, 20.4.2.3) or a simple field with no result
 * (`w:fldSimple`, 17.16.19). A range across paragraphs that reaches a painted end covers them:
 * a deletion that stopped there left them, and its joins moved them into the paragraph that
 * stays. Only atoms extend
 * the range, never hidden text or a tracked deletion. A paragraph that an opening layout has not
 * reached yet reads as empty text, so it has no painted end.
 */
export function reachPastPaintedEnd(
  layout: SemanticLayout,
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  textOf: (paragraphId: string) => string = (id) => paragraphTextFromLayout(layout, id)
): number {
  if (offset !== textOf(paragraphId).length) return offset;
  if (paragraphLinesFor(layout, paragraphId).length === 0) return offset;
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return offset;
  const length = paragraphOffsetIndex(paragraph).length;
  if (length <= offset) return offset;
  const tail = paragraphTextOf(part, paragraphId)?.slice(offset, length) ?? '';
  return tail.length === length - offset && [...tail].every((c) => c === ATOM) ? length : offset;
}

/**
 * The TOCs that `planRangeDeletion` removes whole for an untracked range, without the rest
 * of the plan. It takes the same steps as the plan: the covered TOCs go first, and the rest
 * of the range is asked again against the part without them.
 *
 * The write guard asks this on each selection change that reaches a TOC. The rest of the
 * plan walks the whole part for tables and content controls, and no TOC comes from it.
 */
export function tocsRemovedByRangeDeletion(
  layout: SemanticLayout,
  part: OoxmlPart,
  from: SemanticPosition,
  to: SemanticPosition,
  order: readonly string[],
  rewritten: ReadonlyMap<string, string> = NO_REWRITES
): readonly string[] {
  // Inside one paragraph the plan is a text deletion.
  if (from.paragraphId === to.paragraphId) return [];
  const firstIndex = order.indexOf(from.paragraphId);
  const lastIndex = order.indexOf(to.paragraphId);
  if (firstIndex === -1 || lastIndex === -1) return [];
  const textOf = (paragraphId: string): string =>
    rewritten.get(paragraphId) ?? paragraphTextFromLayout(layout, paragraphId);
  const covered = coveredParagraphIdsIn(textOf, order, firstIndex, lastIndex, from, to);
  const tocs = coveredTocRemoval(part, covered, order);
  if (!tocs) return [];
  const rest = rangeAfterTocRemoval(order, firstIndex, lastIndex, from, to, tocs, textOf);
  if (!rest) return [];
  const removed = tocs.ops.flatMap((op) => (op.op === 'removeToc' ? [op.tocId] : []));
  if (rest.collapsed) return removed;
  const restOrder = order.filter((id) => !tocs.deleted.has(id));
  return [
    ...removed,
    ...tocsRemovedByRangeDeletion(layout, tocs.part, rest.from, rest.to, restOrder, tocs.kept),
  ];
}

/**
 * The range left after covered TOCs go: each end moves off a removed paragraph to the nearest
 * paragraph that stays inside the range. A range that held only the TOCs collapses beside
 * them. Null when no paragraph stays in the document to hold the caret.
 */
function rangeAfterTocRemoval(
  order: readonly string[],
  firstIndex: number,
  lastIndex: number,
  from: SemanticPosition,
  to: SemanticPosition,
  tocs: CoveredTocRemoval,
  textOf: (paragraphId: string) => string
): { from: SemanticPosition; to: SemanticPosition; collapsed: boolean } | null {
  const stays = (index: number) => !tocs.deleted.has(order[index]!);
  const textAfter = (id: string) => (tocs.kept.get(id) ?? textOf(id)).length;
  let first = firstIndex;
  while (first <= lastIndex && !stays(first)) first += 1;
  let last = lastIndex;
  while (last >= first && !stays(last)) last -= 1;
  if (first > last) {
    // Only TOC paragraphs were in the range: the caret goes to the next paragraph, else the
    // one before.
    let next = lastIndex + 1;
    while (next < order.length && !stays(next)) next += 1;
    if (next < order.length) {
      const at = { paragraphId: order[next]!, offset: 0 };
      return { from: at, to: at, collapsed: true };
    }
    let previous = firstIndex - 1;
    while (previous >= 0 && !stays(previous)) previous -= 1;
    if (previous < 0) return null;
    const id = order[previous]!;
    const at = { paragraphId: id, offset: textAfter(id) };
    return { from: at, to: at, collapsed: true };
  }
  const start = first === firstIndex ? from : { paragraphId: order[first]!, offset: 0 };
  const lastId = order[last]!;
  const end =
    last === lastIndex && !tocs.kept.has(lastId)
      ? to
      : { paragraphId: lastId, offset: textAfter(lastId) };
  const collapsed = start.paragraphId === end.paragraphId && start.offset === end.offset;
  return { from: start, to: end, collapsed };
}

/** A collapsed caret has no selected marks and needs no document-order index. */
export function surfaceSelectionMarkRects(
  layout: SemanticLayout,
  selection: SemanticSelection,
  paragraphOrder: () => readonly string[],
  measurer?: TextMeasurer,
  /** Only rectangles on these pages. Absent means every page. */
  onPages?: ReadonlySet<number>
) {
  if (
    selection.anchor.paragraphId === selection.head.paragraphId &&
    selection.anchor.offset === selection.head.offset
  )
    return [];
  return selectionMarkRects(layout, selection, paragraphOrder(), measurer, onPages);
}
