// Where a destructive or replacing gesture acts, and what it takes (paginated-surface seam).
//
// One lane for the two questions every edit asks before it writes: which range the selection
// really covers at this revision, and — once a tracked strike has had its say — where content
// replacing that range belongs. `surface-selection-ops.ts` holds the pure half (document
// order, coverage, the deletion planner itself); this holds the BOUND half, the part that
// needs the session, the editing mode and the caret-format rules to answer.
//
// It lives here rather than in `surface-selection-ops.ts` because that module promises to be
// a plain input-to-output computation with no session and no DOM, and these functions read
// `session`, the editing mode and the configured author. Two shapes in one file would
// falsify that promise, which is what makes the pure half cheap to test.
//
// EVERY MUTABLE MOUNT LOCAL ARRIVES AS A GETTER, never as a captured value. `selection`,
// `currentLayout`, `cellSelection` and `editingMode` all move during a gesture, and
// `deleteSelectionPlan` is called from inside a commit whose head nulls the rectangle — so a
// snapshot taken at factory time would answer for a state the plan was not built from.
//
// The getters are also called AT THE ORIGINAL READ POINTS, not hoisted to the top of a
// function. `orderedRange()` flushes pending input, which republishes the layout, so a
// `deps.layout()` lifted above a flush would hand the caller the pre-flush revision — the
// stale-oracle bug this lane's own comments are about.

// The VIEW, not the concrete binding session: `paginated-surface.ts` is the only file in
// this lane allowed to name that one (`store/__tests__/prosemirror-isolation.test.ts`).
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import {
  findNode,
  formsProtectionEnabled,
  inlineControlEndingAt,
  inlineControlStartingAt,
  parentNodeOf,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  paragraphTextFromLayout,
  paragraphsInCells,
  positionPastDeletion,
  type CellSelection,
  type SemanticLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import { cellSelectionGrid, directParagraphsInCells } from '../layout/semantic-cell-selection.ts';
import { cellRectangleClearOps, firstCellOf, type CellLanding } from './cell-rectangle-clear.ts';
export type { CellLanding } from './cell-rectangle-clear.ts';
import { retractedLengthOf, retractedRangesOf } from '../store/store/tree-op-retraction.ts';
import { trackedReplacementLanding } from './surface-tracked-ops.ts';
import { retractsOwnParagraphMark } from '../store/store/tree-op-tracked-marks.ts';
import { contentControlPropertiesOf } from '../store/package/content-control-nodes.ts';
import { findContentControl } from '../store/store/tree-op-nodes.ts';
import { indexPositions, paragraphIndexIn } from '../layout/document-order.ts';
import { enclosedBookmarkDeletionsByIndex } from '../store/store/tree-op-bookmarks.ts';
import { fieldCodeInsertLanding, type RevisionView } from './hidden-mark-joins.ts';
import { partOfNodeId } from './surface-scope.ts';
import { coveredControlDeleteOps } from '../store/store/covered-control-delete.ts';
import { pendingValueOwner, promptTextPlan } from './content-control-prompt-landing.ts';
import {
  createTypingPromptBoundary,
  rangeComposesAsTyping,
  rangeOverWholePrompt,
  withStartOfBlockPrompt,
  valueOwnerAfterPrompt,
  withCutPrompt,
  withNextControl,
  withPriorPrompt,
  type BesidePlan,
  type TypingPromptBoundary,
} from './typing-prompt-boundary.ts';
import type { TypingContinuation } from './surface-typing-continuation.ts';
import { removedBlockIds } from './range-block-removal.ts';
import {
  orderedRangeOf,
  planRangeDeletion,
  selectionMarkOf,
  type RangeDeletionPlan,
  type RangeReplacement,
} from './surface-selection-ops.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import {
  atomicControlDeletion as planAtomicControlDeletion,
  type AtomicControlDeletion,
  type InlineControlBesideCaret,
} from './surface-locked-control-delete.ts';
import {
  keepPromptsWhole,
  reachedPromptPress,
  promptRemoval,
  promptSelected,
  promptsIn,
  selectionOverPrompts,
  type PlannedDeletion,
  type Prompt,
} from './surface-prompt-deletion.ts';

/** What this lane borrows from the mount closure. Mutable state arrives as a getter. */
export interface SurfaceRangeEditDeps {
  session: TreeDocxSessionView;
  /** The PUBLISHED layout, which is the text oracle every offset here is counted against. */
  layout(): SemanticLayout;
  selection(): SemanticSelection;
  /** The cell rectangle, or null. A rectangle is not the linear range it stands in for. */
  cellSelection(): CellSelection | null;
  editingMode(): SurfaceEditingMode;
  /** The configured tracked-change author, unnormalized — each reader trims its own. */
  author(): string | undefined;
  /** The stamp a tracked edit made now would carry; see `sameEditingMoment`. */
  trackedDate(): string;
  storyScope(): StoryScope;
  /** Scoped document order: a header/footer or note selection orders within its own story. */
  paragraphOrder(): readonly string[];
  /**
   * Land queued typing and any deferred layout pass.
   *
   * Every range consumer must see the selection and layout the typed text produced, or a
   * plan built from the pre-buffer selection edits beside text the user has already typed.
   */
  flushPendingInputAndLayout(): void;
  /** Lays out a selection made during opening; `force` also inside a store-ordered edit. */
  settleSelectionLayout?(force?: boolean): void;
  /** For an untracked plan: plain w:p text past the opening prefix, or null to lay out. */
  storeRangeTexts?(): ReadonlyMap<string, string> | null;
  wholeReplacement?(): RangeDeletionPlan | null;
  /** The control that owns text typed at the selection, as `insertOwnerOf` names it. */
  insertOwner?(): string | undefined;
  typingContinuation?: Pick<TypingContinuation, 'reselected' | 'staysBeside'>;
  /** The author a tracked edit is attributed to, or undefined when the edit lands direct. */
  trackedAuthorOrNone(): string | undefined;
  /** `w:next` lane: whether an offset sits at the end of a paragraph's MODEL text. */
  atParagraphEnd(paragraphId: string, offset: number): boolean;
  /** The revision view the page is laid out in, which decides what a join may absorb. */
  revisionView(): RevisionView;
}

export interface SurfaceRangeEditOps extends TypingPromptBoundary {
  /** The current selection as a history mark — one paragraph or nothing. */
  selectionMark(): { paragraphId: string; start: number; end: number } | null;
  /** The selection in DOCUMENT order, whichever way the user dragged it. */
  orderedRange(): { from: SemanticPosition; to: SemanticPosition };
  orderedStart(): SemanticPosition;
  /** Model text of a paragraph, read back from the layout records. */
  textOf(paragraphId: string): string;
  inlineControlBeside(
    position: { readonly paragraphId: string; readonly offset: number },
    side: 'before' | 'after'
  ): InlineControlBesideCaret | null;
  /**
   * Backspace / Delete beside or over an atomic inline control (see `atomicControlDeletion`),
   * or into a prompt. `reach` is where a word deletion from a caret ends; it asks only about
   * prompts. For a `cut` of a range that involves neither it is null: Cut plans that removal.
   */
  atomicControlDeletion(
    direction: 'backward' | 'forward',
    shown: (position: SemanticPosition) => SemanticPosition,
    reach?: number | 'cut'
  ): AtomicControlDeletion | null;
  /** The selection grown over every prompt it holds part of, or null; copy and cut read it. */
  selectionOverPrompts(): SemanticSelection | null;
  /** Whether the selection is exactly one prompt: a word deletion then leaves it as it is. */
  promptIsSelected(): boolean;
  splitEndsTheParagraph(position: SemanticPosition): boolean;
  /**
   * The plan that removes the selection. `removal` says the gesture only deletes (Backspace,
   * Delete, Cut): a `contentLocked` control whose whole content it holds then goes whole, and
   * it removes a paragraph mark only with its whole paragraph, so a range from inside a
   * paragraph keeps the first and last paragraphs apart.
   */
  deleteSelectionPlan(trackedAuthor?: string, removal?: boolean): RangeDeletionPlan;
  /**
   * Typing keeps an ending prompt when the range starts outside that prompt. `composesAsTyping`
   * says a composition there must commit through typing: past such a prompt, or at the start of
   * a field's result side, where the insert lands at the end of the first side instead.
   */
  typingSelectionPlan(options?: TypingPlanOptions): TypingSelectionPlan;
  deleteSelectionOps(): readonly TreeDocOp[];
  /** The plan for an explicit range of the active story; the selection does not move. */
  deleteRangePlan(range: SemanticSelection): {
    readonly ops: readonly TreeDocOp[];
    readonly replaceAt: SemanticPosition;
  };
  replacementOffset(from: SemanticPosition, to: SemanticPosition, trackedAuthor?: string): number;
}

/** What replaces the selection that a typing plan clears. */
export interface TypingPlanOptions {
  /** Clear every selected cell, not only the first one, and name where a paste fills each. */
  readonly everyCell?: boolean;
  /** The replacement is one line of text, which a suggestion can put in a prompt's control. */
  readonly text?: boolean;
  /** The replacement is a tab or a line break, which stays in the paragraph. */
  readonly inline?: boolean;
  /** Enter replaces the selection, but a `contentLocked` control in it refuses the edit. */
  readonly keepLocks?: boolean;
}

/** {@link SurfaceRangeEditOps.typingSelectionPlan}'s answer. */
export type TypingSelectionPlan = RangeDeletionPlan &
  BesidePlan & {
    /** The control the text belongs in, when the plan knows it (`content-control-prompt-landing.ts`). */
    readonly textOwnerId?: string;
    /** Where that text starts after the edit, when the strike moves it from `collapseTo`. */
    readonly landsAt?: number;
    /**
     * With `everyCell` over a cell rectangle: every selected cell, its place in the rectangle,
     * and where text that replaces its content goes once `ops` apply.
     */
    readonly cellLandings?: readonly CellLanding[];
  };

export function createSurfaceRangeEditOps(deps: SurfaceRangeEditDeps): SurfaceRangeEditOps {
  const { session } = deps;
  /**
   * Where an insert at a collapsed position belongs instead, or null: the start of a field's
   * result side moves to the end of the first side (`fieldCodeInsertLanding`).
   */
  const insertLanding = (position: SemanticPosition): SemanticPosition | null =>
    fieldCodeInsertLanding(
      deps.layout(),
      partOfNodeId(session, position.paragraphId) ?? session.part(),
      position
    );
  /**
   * The range a plan is built for in place of the selection, set only inside
   * {@link deleteRangePlan}. The selection itself never moves, so nothing is published.
   */
  let rangeOverride: SemanticSelection | null = null;
  /** Set while typing or paste plans its replacement of the selection. */
  let replacingText: RangeReplacement = false;
  const planSelection = (): SemanticSelection => rangeOverride ?? deps.selection();
  const planCells = (): CellSelection | null => (rangeOverride ? null : deps.cellSelection());
  /** Set only inside a typing plan over a rectangle: clear the first cell, not every cell. */
  let typingIntoCells = false;

  /** The current selection as a history mark — one paragraph or nothing. */
  function selectionMark(): { paragraphId: string; start: number; end: number } | null {
    return selectionMarkOf(deps.selection());
  }

  /** The selection in DOCUMENT order, whichever way the user dragged it. */
  function orderedRange(): { from: SemanticPosition; to: SemanticPosition } {
    // Queued typing lands first: every range consumer must see the selection
    // and layout the typed text produced — including a layout pass a commit
    // deferred under input pressure. (No-op mid-flush and when empty.)
    deps.flushPendingInputAndLayout();
    const selection = planSelection();
    // One paragraph is ordered by offset alone; skip the document-wide order walk.
    const order =
      selection.anchor.paragraphId === selection.head.paragraphId
        ? undefined
        : deps.paragraphOrder();
    return orderedRangeOf(deps.layout(), selection, order);
  }

  function orderedStart(): SemanticPosition {
    return orderedRange().from;
  }

  /** Model text of a paragraph, read back from the layout records. */
  function textOf(paragraphId: string): string {
    return paragraphTextFromLayout(deps.layout(), paragraphId);
  }

  /**
   * The inline content control whose content ends (Backspace) or starts (Delete) exactly
   * at the caret, in the ACTIVE story part. Consulted so the key takes the node as ONE
   * unit (pro-review-and-custom-nodes 4.6): deleting into a chip character-by-character
   * would either strip letters from a content-locked label — refused, a dead key — or
   * leave a half-deleted node whose tag still claims the full payload.
   */
  function inlineControlBeside(
    position: { readonly paragraphId: string; readonly offset: number },
    side: 'before' | 'after'
  ): InlineControlBesideCaret | null {
    const part = session.partFor(deps.storyScope()) ?? session.part();
    const paragraph = findNode(part, position.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') return null;
    const span =
      side === 'before'
        ? inlineControlEndingAt(paragraph, position.offset)
        : inlineControlStartingAt(paragraph, position.offset);
    if (!span) return null;
    // Only an ATOM goes as one unit: a content-locked chip (custom nodes), a checkbox glyph, a
    // picture. A text, date or list control is typed into, so the key at its edge takes one
    // character, and a control emptied that way shows its prompt again instead of
    // vanishing with its wrapper.
    const control = findContentControl(part, span.controlId);
    const summary = control ? contentControlPropertiesOf(control) : null;
    if (!summary) return null;
    const contentLocked = summary.lock === 'contentLocked' || summary.lock === 'sdtContentLocked';
    const atom = contentLocked || summary.type === 'checkbox' || summary.type === 'picture';
    if (!atom || !control) return null;
    // A control already proposed for deletion is struck text the key steps over, not a unit
    // to select again: selecting it would leave the caret where it was, press after press.
    // Only while tracking: an untracked press removes struck content outright, as it does text.
    let struck = false;
    const tracked = deps.trackedAuthorOrNone() !== undefined;
    for (
      let node = tracked ? parentNodeOf(part, control.id) : null;
      node;
      node = parentNodeOf(part, node.id)
    ) {
      if (node.kind === 'revisionDelete') struck = true;
      if (struck || node.kind === 'paragraph') break;
    }
    return { ...span, contentLocked, ...(struck ? { struck } : {}) };
  }

  function atomicControlDeletion(
    direction: 'backward' | 'forward',
    shown: (position: SemanticPosition) => SemanticPosition,
    reach?: number | 'cut'
  ): AtomicControlDeletion | null {
    // Queued typing lands first, so the caret and the layout are the ones the reader sees.
    deps.flushPendingInputAndLayout();
    if (deps.cellSelection()) return null;
    const prompt = promptDeletion(direction, shown, reach === 'cut' ? undefined : reach);
    if (prompt && prompt.kind !== 'plan') return prompt;
    const locked = selectedLockedControlDeletion();
    if (locked) return locked;
    if (reach !== undefined && reach !== 'cut') return null;
    const atomic = planAtomicControlDeletion({
      layout: deps.layout(),
      selection: deps.selection(),
      direction,
      shown,
      controlBeside: inlineControlBeside,
      tracked: deps.trackedAuthorOrNone() !== undefined,
    });
    // The range plan the prompt rule already read is the deletion: hand it on, not rebuilt.
    const plan = prompt?.plan;
    if (atomic || reach === 'cut' || !plan || plan.ops.length === 0) return atomic;
    return { kind: 'remove', ops: plan.ops, collapseTo: plan.collapseTo };
  }

  /**
   * A deletion key on a selection of exactly one locked inline control's content removes the
   * control (`w:lock`, CT_Lock, ECMA-376 §17.5.2.23): the editor shows that selection as the
   * control selected whole, which is where a first press next to the control leaves it. Null
   * for any other selection, and for a tracked deletion, which the store strikes whole.
   */
  function selectedLockedControlDeletion(): AtomicControlDeletion | null {
    if (deps.trackedAuthorOrNone() !== undefined) return null;
    const { anchor, head } = deps.selection();
    if (anchor.paragraphId !== head.paragraphId || anchor.offset === head.offset) return null;
    const [start, end] =
      anchor.offset < head.offset ? [anchor.offset, head.offset] : [head.offset, anchor.offset];
    const selected = (deps.layout().contentControls ?? []).some(
      (control) =>
        control.level === 'inline' &&
        (control.effectiveLock === 'contentLocked' ||
          control.effectiveLock === 'sdtContentLocked') &&
        control.range?.paragraphId === head.paragraphId &&
        control.range.start === start &&
        control.range.end === end
    );
    if (!selected) return null;
    const part = partOfNodeId(session, head.paragraphId) ?? session.part();
    const ops = coveredControlDeleteOps(
      part,
      { paragraphId: head.paragraphId, start, end },
      { lockedSelection: true }
    );
    return ops
      ? { kind: 'remove', ops, collapseTo: { paragraphId: head.paragraphId, offset: start } }
      : null;
  }

  /**
   * What the press does under the prompt rule (`surface-prompt-deletion.ts`), or a `plan`
   * result when the rule leaves the press alone. A range's plan travels with that result, so
   * the caller does not build it a second time.
   */
  function promptDeletion(
    direction: 'backward' | 'forward',
    shown: (position: SemanticPosition) => SemanticPosition,
    reach: number | undefined
  ): AtomicControlDeletion | { readonly kind: 'plan'; readonly plan?: PlannedDeletion } | null {
    const layout = deps.layout();
    if (!layout.contentControls?.some((control) => control.placeholder)) return null;
    const selection = deps.selection();
    const tracked = deps.trackedAuthorOrNone() !== undefined;
    // A pure read: `partOfNodeId`, never `partFor`, which would retain a story store.
    const part = partOfNodeId(session, selection.head.paragraphId) ?? session.part();
    // A press the rule refuses keeps the selection, as the press that cannot remove does.
    const unchanged = { kind: 'select', selection } as const;
    const ranged =
      selection.anchor.paragraphId !== selection.head.paragraphId ||
      selection.anchor.offset !== selection.head.offset;
    const selected = ranged ? promptSelected(part, selection) : null;
    if (selected) {
      const removal = removalOf(selected, tracked, direction);
      return removal ? { kind: 'remove', ...removal } : unchanged;
    }
    let plan: PlannedDeletion;
    if (ranged) {
      plan = deleteSelectionPlan(undefined, true);
    } else {
      // One character, or a word when `reach` names where the word ends.
      const caret = reach === undefined ? shown(selection.head) : selection.head;
      const far = reach ?? caret.offset + (direction === 'backward' ? -1 : 1);
      if (far < 0 || far === caret.offset || far > textOf(caret.paragraphId).length) return null;
      const [start, end] = far < caret.offset ? [far, caret.offset] : [caret.offset, far];
      const { paragraphId } = caret;
      plan = {
        ops: [{ op: 'deleteText', paragraphId, start, end }],
        collapseTo: { paragraphId, offset: start },
      };
    }
    const key = ranged || reach !== undefined ? undefined : direction;
    const press = keepPromptsWhole(part, plan, tracked, key);
    if (!press) return ranged ? { kind: 'plan', plan } : { kind: 'plan' };
    if (press.kind === 'refused') return unchanged;
    if (press.kind === 'plan') return { kind: 'remove', ...press.plan };
    return reachedPromptPress(press.prompt, direction, tracked, !!press.fromStart, removalOf);
  }

  /**
   * The ops a press removes a prompt's control with, or null. Under forms protection the
   * control is a field to fill, which no press removes, so the press keeps the selection rather
   * than reporting the store's refusal for an ordinary key.
   */
  function removalOf(
    prompt: Prompt,
    tracked: boolean,
    direction: 'backward' | 'forward'
  ): PlannedDeletion | null {
    if (formsProtectionEnabled(session.settingsRoot())) return null;
    return promptRemoval(prompt, tracked, direction);
  }

  /** The selection grown over every prompt it holds part of, or null; copy and cut read it. */
  function selectionOverPromptsNow(): SemanticSelection | null {
    deps.flushPendingInputAndLayout();
    if (deps.cellSelection()) return null;
    if (!deps.layout().contentControls?.some((control) => control.placeholder)) return null;
    const selection = deps.selection();
    const { from, to } = orderedRange();
    if (from.paragraphId === to.paragraphId && from.offset === to.offset) return null;
    const part = partOfNodeId(session, selection.head.paragraphId) ?? session.part();
    return selectionOverPrompts(part, selection, { from, to });
  }

  /** Whether the selection is exactly one prompt: a word deletion then leaves it as it is. */
  function promptIsSelected(): boolean {
    deps.flushPendingInputAndLayout();
    if (!deps.layout().contentControls?.some((control) => control.placeholder)) return false;
    const selection = deps.selection();
    const part = partOfNodeId(session, selection.head.paragraphId) ?? session.part();
    return promptSelected(part, selection) !== null;
  }

  /**
   * Whether this Enter ends the paragraph it leaves behind, so the follower style applies
   * to the one it starts.
   *
   * A REPLACING Enter has two positions, not one: the split point, and the end of the text
   * the same transaction deletes. Everything between them goes — including whole paragraphs,
   * which the plan joins into the first — so what survives after the break is whatever
   * followed the range's END. Select a heading's last word and press Enter, and the result is
   * a body paragraph; reading only the split point said "not at the end" and gave a
   * second heading.
   *
   * Declines outright for a SUGGESTED break and for a CELL RECTANGLE. A suggested break
   * proposes a `w:ins` mark on the head, and rejecting it merges the paragraphs back keeping
   * the SURVIVING tail's `w:pPr` — a tail in the follower style would demote the heading the
   * reviewer took the break back from. The format records a `w:pPrChange` for that case, and this
   * engine has no tracked paragraph-property write. A rectangle is not the range it stands
   * in for, so its ends do not describe what the plan deletes.
   */
  function splitEndsTheParagraph(position: SemanticPosition): boolean {
    if (deps.trackedAuthorOrNone() !== undefined || deps.cellSelection()) return false;
    const range = orderedRange();
    const collapsed =
      range.from.paragraphId === range.to.paragraphId && range.from.offset === range.to.offset;
    // A collapsed caret may have been relocated past struck text on its way into the plan,
    // so the split point is the plan's position rather than the selection's.
    return collapsed
      ? deps.atParagraphEnd(position.paragraphId, position.offset)
      : deps.atParagraphEnd(range.to.paragraphId, range.to.offset);
  }

  /**
   * The plan that removes the current selection, or an empty one when it is collapsed.
   *
   * `collapseTo` rather than `orderedStart()` is what every caller must address afterwards:
   * a plan that removes a table takes its cell paragraphs with it, so a range beginning in
   * one has no start left to insert at, and an op naming a paragraph the same transaction
   * deleted vetoes the whole transaction.
   */
  function deleteSelectionPlan(trackedAuthor?: string, removal = false): RangeDeletionPlan {
    if (!removal && !trackedAuthor && !rangeOverride && !planCells()) {
      const whole = deps.wholeReplacement?.();
      if (whole) return { ops: whole.ops, collapseTo: whole.collapseTo };
    }
    const author = trackedAuthor?.trim() || undefined;
    const writer = author ?? deps.trackedAuthorOrNone();
    const texts = writer || rangeOverride || planCells() ? null : deps.storeRangeTexts?.();
    if (!texts) deps.settleSelectionLayout?.(true);
    // Each replacement uses `replaceAt` to insert after a tracked deletion.
    // Automation can supply a different author and track a deletion in any mode.
    // Treat a blank author as absent.
    const planned = withEnclosedBookmarks(
      rangeDeletionPlan(writer, removal, texts ?? undefined),
      !author && deps.editingMode() !== 'suggest'
    );
    // A collapsed caret at the start of a field's result side inserts at the end of the first
    // side instead, so no lane splits inside the field codes.
    const landing = planned.ops.length === 0 ? insertLanding(planned.collapseTo) : null;
    const plan = landing ? { ...planned, collapseTo: landing } : planned;
    // A GETTER, so delete-only lanes — Backspace, Delete, proposeDeletion — never pay for a
    // landing they do not read. Replacing lanes read it once, before the ops apply, which is
    // the only window where the pre-edit layout it consults is the right oracle. The
    // rectangle is captured NOW, not read at getter time: `commit` nulls `cellSelection` at
    // its head, so a late read would answer for a selection the plan was not built from.
    const rectangle = planCells();
    let replaceLanding: SemanticPosition | null = null;
    return {
      ...plan,
      get replaceAt(): SemanticPosition {
        replaceLanding ??= replacementTarget(plan, author, rectangle);
        return replaceLanding;
      },
    };
  }

  const boundary = createTypingPromptBoundary(deps);

  function typingSelectionPlan(options?: TypingPlanOptions): TypingSelectionPlan {
    const tracked = deps.editingMode() === 'suggest';
    const range = planCells() ? null : orderedRange();
    const whole = range && rangeOverWholePrompt(session, range, tracked);
    if (!whole)
      return withStartOfBlockPrompt(session, rangeTypingPlan(options), tracked ? null : range);
    rangeOverride = whole;
    try {
      const plan = rangeTypingPlan(options);
      return { ...plan, replaceAt: plan.replaceAt ?? plan.collapseTo, composesAsTyping: true };
    } finally {
      rangeOverride = null;
    }
  }

  function rangeTypingPlan(options?: TypingPlanOptions): TypingSelectionPlan {
    const { from, to } = orderedRange();
    const author = options?.text ? deps.trackedAuthorOrNone() : undefined;
    if (options?.text && !planCells() && !boundary.promptBoundary()) {
      const plan = promptTextPlan(planSelection(), session, author, deps.insertOwner);
      if (plan) return plan;
    }
    // Typing and paste replace a `contentLocked` control whose whole content the selection
    // holds (`locked-control-replacement.ts`); other insertions keep the lock's refusal.
    const outer = replacingText;
    replacingText = options?.keepLocks ? 'keep-locks' : true;
    let plan: TypingSelectionPlan;
    try {
      plan = promptTypingPlan(options);
    } finally {
      replacingText = outer;
    }
    const rectangle = options?.everyCell ? planCells() : null;
    // Read NOW, from the layout before the ops apply: the landings name pre-edit offsets.
    if (rectangle) Object.assign(plan, { cellLandings: cellLandingsOf(rectangle) });
    const textOwnerId =
      options?.text && !planCells()
        ? author
          ? pendingValueOwner(planSelection(), session, author)
          : valueOwnerAfterPrompt(session, plan.ops, from, to)
        : undefined;
    // Text before the next control lands in the control that holds both; a named owner fills a prompt.
    const nextId = plan.nextPromptId ?? (author ? undefined : plan.nextControlId);
    const owner = nextId ? undefined : textOwnerId;
    if (owner) Object.assign(plan, { textOwnerId: owner, composesAsTyping: true });
    else if (!planCells() && !deps.trackedAuthorOrNone())
      withPriorPrompt(session, plan, from, to, options?.text === true);
    const { anchor, head } = deps.selection();
    const collapsed = anchor.paragraphId === head.paragraphId && anchor.offset === head.offset;
    const landed = collapsed && !planCells() && insertLanding(head) !== null;
    // Assigned, not spread: a spread would read the plan's lazy `replaceAt` getter.
    if (
      plan.outsidePromptId !== undefined ||
      plan.nextPromptId !== undefined ||
      plan.nextControlId !== undefined ||
      boundary.controlBoundary() !== undefined ||
      landed ||
      rangeComposesAsTyping(session, deps.layout(), deps.selection())
    )
      Object.assign(plan, { composesAsTyping: true });
    return plan;
  }

  function promptTypingPlan(options?: TypingPlanOptions): RangeDeletionPlan & BesidePlan {
    const { everyCell, text = false, inline = text } = options ?? {};
    const { from, to } = orderedRange();
    if (planCells() && !everyCell) {
      // Typed text replaces the FIRST selected cell only; the other cells keep their content.
      typingIntoCells = true;
      try {
        return deleteSelectionPlan();
      } finally {
        typingIntoCells = false;
      }
    }
    if (planCells()) return deleteSelectionPlan();
    const outsidePromptId = boundary.promptBoundary();
    if (outsidePromptId) return { ...deleteSelectionPlan(), outsidePromptId };
    const part = partOfNodeId(session, to.paragraphId) ?? session.part();
    const prompt = promptsIn(part, to.paragraphId).find(
      (item) => to.offset > item.start && to.offset < item.end
    );
    const insertion = { author: deps.trackedAuthorOrNone(), text, inline };
    if (!prompt) {
      return withNextControl(session, deleteSelectionPlan(), from, to, insertion);
    }
    if (prompt.contentLocked || prompt.struck) return deleteSelectionPlan();
    if (from.paragraphId === to.paragraphId && from.offset >= prompt.start) {
      return deleteSelectionPlan();
    }
    // Keep the prompt outside the replacement and retain that side for later keystrokes.
    const outer = rangeOverride;
    const edge = { ...to, offset: prompt.start };
    rangeOverride = { anchor: from, head: edge };
    try {
      return withCutPrompt(session, deleteSelectionPlan(), from, edge, prompt, insertion);
    } finally {
      rangeOverride = outer;
    }
  }

  /**
   * An untracked deletion across paragraphs takes the bookmarks it encloses with it, the way a
   * deletion inside one paragraph does (`tree-op-bookmark-edits.ts`). A tracked one keeps them.
   */
  function withEnclosedBookmarks(plan: RangeDeletionPlan, untracked: boolean): RangeDeletionPlan {
    if (!untracked || plan.ops.length === 0 || planCells()) return plan;
    const { from, to } = orderedRange();
    if (from.paragraphId === to.paragraphId) return plan;
    // A pure ancestry read: `partOfNodeId`, never `partFor`, which would retain a story store.
    const part = partOfNodeId(session, from.paragraphId) ?? session.part();
    const drops = enclosedBookmarkDeletionsByIndex(
      part,
      from,
      to,
      indexPositions(deps.paragraphOrder())
    );
    return drops.length === 0 ? plan : { ...plan, ops: [...drops, ...plan.ops] };
  }

  function rangeDeletionPlan(
    trackedAuthor = deps.trackedAuthorOrNone(),
    removal = false,
    texts?: ReadonlyMap<string, string>
  ): RangeDeletionPlan {
    // Every edit op builds its plan from here first, so this is where queued
    // typing must land: a plan computed against the pre-buffer selection would
    // edit beside text the user has already typed. The plan reads `currentLayout`
    // as its text oracle, so a deferred layout pass lands with it. (No-op
    // mid-flush.)
    deps.flushPendingInputAndLayout();
    const rectangle = planCells();
    // A RECTANGLE is not the range it stands in for. Rows one and two of column one, read as
    // a range, run through every cell between them — so deleting through the range empties
    // cells the drag never covered, which is the exact failure the rectangle exists to
    // prevent. Clear the selected cells instead (`cell-rectangle-clear.ts`): every cell for
    // Delete, only the first one for typing. The cells are emptied and never merged.
    if (rectangle) {
      const cells = typingIntoCells
        ? firstCellOf(deps.layout(), rectangle.cellIds)
        : rectangle.cellIds;
      const partOf = (id: string) => partOfNodeId(session, id) ?? session.part();
      const ops = cellRectangleClearOps(deps.layout(), partOf, cells, !trackedAuthor);
      const first = typingIntoCells ? directParagraphsInCells(deps.layout(), cells)[0] : undefined;
      return { ops, collapseTo: first ? { paragraphId: first, offset: 0 } : orderedStart() };
    }
    const selection = planSelection();
    if (
      !(removal && selection.head.offset === 0) && // The leaders of a paragraph with no text go.
      selection.anchor.paragraphId === selection.head.paragraphId &&
      selection.anchor.offset === selection.head.offset
    ) {
      // The caret may rest anywhere in struck text, but new content must
      // never land INSIDE the `w:del`, so an insert aimed at an interior offset relocates
      // past the deletion. The store enforces the same rule; adjusting here as well lands
      // the post-edit caret beside the typed text instead of back among the struck words.
      return { ops: [], collapseTo: positionPastDeletion(deps.layout(), selection.head) };
    }
    const { from, to } = orderedRange();
    return planRangeDeletion(
      deps.layout(),
      session.partFor(deps.storyScope()) ?? session.part(),
      from,
      to,
      deps.paragraphOrder(),
      deps.revisionView(),
      trackedAuthor,
      texts,
      removal,
      !removal && replacingText
    );
  }

  function deleteSelectionOps(): readonly TreeDocOp[] {
    return deleteSelectionPlan().ops;
  }

  /**
   * {@link deleteSelectionPlan} for an explicit range of the active story, with the landing
   * resolved now. The selection stays where the reader left it: a host replacing a found match
   * must not move the caret or scroll the page.
   */
  function deleteRangePlan(range: SemanticSelection): {
    readonly ops: readonly TreeDocOp[];
    readonly replaceAt: SemanticPosition;
  } {
    const outer = rangeOverride;
    rangeOverride = range;
    try {
      const plan = deleteSelectionPlan();
      // Read INSIDE the override: the getter orders the range it lands after.
      return { ops: plan.ops, replaceAt: plan.replaceAt ?? plan.collapseTo };
    } finally {
      rangeOverride = outer;
    }
  }

  /**
   * Where a replacement for `[from, to)` belongs, once the tracked strike has had its say.
   *
   * The struck characters STAY, so the new text goes after them — minus whatever of the range
   * was the acting author's own pending insertion, which leaves the paragraph entirely.
   * Identity in editing mode, where the range simply goes. Every lane that replaces a range
   * has to ask: `type()` was fixed first, and the paste, the IME readback and the note
   * reference each landed in front of the words they were replacing until they asked it too.
   */
  function replacementOffset(
    from: SemanticPosition,
    to: SemanticPosition,
    trackedAuthor?: string
  ): number {
    // `trackedAuthor` marks a deletion that is tracked regardless of the editing mode — the
    // automation lane's — so the after-the-strike rule applies under that author instead.
    const tracked = trackedAuthor !== undefined || deps.editingMode() === 'suggest';
    if (!tracked || from.paragraphId !== to.paragraphId) return from.offset;
    // NOTHING TO REPLACE, nothing to land after. A zero-width range strikes no words, and
    // mapping it out of a deletion it merely touches carried a scripted insert past struck
    // text the operation never named — further than the same text inserted at that point.
    if (to.offset <= from.offset) return from.offset;
    // A range end INSIDE a pre-existing deletion aims the insert at the interior of that
    // `w:del`: the store relocates it past the deletion, and the caret math has to hear about
    // it or the next keystroke lands before the previous one. That mapping, the adjacency
    // question and the strike's end all come from the paragraph's OWN tree — one rule, the
    // store's, so the surface cannot predict a landing the store will not use.
    const author = (trackedAuthor ?? deps.author())?.trim();
    if (!author) return positionPastDeletion(deps.layout(), to).offset;
    const part = partOfNodeId(session, to.paragraphId) ?? session.part();
    const paragraph = findNode(part, to.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') {
      return positionPastDeletion(deps.layout(), to).offset;
    }
    return trackedReplacementLanding(paragraph, from.offset, to.offset, author, deps.trackedDate());
  }

  /**
   * Where text that replaces each selected cell's content goes. Direct editing clears each
   * cell to one paragraph, so the text goes at its start. Suggesting keeps the struck text, so
   * the text goes after it, as typing over the rectangle does in the first cell.
   */
  function cellLandingsOf(rectangle: CellSelection): CellLanding[] {
    // The same test as the clear ops: an untracked clear joins each cell into one paragraph.
    const tracked = deps.trackedAuthorOrNone() !== undefined;
    return cellSelectionGrid(deps.layout(), rectangle).flatMap((place) => {
      if (tracked) {
        const landing = trackedCellLanding(place.cellId, undefined);
        return landing ? [{ ...place, landing }] : [];
      }
      const direct = directParagraphsInCells(deps.layout(), [place.cellId]);
      const first = direct[0] ?? paragraphsInCells(deps.layout(), [place.cellId])[0];
      return first === undefined ? [] : [{ ...place, landing: { paragraphId: first, offset: 0 } }];
    });
  }

  /**
   * Where a tracked replacement lands in one cell of a rectangle: past the struck text of the
   * cell's last paragraph that keeps a word. Null when the cell holds no paragraph.
   */
  function trackedCellLanding(
    cellId: string,
    trackedAuthor: string | undefined
  ): SemanticPosition | null {
    // The cell's OWN paragraphs: the recursive walk drifted the landing into a nested
    // table whenever one sat past the cell's last direct paragraph. A cell with no
    // direct paragraph at all (schema-edge) falls back to whatever it does hold.
    const direct = directParagraphsInCells(deps.layout(), [cellId]);
    const cellParagraphs = direct.length > 0 ? direct : paragraphsInCells(deps.layout(), [cellId]);
    if (cellParagraphs.length === 0) return null;
    const offsets = new Map<string, number>();
    const landingOffset = (id: string): number => {
      let value = offsets.get(id);
      if (value === undefined) {
        value = replacementOffset(
          { paragraphId: id, offset: 0 },
          { paragraphId: id, offset: textOf(id).length },
          trackedAuthor
        );
        offsets.set(id, value);
      }
      return value;
    };
    // Whether at least one non-whitespace character SURVIVES the plan's strike: the
    // LAYOUT text — the same visibility oracle every offset here reads, so an image's
    // object character and a painted field result count as content — minus the ranges
    // this author's own pending insertion retracts. Judging the raw text let a
    // paragraph whose words were all pending insertion win over a worded one, and no
    // length arithmetic can tell a surviving word from retracted whitespace.
    const author = (trackedAuthor ?? deps.author())?.trim();
    const survivesWorded = (id: string): boolean => {
      const text = textOf(id);
      // No author: nothing retracts, the same bail the retraction helpers take.
      if (!author) return /\S/.test(text);
      // A pure ancestry read: `partOfNodeId`, never `partFor`, which would permanently
      // retain a story store for what is only a lookup.
      const node = findNode(partOfNodeId(session, id) ?? session.part(), id);
      if (!node || node.kind !== 'paragraph') return /\S/.test(text);
      let surviving = '';
      let cursor = 0;
      for (const range of retractedRangesOf(node, 0, text.length, author)) {
        surviving += text.slice(cursor, Math.max(cursor, range.start));
        cursor = Math.max(cursor, range.end);
      }
      surviving += text.slice(cursor);
      return /\S/.test(surviving);
    };
    // ADJACENT to the struck words, so the pane can fold strike and insert into one
    // card: the last paragraph whose SURVIVING text is more than whitespace. A trailing
    // empty or spacer paragraph — or one holding only this author's own pending
    // insertion, which the plan retracts — would strand the replacement a line below
    // the strike. When no paragraph qualifies, RELAX rather than jump to the blind
    // last: whitespace-only content still beats an empty paragraph as a neighbour, and
    // only a cell with nothing surviving at all keeps its last paragraph. The linear
    // branch below needs none of this: a spanning range proposes its marks away, so
    // accepting the merge restores adjacency — a rectangle never merges anything.
    let landing: string | null = null;
    for (let index = cellParagraphs.length - 1; index >= 0; index -= 1) {
      const id = cellParagraphs[index]!;
      if (!survivesWorded(id)) continue;
      landing = id;
      break;
    }
    if (landing === null) {
      for (let index = cellParagraphs.length - 1; index >= 0; index -= 1) {
        const id = cellParagraphs[index]!;
        if (landingOffset(id) === 0) continue;
        landing = id;
        break;
      }
    }
    landing ??= cellParagraphs[cellParagraphs.length - 1]!;
    return { paragraphId: landing, offset: landingOffset(landing) };
  }

  /**
   * Where a replacement for the current selection lands, as a full position.
   *
   * In editing mode the range simply goes and `collapseTo` is the spot. In suggesting the
   * struck characters STAY, so the replacement belongs after them — past the range END,
   * minus whatever of the range was this author's own pending insertion, which leaves. A
   * range spanning paragraph marks keeps every paragraph (the marks become merge
   * proposals), so the end lives in the LAST paragraph, after its struck head.
   *
   * Falling back to the range START for a spanning selection put the insert on the front
   * edge of the fresh `w:del`, where the store relocates it past the deletion — but the
   * caret math never heard about the relocation, so the caret came to rest INSIDE the
   * struck words, and the next keystroke relocated to the same spot, landing BEFORE the
   * previous one: a typed replacement came out reversed, parked after the first struck
   * paragraph instead of the last.
   */
  function replacementTarget(
    plan: RangeDeletionPlan,
    trackedAuthor: string | undefined,
    rectangle: CellSelection | null
  ): SemanticPosition {
    const start = plan.collapseTo;
    if (trackedAuthor === undefined && deps.editingMode() !== 'suggest') return start;
    if (rectangle) {
      // A RECTANGLE strikes every selected cell in place and hands the
      // replacement to the FIRST cell — after that cell's struck content, like every other
      // tracked replacement. Nothing merges, so the landing is simply the first cell's last
      // paragraph, past its struck text. Landing at `collapseTo` (offset 0 of the first
      // paragraph) aimed the insert at the front edge of the fresh `w:del`, where the store
      // relocates it past the strike — a relocation the caret math never heard about, so
      // typed characters came out reversed: the linear-range misplacement all over again.
      //
      // The first cell with a paragraph, not blindly `cellIds[0]`: a vertical merge split
      // across pages can re-open as a placed cell with no blocks at all, and a landing that
      // silently fell back to `collapseTo` would be the front-of-strike misplacement again.
      for (const cellId of rectangle.cellIds) {
        const landing = trackedCellLanding(cellId, trackedAuthor);
        if (landing) return landing;
      }
      return start;
    }
    const { from, to } = orderedRange();
    // Collapsed: `collapseTo` already sits past any deletion the caret rested in.
    if (from.paragraphId === to.paragraphId && from.offset === to.offset) return start;
    if (from.paragraphId === to.paragraphId) {
      return { paragraphId: to.paragraphId, offset: replacementOffset(from, to, trackedAuthor) };
    }
    // A fully covered table is REMOVED, or its rows are, so a last paragraph INSIDE one does not
    // survive the edit — an insert naming a removed one would veto the whole edit. The
    // replacement then belongs after the struck TAIL of the surviving start paragraph, the
    // last struck text still standing. Falling back to `collapseTo` itself aimed the insert
    // at the front edge of that fresh strike, where the store relocates it — the reversed
    // caret misplacement again, this time only for ranges ending inside a removed block. A
    // removed block elsewhere in the range leaves the last paragraph standing, so only its
    // own ancestry decides.
    const removedBlocks = removedBlockIds(plan.ops);
    // A pure ancestry read: `partOfNodeId`, not `partFor`, which would retain a story store.
    const part = partOfNodeId(session, to.paragraphId) ?? session.part();
    let removed = removedBlocks.size > 0 ? parentNodeOf(part, to.paragraphId) : null;
    while (removed && !removedBlocks.has(removed.id)) removed = parentNodeOf(part, removed.id);
    if (removed) {
      const endOfStart = {
        paragraphId: start.paragraphId,
        offset: textOf(start.paragraphId).length,
      };
      return {
        paragraphId: start.paragraphId,
        offset: replacementOffset(start, endOfStart, trackedAuthor),
      };
    }
    // A planned join whose mark is this author's OWN pending insertion REALLY joins — the
    // break retracts and the second paragraph leaves the tree (`tree-op-apply.ts`), so an
    // insert naming it would veto the whole transaction: typing over a selection spanning
    // your own pending Enter did nothing at all. Walk back to the paragraph that survives
    // as the merged host, and count each folded member's struck length into its offsets.
    // The merged mark is always the SECOND paragraph's (`withSectionMarkOf`), so each
    // member's ORIGINAL mark decides whether the member after it folds in.
    const author = (trackedAuthor ?? deps.author())?.trim();
    if (!author) return start;
    const joinedSecondIds = new Set(
      plan.ops.flatMap((op) => (op.op === 'joinParagraphs' ? [op.secondId] : []))
    );
    // The body order carries its index (`paragraphIndexIn`), so a tracked replacement near the
    // end of a long document finds both w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) without a scan.
    const order = deps.paragraphOrder();
    const fromIndex = paragraphIndexIn(order, from.paragraphId);
    const toIndex = paragraphIndexIn(order, to.paragraphId);
    if (fromIndex === -1 || toIndex === -1) return start;
    const markRetracts = (paragraphId: string): boolean => {
      const node = findNode(part, paragraphId);
      return node?.kind === 'paragraph' && retractsOwnParagraphMark(node, author);
    };
    let hostIndex = toIndex;
    while (
      hostIndex > fromIndex &&
      joinedSecondIds.has(order[hostIndex]!) &&
      markRetracts(order[hostIndex - 1]!)
    ) {
      hostIndex -= 1;
    }
    let offset = 0;
    for (let index = hostIndex; index <= toIndex; index += 1) {
      const id = order[index]!;
      const coveredFrom = {
        paragraphId: id,
        offset: id === from.paragraphId ? from.offset : 0,
      };
      const coveredTo =
        id === to.paragraphId
          ? positionPastDeletion(deps.layout(), to)
          : { paragraphId: id, offset: textOf(id).length };
      if (index === hostIndex) offset += coveredFrom.offset;
      const covered = findNode(part, id);
      const retracted =
        covered?.kind === 'paragraph'
          ? retractedLengthOf(covered, coveredFrom.offset, coveredTo.offset, author)
          : 0;
      offset += coveredTo.offset - coveredFrom.offset - retracted;
    }
    return { paragraphId: order[hostIndex]!, offset };
  }

  return {
    selectionMark,
    orderedRange,
    orderedStart,
    textOf,
    inlineControlBeside,
    atomicControlDeletion,
    selectionOverPrompts: selectionOverPromptsNow,
    promptIsSelected,
    splitEndsTheParagraph,
    deleteSelectionPlan,
    typingSelectionPlan,
    ...boundary,
    deleteSelectionOps,
    deleteRangePlan,
    replacementOffset,
  };
}
