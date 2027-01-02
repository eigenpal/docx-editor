import { copyTextReader } from './surface-copy-text.ts';
import { fragmentToPaste } from '../store/store/clipboard-own-fragment.ts';
import { promptsIn } from './surface-prompt-deletion.ts';
import type { FragmentRows } from './clipboard-fragment-codec.ts';
import { chartCopyFlavours, pasteCopiedChart } from './surface-chart-clipboard.ts';
import { chartClipboardToken } from './chart-clipboard.ts';
import {
  DRAWING_CLIPBOARD_SIZE_REASON,
  drawingCopyFlavours,
  floatingDrawingEndingAt,
  isDrawingCopyHtml,
  isDrawingOfAnotherPage,
  DRAWING_PASTE_VIEWING_REASON,
  DRAWING_PASTE_CELLS_REASON,
  DRAWING_PASTE_FAILED_REASON,
  TEXT_BOX_PASTE_REASON,
  TEXT_BOX_PICTURE_PASTE_REASON,
} from './surface-drawing-clipboard.ts';
import { promptCaretPlace } from './prompt-caret-place.ts';
import { emptiedAfterPromptOwner, promptTakingText } from './content-control-prompt-landing.ts';
import {
  besideControl,
  controlBeside,
  outsideControlOf,
  type BesidePlan,
} from './typing-prompt-boundary.ts';
import type { InlineInsertionBias } from '../store/store/text-edit-op-types.ts';
import { partOfNodeId } from './surface-scope.ts';
import { FIELD_CODE_PASTE_NOTICE, fieldCodePasteRefusal } from './hidden-mark-joins.ts';
import type { DrawingPasteTarget } from './drawing-paste-target.ts';
// Copy, cut and paste for the paginated surface (paginated-surface seam).
//
// Thin glue, on purpose. The flavour payload lives in `clipboard-copy-payload.ts`, the
// fidelity ladder in `clipboard-paste-router.ts`, and control-character normalization in
// `clipboard-plain-text.ts`. What is left here is what needs the mount closure: which range
// a paste replaces, where the replacement lands once a tracked strike has had its say, and
// the ONE commit each gesture becomes.
//
// The force-plain arm lives here too, with the paste that consumes it. It is a deadline, not
// a flag: when no paste follows the chord — a denied clipboard, a focus loss — a stale arm
// must not silently downgrade a LATER ordinary Cmd+V.
//
// Mutable mount state arrives as a getter and is read at the ORIGINAL read point, never
// hoisted: `orderedRange()` and `flushPendingInputAndLayout()` both republish the layout, so
// a `layout()` lifted above one would hand the caller the pre-flush revision.

// The VIEW, not the concrete binding session: `paginated-surface.ts` is the only file in
// this lane allowed to name that one (`store/__tests__/prosemirror-isolation.test.ts`).
import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { HistoryGroup, StoryScope, TreeDocOp } from '@docx-editor.dev/core/store';
import {
  paragraphsInCells,
  type CellSelection,
  type SemanticLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import {
  buildCopyFlavours,
  createRangeCopyBuilder,
  DEFERRED_COPY_PARAGRAPHS,
  cellBlockCoverage,
  type CopyFlavours,
} from './clipboard-copy-payload.ts';
import { routePaste, UNTRACKABLE_PASTE_REASON } from './clipboard-paste-router.ts';
import { leadingControlAt, leadingEdgePasteOps } from './clipboard-leading-edge-paste.ts';
import type { createTypedDirectionOps } from './surface-typed-direction.ts';
import {
  insertableText,
  paragraphSplitOffsets,
  PARAGRAPH_BREAK_IN_TEXT,
  plainTextFromHtml,
} from './clipboard-plain-text.ts';
import { refreshedCellSelection } from '../layout/semantic-cell-selection.ts';
import { paragraphIndexIn } from '../layout/document-order.ts';
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { FragmentPasteEnd } from '../store/store/tree-package-fragment.ts';
import { clampTextFormPaste } from './text-form-field-paste.ts';
import {
  caretRowsTarget,
  rowsOfCellCopy,
  selectedRowsPasteTarget,
  type SelectedRowsTarget,
} from './cell-selection-rows.ts';
import {
  cellRectanglePasteOps,
  fragmentCellLayout,
  fragmentHasDrawing,
  pastedTextColumns,
  pastedTextGrid,
} from './cell-rectangle-paste.ts';
import type { CellLanding } from './surface-range-edit.ts';
import { wordPasteLanding } from './clipboard-word-spacing.ts';
import { asPasteOfCut, isWordPaste, pastedCutOf } from './clipboard-cut-link.ts';
import {
  collapsedAt,
  fragmentCoverageOf,
  type RangeDeletionPlan,
} from './surface-selection-ops.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';

/** A history mark: one paragraph and an offset range within it. */
type HistoryMark = { paragraphId: string; start: number; end: number };

export interface SurfaceClipboardDeps {
  /** The selection grown over the prompts it holds part of, or null when it holds none. */
  selectionOverPrompts(): SemanticSelection | null;
  setSelection(selection: SemanticSelection): void;
  session: TreeDocxSessionView;
  textFormFieldId?(): string | null;
  /** The control that owns text inserted at the caret, as `type()` names it. */
  insertOwner?(): string | undefined;
  typingSelectionPlan?(options?: {
    readonly everyCell?: boolean;
    readonly text?: boolean;
  }): RangeDeletionPlan &
    BesidePlan & {
      readonly textOwnerId?: string;
      readonly landsAt?: number;
      readonly cellLandings?: readonly CellLanding[];
    };
  retainPromptBoundary?(controlId?: string): void;
  controlBoundary?(): string | undefined;
  inTextBox?(): boolean;
  paragraphIds?(): readonly string[];
  layout(): SemanticLayout;
  cellSelection(): CellSelection | null;
  editingMode(): SurfaceEditingMode;
  storyScope(): StoryScope;
  paragraphOrder(): readonly string[];
  /** The collaboration actor, or undefined when no session is attached. */
  actorId(): string | undefined;
  /**
   * The collaboration write gate the typing lane asks: the refusal code, or null when the
   * gate admits — always null with no session attached, so the non-collaborative paste
   * path stays exactly as it was.
   */
  collaborationGate(ops: readonly TreeDocOp[], scope: StoryScope): string | null;
  /** Monotonic clock for the force-plain deadline. */
  now(): number;
  flushPendingInputAndLayout(): void;
  /** Range-edit lane: the selection in document order. */
  orderedRange(): { from: SemanticPosition; to: SemanticPosition };
  /** Model endpoints suffice for plain text. The plan settles any missing lines it needs. */
  openingCopy?(): Parameters<typeof buildCopyFlavours>[0] | null;
  pendingPaste?(text: string, html: string | null, replay: () => void): boolean;
  restoreWholeCut?(text: string, html: string | null): boolean | null;
  localStyles?(text: string, html: string, bytes: Uint8Array): void;
  replacementRange?(): { from: SemanticPosition; to: SemanticPosition };
  /** Range-edit lane: the current selection as a history mark. */
  selectionMark(): HistoryMark | null;
  /** Range-edit lane: what removing the selection takes, and where a replacement lands. */
  deleteSelectionPlan(): RangeDeletionPlan;
  /**
   * The ops of a replacement in one paragraph, with the insertion first where that puts the
   * text in the first replaced character's run (`surface-replacement-order.ts`).
   */
  orderReplacement?(
    paragraphId: string,
    ops: readonly TreeDocOp[],
    edgeBias?: InlineInsertionBias
  ): readonly TreeDocOp[];
  /** The armed caret format, as ops over the pre-split offsets, consumed by this insert. */
  consumePendingFormatOps(
    paragraphId: string,
    offset: number,
    length: number,
    replacing?: { readonly start: number; readonly end: number },
    /** The edit, when it replaces the selection: the text takes the first replaced face. */
    planned?: readonly TreeDocOp[]
  ): TreeDocOp[];
  /** Apply with the armed format, and — if the store refuses the pair — without it. */
  withoutPendingOnRejection(
    withFormat: readonly TreeDocOp[],
    withoutFormat: readonly TreeDocOp[],
    mark: HistoryMark | null,
    redoMark?: HistoryMark
  ): TreeApplyResult;
  caretMark(position: { paragraphId: string; offset: number }): HistoryMark;
  /** The review display mode; the Original view copies the text before the changes. */
  revisionDisplayMode?(): string;
  /**
   * Suggesting mode with an author: who and when a rich paste is proposed by. Undefined
   * otherwise, which keeps the rich lane to edit mode.
   */
  suggestion?(): { readonly author: string; readonly date: string } | undefined;
  /** The selection-clearing ops, attributed the way typing attributes them. */
  trackedOps?(ops: readonly TreeDocOp[], date?: string): TreeDocOp[];
  /** Tell the host a tracked change landed, as every other tracked lane does. */
  trackedChangeLanded?(): void;
  /**
   * The history group of the commit in flight. The package lanes (fragment and chart paste)
   * write past `applyOps`, so they stamp it on their own transaction; read inside `commit`.
   */
  historyGroup(): HistoryGroup | undefined;
  commit(
    run: () => TreeApplyResult | boolean,
    selectionAfter?: () => SemanticSelection | null,
    options?: { readonly refusalKeepsCells?: boolean }
  ): void;
  /**
   * The selected drawing, when an object selection holds one, and the shape inside it that is
   * selected rather than the drawing itself.
   */
  selectedDrawing?(): {
    readonly drawingNodeId: string;
    readonly ownerPartName: string;
    readonly memberNodeId?: string | null;
  } | null;
  /** Install a cell rectangle as the selection. */
  setCellSelection?(next: CellSelection): void;
  /** Select a pasted drawing and bring it into view. */
  selectPastedDrawing?(drawingNodeId: string, paragraphId: string): void;
  /** Where a paste payload goes while a drawing is selected (`pasteTargetOf`); html null for plain. */
  drawingPasteTarget?(
    text: string,
    html: string | null,
    drawingCopy: boolean
  ): DrawingPasteTarget | null;
  /** Enter the selected drawing's text box and select its text; false when it cannot. */
  selectTextBoxForPaste?(drawingNodeId: string): boolean;
  /** Leave the text box a paste entered, and select its drawing again. */
  leaveTextBoxForPaste?(drawingNodeId: string, paragraphId: string): void;
  /**
   * Put a collapsed caret at the point a paste beside a selected drawing goes, or select the
   * `length` positions from it that a paste replaces. Returns a function that selects that
   * drawing again, for a paste that then lands nothing.
   */
  placeCaretForPaste?(paragraphId: string, offset: number, length?: number): (() => void) | null;
}

export interface SurfaceClipboardOps {
  /** Insert text, turning newlines into real paragraph splits rather than literal characters. */
  insertPlainText(text: string): void;
  /**
   * `type()` for text with a paragraph break: {@link insertPlainText}, where right-to-left
   * letters also take `w:rtl` as typed text does. Run text (`w:t`, CT_Text, ECMA-376 Part 1
   * §17.3.3.31) holds no paragraph mark, so each break starts a paragraph (`w:p`, §17.3.1.22).
   * Returns false, and does nothing, for text without a paragraph break.
   */
  typeParagraphs(text: string): boolean;
  /**
   * Every clipboard flavour for the current selection — see clipboard-copy-payload.ts. With
   * `deferHtml`, a large selection answers its HTML later (`CopyFlavours.pendingHtml`).
   */
  copyFlavoursNow(
    deferHtml?: () => Promise<void>,
    options?: { readonly requireFullFragment?: boolean; readonly fragmentOnly?: boolean }
  ): CopyFlavours;
  /** The paste router entry — fidelity order with continuous degrade to plain. */
  pasteRichNow(text: string, html: string | null): boolean;
  /** Arm Cmd+Shift+V: the next paste inside the deadline routes plain. */
  armForcePlainPaste(): void;
}

const FORCE_PLAIN_PASTE_WINDOW_MS = 2000;

/**
 * The format writes of typed text: `formatOps` with the direction its first letter asks for
 * (`surface-typed-direction.ts`). Only typed text takes it; a paste keeps the run direction.
 */
type TypedDirectionOps = ReturnType<typeof createTypedDirectionOps>;

export function createSurfaceClipboardOps(
  deps: SurfaceClipboardDeps,
  typedDirectionOps?: TypedDirectionOps
): SurfaceClipboardOps {
  const { session } = deps;
  const copyRange = createRangeCopyBuilder();

  /**
   * Armed by Cmd+Shift+V; the next paste routes plain. Deadline-bound: when no paste
   * event follows the chord (denied clipboard, focus loss), a stale arm must not silently
   * downgrade a LATER ordinary Cmd+V.
   */
  let forcePlainPasteArmedAt: number | null = null;
  /** Set when a rich paste refused at field codes, so the plain fallback can say so. */
  let pasteKeptOnlyText = false;
  /** The plain text flavour of the paste the router runs, for the cell grid check. */
  let routedPlainText = '';
  /** The cut that the paste the router runs pastes, or null (`clipboard-cut-link.ts`). */
  let pastingCut: string | null = null;
  let pastingWholeWords = false;

  const refuse = (reason: string): void =>
    deps.commit(
      () => ({ committed: false, rejected: true, opCount: 0, reason }) as TreeApplyResult,
      undefined,
      { refusalKeepsCells: true }
    );

  /**
   * Move the selection to where a paste goes while a drawing is selected: before its anchor
   * run, or over the text of its text box. False when the paste refuses; the reason is
   * published. After a move, a function that undoes it for a paste that lands nothing: it
   * leaves the text box, and selects the drawing again. Null when the selection did not move,
   * which includes no drawing selected.
   */
  function placeDrawingPaste(
    text: string,
    html: string | null,
    drawingCopy: boolean
  ): false | (() => void) | null {
    const target = deps.drawingPasteTarget?.(text, html, drawingCopy) ?? null;
    if (!target) return null;
    if (target.kind === 'anchor') {
      // The point before the drawing's anchor run, which the caret need not be at: a press on
      // the right half of an inline drawing leaves the caret after it.
      const { from } = deps.orderedRange();
      if (from.paragraphId === target.paragraphId && from.offset === target.offset) return null;
      return deps.placeCaretForPaste?.(target.paragraphId, target.offset) ?? null;
    }
    // The inline drawing as a one-position text range, which the paste replaces. A plain
    // payload that holds nothing insertable lands nothing, so the drawing stays.
    if (target.kind === 'replace') {
      if (!html && !drawingCopy && insertableText(text) === '') return null;
      return deps.placeCaretForPaste?.(target.paragraphId, target.offset, 1) ?? null;
    }
    if (target.kind === 'refused') {
      refuse(target.reason);
      return false;
    }
    const anchorParagraphId = deps.orderedRange().from.paragraphId;
    if (!deps.selectTextBoxForPaste?.(target.drawingNodeId)) {
      refuse(TEXT_BOX_PASTE_REASON);
      return false;
    }
    return () => deps.leaveTextBoxForPaste?.(target.drawingNodeId, anchorParagraphId);
  }

  /**
   * Insert text, turning newlines into real paragraph splits rather than literal characters.
   * `typed` text also takes the direction its first letter asks for, as `type()` gives it.
   */
  function insertPlainText(text: string, typed = false): void {
    // Normalized first: a Windows clipboard carries CRLF, a page break arrives as a form
    // feed, and either one left in run text is a control character the store refuses —
    // which vetoes the whole transaction and makes the paste do nothing at all.
    const normalized = insertableText(text);
    // Typed text over cells lands in the first cell, as a keystroke does; a paste fills the grid.
    if (deps.cellSelection() && !typed) {
      pasteIntoCells(normalized);
      return;
    }
    const range = deps.replacementRange?.() ?? deps.orderedRange();
    const lines = clampTextFormPaste(
      session,
      range.from,
      range.to,
      normalized,
      deps.textFormFieldId?.() ?? null
    ).split('\n');

    // A newline in pasted plain text is a new paragraph (`w:p`), never a character in run
    // text. One commit per line would lay out the document once per pasted paragraph, so the
    // whole paste is one op list: one insert of the joined text, and one `splitParagraphMany`
    // that cuts the paragraph at every newline offset in a single pass.
    const oneLine = lines.length === 1 && lines[0]!.length > 0;
    const content = oneLine ? 'text' : 'paragraphs';
    const plan: ReturnType<NonNullable<SurfaceClipboardDeps['typingSelectionPlan']>> =
      deps.typingSelectionPlan?.({ everyCell: !typed, text: oneLine }) ??
      deps.deleteSelectionPlan();
    // WHERE THE REPLACEMENT GOES, the same question `type()` answers: in suggesting mode a
    // deletion keeps the characters it strikes, so the replacement belongs AFTER them.
    const planned = plan.replaceAt ?? plan.collapseTo;
    const joined = lines.join('');
    const ops: TreeDocOp[] = [...plan.ops];
    // The caret's own control owns a one-line paste, as it owns a keystroke: at a text
    // control's trailing edge the store's default lands the text beside the control. A
    // multi-line paste stays beside it: the paragraph split would cut the control in two.
    const atCaret = !plan.outsidePromptId && plan.ops.length === 0;
    const inside = oneLine
      ? (plan.textOwnerId ?? (atCaret ? deps.insertOwner?.() : undefined))
      : deps.cellSelection() || deps.editingMode() === 'suggest'
        ? undefined
        : emptiedAfterPromptOwner({ anchor: range.from, head: range.to }, plan.ops, session);
    // Pasted text stays before a control that the caret is before and outside, as typed text does.
    const outside = deps.controlBoundary?.();
    const inPrompt = atCaret && !outside && deps.editingMode() !== 'suggest';
    const place = promptCaretPlace(session, planned, inPrompt, content, inside);
    const target = place.position;
    const landsAt = plan.landsAt ?? place.landsAt;
    const insertion = besideControl(
      session,
      {
        op: 'insertText',
        paragraphId: target.paragraphId,
        offset: target.offset,
        text: joined,
        ...(inside === undefined ? {} : { inside }),
        ...(place.bias ? { bias: place.bias } : {}),
      },
      outsideControlOf(plan),
      outside
    );
    // Pasted text that replaces a range goes into the first replaced character's run.
    const replacement =
      plan.ops.length > 0 && joined.length > 0
        ? (deps.orderReplacement?.(target.paragraphId, [...plan.ops, insertion], plan.edgeBias) ??
          null)
        : null;
    if (replacement) ops.splice(0, ops.length, ...replacement);
    // Plain text pasted at a caret takes the armed typing format, like typed text — a plain
    // paste is formatted as if it had been typed. Written over the PRE-SPLIT offsets, so
    // the op runs before `splitParagraphMany` cuts the paragraph up.
    // Over a selection, it takes the first replaced character's run properties instead.
    const pendingOps = deps.consumePendingFormatOps(
      target.paragraphId,
      landsAt,
      joined.length,
      undefined,
      replacement ??
        (plan.ops.length > 0 && joined.length > 0 ? [...plan.ops, insertion] : undefined)
    );
    // Typed text with right-to-left letters writes `w:rtl` over the pre-split offsets too.
    const formatOps =
      typed && joined.length > 0
        ? (typedDirectionOps?.(target, landsAt + joined.length, joined, pendingOps) ?? pendingOps)
        : pendingOps;
    if (replacement) ops.push(...formatOps);
    else if (joined.length > 0) ops.push(insertion, ...formatOps);
    const boundaries = paragraphSplitOffsets(lines, target.offset);
    if (boundaries.length > 0) {
      ops.push({ op: 'splitParagraphMany', paragraphId: target.paragraphId, offsets: boundaries });
    }
    // At a text control's leading edge, the joined insert would join the control and the
    // splits would cut it: write the lines around the control instead, with the armed format.
    const leading =
      boundaries.length > 0 && plan.ops.length === 0 && !plan.outsidePromptId && !outside
        ? leadingControlAt(partOfNodeId(session, target.paragraphId) ?? session.part(), target)
        : null;
    if (leading) {
      ops.splice(
        0,
        ops.length,
        ...leadingEdgePasteOps(target, lines, formatOps, deps.insertOwner?.(), place.bias)
      );
    }
    if (ops.length === 0) return;

    // Only a line break adds paragraphs (`w:p`, CT_P, ECMA-376 Part 1, 17.3.1.22). One line
    // stays in the target paragraph, so it needs no list of the story.
    const before =
      boundaries.length > 0
        ? new Set(deps.paragraphIds?.() ?? session.paragraphIdsIn(deps.storyScope()))
        : null;
    const lastLine = lines[lines.length - 1]!;
    // A paste that stays in ONE paragraph knows exactly where it ends, so redo can put the
    // caret there. A multi-line paste mints its paragraphs inside the transaction, so the
    // landing id does not exist yet and the mark stays undefined — redo then falls back to
    // the clamp, which is where this lane started.
    const redoMark =
      boundaries.length === 0
        ? deps.caretMark({
            paragraphId: target.paragraphId,
            offset: landsAt + lastLine.length,
          })
        : undefined;
    const withoutFormat = ops.filter((op) => !formatOps.includes(op));
    deps.commit(
      () => deps.withoutPendingOnRejection(ops, withoutFormat, deps.selectionMark(), redoMark),
      () => {
        const landed = (paragraphId: string, offset: number) => {
          deps.retainPromptBoundary?.(controlBeside(session, plan, inside, paragraphId, offset));
          return collapsedAt({ paragraphId, offset });
        };
        if (!before) return landed(target.paragraphId, landsAt + lastLine.length);
        // The caret lands at the end of the pasted text: in the LAST minted paragraph, right
        // after the final line. Scoped story ids are in document order, so the last unfamiliar
        // id is the tail that carries the final line and whatever followed the caret.
        const minted = (deps.paragraphIds?.() ?? session.paragraphIdsIn(deps.storyScope())).filter(
          (id) => !before.has(id)
        );
        const landing = minted[minted.length - 1];
        return landing ? landed(landing, lastLine.length) : null;
      }
    );
  }

  /**
   * Plain text over a cell rectangle: every selected cell is cleared and takes its part of the
   * text grid (`cell-rectangle-paste.ts`). One commit, so one undo step restores every cell.
   */
  function pasteIntoCells(normalized: string): void {
    if (normalized.length === 0) return;
    const plan = deps.typingSelectionPlan?.({ everyCell: true });
    if (!plan?.cellLandings) return;
    const filled = cellRectanglePasteOps(pastedTextGrid(normalized), plan.cellLandings);
    const ops: TreeDocOp[] = [...plan.ops, ...filled.ops];
    if (ops.length === 0) return;
    deps.commit(
      () => deps.withoutPendingOnRejection(ops, ops, deps.selectionMark(), undefined),
      () => (filled.caret ? collapsedAt(filled.caret) : null)
    );
  }

  /** The part that holds `paragraphId`: the document, a header or footer, or the notes. */
  function storyPartOf(paragraphId: string | undefined): OoxmlPart {
    if (deps.storyScope().kind === 'body') return session.part();
    return partOfNodeId(session, paragraphId) ?? session.part();
  }

  /** Every clipboard flavour for the current selection — see clipboard-copy-payload.ts. */
  function copyFlavoursNow(
    deferHtml?: () => Promise<void>,
    options?: { readonly requireFullFragment?: boolean; readonly fragmentOnly?: boolean }
  ): CopyFlavours {
    // Copy and cut hold the whole prompt the selection holds part of.
    const grown = deps.selectionOverPrompts();
    if (grown) deps.setSelection(grown);
    deps.flushPendingInputAndLayout();
    const rectangle = deps.cellSelection();
    const opening = !rectangle && deps.openingCopy?.();
    if (opening) return copyRange({ ...opening, deferHtml, ...options });
    // One selected chart copies whole, through the in-memory chart clipboard.
    const chartCopy = chartCopyFlavours(deps);
    if (chartCopy) return chartCopy;
    // Any other selected drawing copies whole as a one-drawing fragment.
    const drawingCopy = drawingCopyFlavours(deps);
    if (drawingCopy) return drawingCopy;
    const range = deps.orderedRange();
    const order = deps.paragraphOrder();
    // The body order carries its index. A range across paragraphs indexes another story's
    // order in `selectedTextIn` below, so these bounds share that one index.
    const selected = rectangle
      ? paragraphsInCells(deps.layout(), rectangle.cellIds)
      : order.slice(
          paragraphIndexIn(order, range.from.paragraphId),
          paragraphIndexIn(order, range.to.paragraphId) + 1
        );
    const copyScope = deps.storyScope();
    const reader = copyTextReader(deps.layout(), deps.revisionDisplayMode?.() !== 'original');
    if (rectangle) {
      const text = reader.cells(rectangle);
      // The cells travel as a table of their own, with the table, row, and cell properties, as
      // a copied row does.
      const part = storyPartOf(selected[0]);
      const coverage =
        selected.length > 0 ? cellBlockCoverage(part.name, rectangle, selected) : null;
      return buildCopyFlavours({
        text,
        cellRectangle: coverage === null,
        coverage,
        pkg: coverage ? session.currentPackage() : null,
        rows: rowsOfCellCopy(part, rectangle),
        ...(deferHtml ? { deferHtml } : {}),
      });
    }
    const { from, to } = range;
    const textPart = storyPartOf(from.paragraphId);
    const text = reader.range(
      textPart,
      from,
      to,
      order,
      copyScope.kind === 'body' &&
        selected.length >= DEFERRED_COPY_PARAGRAPHS &&
        selected.length * 2 >= order.length
    );
    const collapsed = from.paragraphId === to.paragraphId && from.offset === to.offset;
    if (collapsed) return { text, html: null };
    const coverage = fragmentCoverageOf(
      deps.layout(),
      textPart,
      from,
      to,
      order,
      deps.editingMode() === 'suggest'
    );
    return copyRange({
      text,
      cellRectangle: false,
      coverage,
      pkg: session.currentPackage(),
      deferHtml,
      ...options,
    });
  }

  /**
   * Land a fragment package at the selection, ONE commit: the selection-clearing ops plus
   * the resource merge plus `insertFragment`, promoted to a package undo unit in the
   * session. A refusal permits the next flavour, except where the lane says why it stopped.
   */
  function pasteFragmentBytes(
    bytes: Uint8Array,
    lastMarkCovered: boolean,
    fragmentRows?: FragmentRows,
    ownCopy = false
  ): boolean | 'refused' {
    const suggestion = deps.editingMode() === 'suggest' ? deps.suggestion?.() : undefined;
    if (deps.editingMode() !== 'edit' && suggestion === undefined) return false;
    const scope = deps.storyScope();
    // Copied whole rows at a caret in a table cell go above the caret's row, and the caret
    // stays. Text selected in that row counts as the caret: the rows go above, and the text
    // stays. A refusal stops the paste: the rows do not land as a nested table instead.
    if ((fragmentRows === 'rows' || fragmentRows === 'row-cells') && !deps.cellSelection()) {
      deps.flushPendingInputAndLayout();
      const { from, to } = deps.orderedRange();
      const start = caretRowsTarget(storyPartOf(from.paragraphId), from.paragraphId);
      const end =
        to.paragraphId === from.paragraphId
          ? start
          : caretRowsTarget(storyPartOf(to.paragraphId), to.paragraphId);
      const sameRow =
        typeof start === 'object' && typeof end === 'object' && start?.rowId === end?.rowId;
      const refusedRows = typeof start === 'string' && typeof end === 'string';
      const rows = sameRow || refusedRows ? start : null;
      if (typeof rows === 'string') {
        refuse(rows);
        return 'refused';
      }
      const atCaret = rows
        ? pasteTableOverRows(bytes, rows, suggestion, ownCopy, from)
        : 'not-a-table';
      if (atCaret !== 'not-a-table') return atCaret;
    }
    // Rows (`w:tr`, `CT_Row`, ECMA-376 Part 1 §17.4.78) pasted over rows selected as rows
    // (`CellSelection.selectedAsRows`) land above them (`pasteTableOverRows`). The copy must
    // carry its row ends: rows copied from a row selection (`rows`), or a table copied with
    // text or from another application (no `rows`). Everything else fills the cells in the
    // cell lane below, cell by cell, and each target cell keeps its `w:tcPr` (§17.4.69):
    // cells copied without row ends, any paste over cells selected by a drag, and paragraphs.
    const selectedCells = deps.cellSelection();
    const cellLayout = selectedCells ? fragmentCellLayout(bytes) : null;
    if (
      selectedCells?.selectedAsRows === true &&
      (fragmentRows === 'rows' || fragmentRows === undefined) &&
      cellLayout?.shape !== 'paragraphs'
    ) {
      deps.flushPendingInputAndLayout();
      const part = storyPartOf(paragraphsInCells(deps.layout(), selectedCells.cellIds)[0]);
      const target = selectedRowsPasteTarget(part, selectedCells);
      // Select Row and Select Table request an insertion. A cell fill would
      // overwrite the original rows and truncate a taller clipboard table.
      if (typeof target === 'string' && (fragmentRows === 'rows' || cellLayout?.hasTable)) {
        refuse(target);
        return 'refused';
      }
      const rows = typeof target === 'string' ? null : target;
      const overRows = rows ? pasteTableOverRows(bytes, rows, suggestion, ownCopy) : 'not-a-table';
      // A refusal must reach the router unchanged. Returning false would
      // retry the same rows as HTML without their charts or tracked moves.
      if (overRows !== 'not-a-table') return overRows;
      // The attempt committed nothing, but a commit clears the rectangle: put it back.
      if (rows) deps.setCellSelection?.(selectedCells);
    }
    deps.flushPendingInputAndLayout();
    // Over a cell rectangle every selected cell is cleared and takes its row's paragraph as
    // runs (`FragmentPasteInput.cells`), as plain text fills the cells line by line. A table
    // with a plain grid fills cell by cell, with each source cell's formatting.
    const rectangle = deps.cellSelection();
    const shape = rectangle ? (cellLayout?.shape ?? null) : null;
    // A w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) has no text
    // equivalent. Refuse an unsupported fill before HTML drops the drawing.
    const noFill = (): false | 'refused' => {
      if (!cellLayout?.hasDrawing) return false;
      refuse(DRAWING_PASTE_CELLS_REASON);
      return 'refused';
    };
    if (rectangle && !shape) return noFill();
    // HTML white space can turn the tabs of the copied text into spaces. When the plain text
    // is a tab grid and the pasted paragraphs hold no tab, the plain text fills the cells.
    // This editor's own copy keeps its tabs, and a tab inside a field splits nothing.
    if (
      !ownCopy &&
      rectangle &&
      cellLayout?.shape === 'paragraphs' &&
      cellLayout.columns === 1 &&
      pastedTextColumns(insertableText(routedPlainText)) > 1
    ) {
      return false;
    }
    const plan: RangeDeletionPlan &
      BesidePlan & {
        readonly cellLandings?: readonly CellLanding[];
      } = rectangle
      ? (deps.typingSelectionPlan?.({ everyCell: true }) ?? deps.deleteSelectionPlan())
      : (deps.typingSelectionPlan?.() ?? deps.deleteSelectionPlan());
    const cells = rectangle
      ? plan.cellLandings?.map((cell) => ({ ...cell.landing, row: cell.row, column: cell.column }))
      : undefined;
    if (rectangle && (cells === undefined || cells.length === 0)) return noFill();
    // Suggesting: the selection is struck, not removed, and the paste is one proposal.
    const priorOps = suggestion
      ? (deps.trackedOps?.(plan.ops, suggestion.date) ?? plan.ops)
      : plan.ops;
    const target = cells?.[0] ?? plan.replaceAt ?? plan.collapseTo;
    const typed = suggestion || cells ? undefined : deps.typingSelectionPlan?.({ text: true });
    const promptId = typed && promptTakingText(session, typed, deps.insertOwner);
    const spaceWords =
      pastingWholeWords &&
      ownCopy &&
      !suggestion &&
      !cells &&
      !lastMarkCovered &&
      priorOps.length === 0;
    let landed = false;
    let incompatible = false;
    let end: FragmentPasteEnd | undefined;
    deps.commit(
      () => {
        // The readiness gate the typing lane asks. A fragment paste reaches the store
        // through `applyFragmentPaste`, past `applyOps`, so without this a disconnected
        // replica landed a rich paste locally and never replicated it. The selection-
        // clearing plan is the op-shaped half of the write, so it is what the gate sees.
        const fieldCode = fieldCodePasteRefusal((id) => partOfNodeId(session, id), target);
        pasteKeptOnlyText ||= fieldCode !== null;
        const collaborationRefusal = deps.collaborationGate(priorOps, scope) ?? fieldCode;
        if (collaborationRefusal) {
          return {
            committed: false,
            rejected: true,
            opCount: 0,
            reason: collaborationRefusal,
          } as TreeApplyResult;
        }
        const actorId = deps.actorId();
        const historyGroup = deps.historyGroup();
        // Only the fragment the cut embedded is that cut's content. A suggested paste moves
        // nothing: the cut text shows struck through until a reviewer accepts the deletion.
        const result = asPasteOfCut(ownCopy && !suggestion ? pastingCut : null, () =>
          session.applyFragmentPaste(scope, {
            paragraphId: target.paragraphId,
            offset: target.offset,
            fragmentBytes: bytes,
            lastMarkCovered,
            ...(spaceWords ? { landing: (part: OoxmlPart) => wordPasteLanding(part, target) } : {}),
            priorOps: priorOps as unknown as TreeDocOp[],
            ...(promptId ? { promptId } : {}),
            ...(actorId !== undefined ? { actorId } : {}),
            ...(suggestion ? { revision: suggestion } : {}),
            ...(historyGroup !== undefined ? { historyGroup } : {}),
            ...(cells ? { cells } : {}),
          })
        );
        // Keep an unsupported suggestion atomic. A retry as HTML or text
        // could succeed after dropping the field, move or drawing.
        const untrackable = !result.ok && result.detail === 'fragment-untrackable';
        incompatible =
          untrackable || (!result.ok && result.detail === 'fragment-merge:unsupported-content');
        if (incompatible)
          return {
            committed: false,
            rejected: true,
            opCount: 0,
            reason: untrackable
              ? UNTRACKABLE_PASTE_REASON
              : deps.inTextBox?.()
                ? TEXT_BOX_PICTURE_PASTE_REASON
                : DRAWING_PASTE_FAILED_REASON,
          } as TreeApplyResult;
        landed = result.ok;
        if (result.ok) end = result.end;
        if (landed && suggestion) deps.trackedChangeLanded?.();
        return {
          committed: result.ok,
          rejected: !result.ok,
          opCount: result.ok ? 1 : 0,
          ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
        } as unknown as TreeApplyResult;
      },
      () => {
        const at = end ?? target;
        deps.retainPromptBoundary?.(
          controlBeside(session, plan, undefined, at.paragraphId, at.offset)
        );
        if (plan.outsidePromptId) {
          const part = storyPartOf(target.paragraphId);
          for (
            let node = parentNodeOf(part, plan.outsidePromptId);
            node;
            node = parentNodeOf(part, node.id)
          ) {
            if (node.kind !== 'paragraph') continue;
            const prompt = promptsIn(part, node.id).find(
              (entry) => entry.control.id === plan.outsidePromptId
            );
            if (prompt) return collapsedAt({ paragraphId: node.id, offset: prompt.start });
            break;
          }
        }
        // Over cells the caret goes to the start of the first cell's text, as plain text does.
        if (cells) return collapsedAt({ paragraphId: target.paragraphId, offset: target.offset });
        // The caret lands at the END of the pasted content, as the plain lane does.
        // The landing paragraph is created inside the transaction, so the store reports it.
        return collapsedAt(at);
      },
      { refusalKeepsCells: !!suggestion || cellLayout?.hasDrawing === true }
    );
    if (incompatible || (!landed && cellLayout?.hasDrawing)) return 'refused';
    // The HTML projection can keep the text while dropping w:drawing
    // (CT_Drawing, ECMA-376 Part 1 §17.3.3.9). Only check on failure.
    if (!landed && ownCopy && !selectedCells && fragmentHasDrawing(bytes)) {
      refuse(DRAWING_PASTE_FAILED_REASON);
      return 'refused';
    }
    // A table pasted over cells leaves the rectangle selected, so it can be formatted, copied,
    // or pasted over again at once.
    if (landed && rectangle && shape === 'table') {
      deps.flushPendingInputAndLayout();
      const refreshed = refreshedCellSelection(deps.layout(), rectangle);
      if (refreshed) deps.setCellSelection?.(refreshed);
    }
    // A paste that landed exactly one floating drawing selects it, so the copy is ready to move.
    if (
      landed &&
      !cells &&
      end &&
      end.paragraphId === target.paragraphId &&
      end.offset === target.offset + 1
    ) {
      const drawingNodeId = floatingDrawingEndingAt(
        storyPartOf(end.paragraphId),
        end.paragraphId,
        end.offset
      );
      if (drawingNodeId) deps.selectPastedDrawing?.(drawingNodeId, end.paragraphId);
    }
    return landed;
  }

  /**
   * A table pasted over whole selected rows: its rows go above the first selected row, in the
   * same table (`pasteTableRows`), and the selected rows keep their content. The caret goes to
   * `caret`, or else to the start of the first selected row. A fragment that is not a table
   * refuses, and the paste goes on to the cell lanes.
   */
  function pasteTableOverRows(
    bytes: Uint8Array,
    rows: SelectedRowsTarget,
    suggestion: ReturnType<NonNullable<SurfaceClipboardDeps['suggestion']>> | undefined,
    ownCopy: boolean,
    caret: SemanticPosition = { paragraphId: rows.caretParagraphId, offset: 0 }
  ): true | 'refused' | 'not-a-table' {
    const scope = deps.storyScope();
    let landed = false;
    let notTable = false;
    deps.commit(
      () => {
        // The readiness gate the other lanes ask, with the op the paste lands: an update held
        // back for this table makes the paste wait instead of failing after the commit.
        const gated: TreeDocOp = {
          op: 'pasteTableRows',
          tableId: rows.tableId,
          rowId: rows.rowId,
          blocks: [],
        };
        const refusal = deps.collaborationGate([gated], scope);
        if (refusal) {
          return {
            committed: false,
            rejected: true,
            opCount: 0,
            reason: refusal,
          } as TreeApplyResult;
        }
        const actorId = deps.actorId();
        const historyGroup = deps.historyGroup();
        // Rows pasted from the session's last cut are a move of the cut rows, as any other
        // paste of that cut is (`clipboard-cut-link.ts`): a peer's typing in them follows.
        const result = asPasteOfCut(ownCopy && !suggestion ? pastingCut : null, () =>
          session.applyFragmentPaste(scope, {
            paragraphId: caret.paragraphId,
            offset: caret.offset,
            fragmentBytes: bytes,
            lastMarkCovered: false,
            tableRows: { tableId: rows.tableId, rowId: rows.rowId },
            ...(actorId !== undefined ? { actorId } : {}),
            ...(suggestion ? { revision: suggestion } : {}),
            ...(historyGroup !== undefined ? { historyGroup } : {}),
          })
        );
        landed = result.ok;
        if (landed && suggestion) deps.trackedChangeLanded?.();
        // A fragment that is not a table goes on to the next lane without a published refusal.
        if (!result.ok && result.detail === 'fragment-not-a-table') {
          notTable = true;
          return { committed: false, rejected: false, opCount: 0 } as unknown as TreeApplyResult;
        }
        return {
          committed: result.ok,
          rejected: !result.ok,
          opCount: result.ok ? 1 : 0,
          ...(result.ok
            ? {}
            : {
                reason:
                  result.detail === 'fragment-untrackable'
                    ? UNTRACKABLE_PASTE_REASON
                    : (result.detail ?? result.reason),
              }),
        } as unknown as TreeApplyResult;
      },
      () => collapsedAt(caret),
      { refusalKeepsCells: true }
    );
    if (landed) return true;
    return notTable ? 'not-a-table' : 'refused';
  }

  /** The paste router entry — fidelity order with continuous degrade to plain. */
  function pasteRichNow(text: string, html: string | null): boolean {
    const forcePlain =
      forcePlainPasteArmedAt !== null &&
      deps.now() - forcePlainPasteArmedAt < FORCE_PLAIN_PASTE_WINDOW_MS;
    forcePlainPasteArmedAt = null;
    const chartCopy = !forcePlain && chartClipboardToken(html) !== null;
    const drawingCopy = !forcePlain && isDrawingCopyHtml(html);
    if (drawingCopy && deps.editingMode() === 'view') {
      refuse(DRAWING_PASTE_VIEWING_REASON);
      return false;
    }
    if (drawingCopy && isDrawingOfAnotherPage(html)) {
      refuse(DRAWING_CLIPBOARD_SIZE_REASON);
      return false;
    }
    // While a drawing is selected the paste goes before its anchor run or into its text box.
    // Resolve the target once. A chart fragment still represents a drawing when the
    // local token expires. Treating its label as text would overwrite a selected box.
    const placed = placeDrawingPaste(text, forcePlain ? null : html, drawingCopy || chartCopy);
    if (placed === false) return false;
    if (chartCopy) {
      const chart = pasteCopiedChart(deps, html);
      if (chart !== null) {
        if (!chart && placed) placed();
        return chart;
      }
    }
    const revision = deps.session.packageRevision();
    // Keep the visible text as a fallback for HTML-only payloads.
    const typed =
      placed && !forcePlain && html && text.trim() === '' ? plainTextFromHtml(html) || text : text;
    const landed = routeRichPaste(typed, html, forcePlain);
    // A paste into a text box that lands nothing leaves the box, so the next key does not
    // replace the text the paste selected, and reports that it landed nothing: the store's
    // refusal, such as a locked content control, stays the published reason.
    if (placed && deps.session.packageRevision() === revision) {
      placed();
      return false;
    }
    return landed;
  }

  function routeRichPaste(text: string, html: string | null, forcePlain: boolean): boolean {
    const inBody = !deps.inTextBox?.() && deps.storyScope().kind === 'body';
    if (
      inBody &&
      deps.pendingPaste?.(text, forcePlain ? null : html, () =>
        routeRichPaste(text, html, forcePlain)
      )
    )
      return true;
    pasteKeptOnlyText = false;
    routedPlainText = text;
    const restored =
      !forcePlain && inBody && !deps.cellSelection() ? deps.restoreWholeCut?.(text, html) : null;
    if (restored != null) return restored;
    // A paste of this session's last cut moves the cut content (`clipboard-cut-link.ts`).
    pastingCut = forcePlain ? null : pastedCutOf(session, html);
    pastingWholeWords = !forcePlain && isWordPaste(session, html);
    const lane = routePaste(
      {
        richLaneOpen:
          deps.editingMode() === 'edit' ||
          (deps.editingMode() === 'suggest' && deps.suggestion?.() !== undefined),
        pasteFragment: (fragmentBytes, lastMarkCovered, rows, ownCopy) => {
          const bytes = ownCopy ? fragmentToPaste(fragmentBytes) : fragmentBytes;
          if (ownCopy && html && inBody && deps.editingMode() === 'edit')
            deps.localStyles?.(text, html, bytes);
          return pasteFragmentBytes(bytes, lastMarkCovered, rows, ownCopy);
        },
        insertPlainText,
      },
      { html, text, forcePlain }
    );
    // A rich paste that would split field codes landed as plain text: an informational
    // rejection tells the host that the formatting and paragraphs were dropped.
    if (pasteKeptOnlyText && lane !== 'none') refuse(FIELD_CODE_PASTE_NOTICE);
    return lane !== 'none';
  }

  return {
    insertPlainText: (text: string) => insertPlainText(text),
    typeParagraphs: (text: string) => {
      if (!PARAGRAPH_BREAK_IN_TEXT.test(text)) return false;
      insertPlainText(text, true);
      return true;
    },
    copyFlavoursNow,
    pasteRichNow,
    armForcePlainPaste: () => {
      forcePlainPasteArmedAt = deps.now();
    },
  };
}
