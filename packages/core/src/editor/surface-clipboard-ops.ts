import { bodyCopyText } from '../layout/field-copy-text.ts';
import { canDeferFragmentPreparation } from '../store/store/clipboard-object-policy.ts';
import { promptsIn } from './surface-prompt-deletion.ts';
import { equationPlainText } from './surface-equations.ts';
import {
  CHART_CLIPBOARD_REASON,
  fragmentRefusalOf,
  selectionContainsClipboardChart,
  selectionContainsClipboardObject,
} from './clipboard-object-selection.ts';
import { fragmentFromHtml, type FragmentRows } from './clipboard-fragment-codec.ts';
import { chartCopyFlavours, pasteCopiedChart } from './surface-chart-clipboard.ts';
import { chartClipboardToken } from './chart-clipboard.ts';
import {
  DRAWING_CLIPBOARD_STORY_REASON,
  DRAWING_PASTE_CELLS_REASON,
  drawingCopyFlavours,
  floatingDrawingEndingAt,
  isDrawingCopyHtml,
  DRAWING_PASTE_VIEWING_REASON,
  TEXT_BOX_PASTE_REASON,
} from './surface-drawing-clipboard.ts';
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
  cellSelectionText,
  paragraphsInCells,
  type CellSelection,
  type SemanticLayout,
  type SemanticPosition,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import {
  buildCopyFlavours,
  DEFERRED_COPY_PARAGRAPHS,
  cellBlockCoverage,
  type CopyFlavours,
} from './clipboard-copy-payload.ts';
import { routePaste } from './clipboard-paste-router.ts';
import { leadingControlAt, leadingEdgePasteOps } from './clipboard-leading-edge-paste.ts';
import type { createTypedDirectionOps } from './surface-typed-direction.ts';
import {
  insertableText,
  paragraphSplitOffsets,
  PARAGRAPH_BREAK_IN_TEXT,
  plainTextFromHtml,
} from './clipboard-plain-text.ts';
import {
  paragraphTextMarkingOptionalHyphens,
  withoutOptionalHyphens,
} from '../layout/optional-hyphen-copy-text.ts';
import { fieldResultSpeller, REMOVED_COPY_UNIT, copiedText } from '../layout/field-copy-text.ts';
import { paragraphMarkDeleted } from '../layout/revision-visibility.ts';
import { refreshedCellSelection } from '../layout/semantic-cell-selection.ts';
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { FragmentPasteEnd } from '../store/store/tree-package-fragment.ts';
import { clampTextFormPaste } from './text-form-field-paste.ts';
import {
  caretRowsTarget,
  ROWS_IN_CONTROL_REASON,
  rowsOfCellCopy,
  selectedRowsTarget,
  type SelectedRowsTarget,
} from './cell-selection-rows.ts';
import {
  cellRectanglePasteOps,
  fragmentCellLayout,
  pastedTextColumns,
  pastedTextGrid,
} from './cell-rectangle-paste.ts';
import type { CellLanding } from './surface-range-edit.ts';
import { wordPasteLanding } from './clipboard-word-spacing.ts';
import { asPasteOfCut, isWordPaste, pastedCutOf } from './clipboard-cut-link.ts';
import {
  collapsedAt,
  fragmentCoverageOf,
  selectedTextIn,
  type RangeDeletionPlan,
} from './surface-selection-ops.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';

/** A history mark: one paragraph and an offset range within it. */
type HistoryMark = { paragraphId: string; start: number; end: number };

/** What this lane borrows from the mount closure. Mutable state arrives as a getter. */

/** Whether the paragraph's own mark is a pending deletion: plain text joins it to the next. */
function markDeletedIn(part: OoxmlPart, paragraphId: string): boolean {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || !paragraphMarkDeleted(paragraph)) return false;
  // Only a paragraph that follows in the same container takes the joined text. A deleted
  // mark before a table or at the end of a cell joins nothing, so the break stays.
  const siblings = parentNodeOf(part, paragraphId)?.children ?? [];
  const next = siblings[siblings.findIndex((child) => child.id === paragraphId) + 1];
  return next?.kind === 'paragraph';
}

export interface SurfaceClipboardDeps {
  /** The selection grown over the prompts it holds part of, or null when it holds none. */
  selectionOverPrompts(): SemanticSelection | null;
  setSelection(selection: SemanticSelection): void;
  session: TreeDocxSessionView;
  textFormFieldId?(): string | null;
  /** The control that owns text inserted at the caret, as `type()` names it. */
  insertOwner?(): string | undefined;
  typingSelectionPlan?(options?: { readonly everyCell?: boolean }): RangeDeletionPlan & {
    readonly outsidePromptId?: string;
    readonly cellLandings?: readonly CellLanding[];
  };
  retainPromptBoundary?(controlId?: string): void;
  richPasteAllowed?(): boolean;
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
  replacementRange?(): { from: SemanticPosition; to: SemanticPosition };
  /** Range-edit lane: the current selection as a history mark. */
  selectionMark(): HistoryMark | null;
  /** Range-edit lane: what removing the selection takes, and where a replacement lands. */
  deleteSelectionPlan(): RangeDeletionPlan;
  /**
   * The ops of a replacement in one paragraph, with the insertion first where that puts the
   * text in the first replaced character's run (`surface-replacement-order.ts`).
   */
  orderReplacement?(paragraphId: string, ops: readonly TreeDocOp[]): readonly TreeDocOp[];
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
    selectionAfter?: () => SemanticSelection | null
  ): void;
  /**
   * The selected drawing, when an object selection holds one, and whether a shape inside it is
   * selected rather than the drawing itself.
   */
  selectedDrawing?(): {
    readonly drawingNodeId: string;
    readonly ownerPartName: string;
    readonly groupMemberSelected?: boolean;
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
      () => ({ committed: false, rejected: true, opCount: 0, reason }) as TreeApplyResult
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

    // A newline in pasted plain text is a paragraph boundary — a new `w:p`, never a
    // character in run text. Committing once per line laid out and repainted the whole
    // document per pasted paragraph, so a four-page paste cost two hundred layouts of a
    // growing document: quadratic in document size, and the reason paste lagged long
    // before typing did. The whole paste is one op list instead: the joined text lands in
    // the caret's paragraph with a single insert, and one `splitParagraphMany` cuts that
    // paragraph at every newline offset in a single pass — one rebuild of the body's child
    // sequence, however many paragraphs the clipboard carried.
    const plan: RangeDeletionPlan & { readonly outsidePromptId?: string } =
      deps.typingSelectionPlan?.(typed ? undefined : { everyCell: true }) ??
      deps.deleteSelectionPlan();
    // WHERE THE REPLACEMENT GOES, the same question `type()` answers: in suggesting mode a
    // deletion keeps the characters it strikes, so the replacement belongs AFTER them.
    // Pasting at the range start put the new text in front of the struck words and left
    // the caret inside it, so the next keystroke landed mid-word.
    const target = plan.replaceAt ?? plan.collapseTo;
    const joined = lines.join('');
    const ops: TreeDocOp[] = [...plan.ops];
    // The caret's own control owns a one-line paste, as it owns a keystroke: at a text
    // control's trailing edge the store's default lands the text beside the control. A
    // multi-line paste stays beside it: the paragraph split would cut the control in two.
    const inside =
      joined.length > 0 && !plan.outsidePromptId && plan.ops.length === 0 && lines.length === 1
        ? deps.insertOwner?.()
        : undefined;
    const insertion: TreeDocOp = {
      op: 'insertText',
      paragraphId: target.paragraphId,
      offset: target.offset,
      text: joined,
      ...(inside === undefined ? {} : { inside }),
      ...(plan.outsidePromptId ? { bias: 'left' as const } : {}),
    };
    // Pasted text that replaces a range goes into the first replaced character's run.
    const replacement =
      plan.ops.length > 0 && joined.length > 0
        ? (deps.orderReplacement?.(target.paragraphId, [...plan.ops, insertion]) ?? null)
        : null;
    if (replacement) ops.splice(0, ops.length, ...replacement);
    // Plain text pasted at a caret takes the armed typing format, like typed text — a plain
    // paste is formatted as if it had been typed. Written over the PRE-SPLIT offsets, so
    // the op runs before `splitParagraphMany` cuts the paragraph up.
    // Over a selection, it takes the first replaced character's run properties instead.
    const pendingOps = deps.consumePendingFormatOps(
      target.paragraphId,
      target.offset,
      joined.length,
      undefined,
      replacement ??
        (plan.ops.length > 0 && joined.length > 0 ? [...plan.ops, insertion] : undefined)
    );
    // Typed text with right-to-left letters writes `w:rtl` over the pre-split offsets too.
    const formatOps =
      typed && joined.length > 0
        ? (typedDirectionOps?.(target, target.offset + joined.length, joined, pendingOps) ??
          pendingOps)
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
      boundaries.length > 0 && plan.ops.length === 0 && !plan.outsidePromptId
        ? leadingControlAt(partOfNodeId(session, target.paragraphId) ?? session.part(), target)
        : null;
    if (leading) {
      ops.splice(
        0,
        ops.length,
        ...leadingEdgePasteOps(target, lines, formatOps, deps.insertOwner?.())
      );
    }
    if (ops.length === 0) return;

    const before = new Set(deps.paragraphIds?.() ?? session.paragraphIdsIn(deps.storyScope()));
    const lastLine = lines[lines.length - 1]!;
    // A paste that stays in ONE paragraph knows exactly where it ends, so redo can put the
    // caret there. A multi-line paste mints its paragraphs inside the transaction, so the
    // landing id does not exist yet and the mark stays undefined — redo then falls back to
    // the clamp, which is where this lane started.
    const redoMark =
      boundaries.length === 0
        ? deps.caretMark({
            paragraphId: target.paragraphId,
            offset: target.offset + lastLine.length,
          })
        : undefined;
    const withoutFormat = ops.filter((op) => !formatOps.includes(op));
    deps.commit(
      () => deps.withoutPendingOnRejection(ops, withoutFormat, deps.selectionMark(), redoMark),
      () => {
        deps.retainPromptBoundary?.(plan.outsidePromptId);
        if (boundaries.length === 0) {
          return collapsedAt({
            paragraphId: target.paragraphId,
            offset: target.offset + lastLine.length,
          });
        }
        // The caret lands at the end of the pasted text: in the LAST minted paragraph, right
        // after the final line. Scoped story ids are in document order, so the last unfamiliar
        // id is the tail that carries the final line and whatever followed the caret.
        const minted = (deps.paragraphIds?.() ?? session.paragraphIdsIn(deps.storyScope())).filter(
          (id) => !before.has(id)
        );
        const landing = minted[minted.length - 1];
        return landing ? collapsedAt({ paragraphId: landing, offset: lastLine.length }) : null;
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
    if (opening) return buildCopyFlavours({ ...opening, deferHtml, ...options });
    // One selected chart copies whole, through the in-memory chart clipboard.
    const chartCopy = chartCopyFlavours(deps);
    if (chartCopy) return chartCopy;
    // Any other selected drawing copies whole as a one-drawing fragment.
    const drawingCopy = drawingCopyFlavours(deps);
    if (drawingCopy) return drawingCopy;
    const range = deps.orderedRange();
    const order = deps.paragraphOrder();
    const selected = rectangle
      ? paragraphsInCells(deps.layout(), rectangle.cellIds)
      : order.slice(order.indexOf(range.from.paragraphId), order.indexOf(range.to.paragraphId) + 1);
    const copyScope = deps.storyScope();
    // Clipboard preflight reads the selected part without retaining a story-store slot.
    const copyPart =
      copyScope.kind === 'body'
        ? session.part()
        : partOfNodeId(session, selected[0] ?? range.from.paragraphId);
    if (
      copyPart &&
      !(selected.length >= DEFERRED_COPY_PARAGRAPHS && canDeferFragmentPreparation(copyPart.root))
    ) {
      const ranges = new Map(
        selected.map((id) => [
          id,
          {
            start: !rectangle && id === range.from.paragraphId ? range.from.offset : 0,
            end: !rectangle && id === range.to.paragraphId ? range.to.offset : Infinity,
          },
        ])
      );
      if (selectionContainsClipboardObject(copyPart, ranges)) {
        const chart = selectionContainsClipboardChart(copyPart, ranges);
        // A chart refuses with the sentence hosts translate, as the copy and cut commands do.
        deps.commit(
          () =>
            ({
              committed: false,
              rejected: true,
              opCount: 0,
              reason: chart ? CHART_CLIPBOARD_REASON : 'unsupported-content',
            }) as TreeApplyResult
        );
        return { text: '', html: null, reason: chart ? 'chart-content' : 'unsupported-content' };
      }
    }
    // Plain text is the proposed text: deleted words and deleted paragraph marks stay out, as
    // the HTML flavour already leaves them out. The Original view shows the text before the
    // changes, so it copies what it shows.
    const proposed = deps.revisionDisplayMode?.() !== 'original';
    const baseText = copiedText(paragraphTextMarkingOptionalHyphens, !proposed);
    // An optional hyphen element is a hint for line breaking, not a character of the text, so
    // plain text leaves it out. A literal U+00AD in run text is text and stays. The HTML
    // flavour keeps both.
    const plainCopyText = (text: string): string =>
      withoutOptionalHyphens(text).replaceAll(REMOVED_COPY_UNIT, '');
    // Plain text spells each computed field with its painted result, not its one model unit.
    const fields = fieldResultSpeller(deps.layout(), baseText);
    if (rectangle) {
      const text = plainCopyText(cellSelectionText(deps.layout(), rectangle, fields.spelledText));
      // In the main story the cells travel as a table of their own, with the table, row, and
      // cell properties, as a copied row does. Other stories copy grid text and a plain table.
      const bodyPart = copyScope.kind === 'body' ? session.part() : null;
      const coverage =
        bodyPart && selected.length > 0
          ? cellBlockCoverage(bodyPart.name, rectangle, selected)
          : null;
      return buildCopyFlavours({
        text,
        cellRectangle: coverage === null,
        coverage,
        pkg: coverage ? session.currentPackage() : null,
        ...(bodyPart ? { rows: rowsOfCellCopy(bodyPart, rectangle) } : {}),
        ...(deferHtml ? { deferHtml } : {}),
      });
    }
    const { from, to } = range;
    const textPart = session.part();
    // Plain text spells each equation in its linear form instead of U+FFFC.
    const text = plainCopyText(
      selectedTextIn(
        deps.layout(),
        from,
        to,
        order,
        (id, offset) =>
          fields.resultAt(id, offset) ??
          (textPart ? equationPlainText(textPart, id, offset) : null),
        copyScope.kind === 'body' &&
          selected.length >= DEFERRED_COPY_PARAGRAPHS &&
          selected.length * 2 >= order.length
          ? bodyCopyText(deps.layout(), fields.markedText)
          : fields.markedText,
        proposed && textPart ? (id) => markDeletedIn(textPart, id) : undefined
      )
    );
    const collapsed = from.paragraphId === to.paragraphId && from.offset === to.offset;
    if (collapsed || copyScope.kind !== 'body') return { text, html: null };
    const coverage = fragmentCoverageOf(
      deps.layout(),
      textPart,
      from,
      to,
      order,
      deps.editingMode() === 'suggest'
    );
    return buildCopyFlavours({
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
   * session. Unsupported content stops routing; other refusals permit the next flavour.
   */
  function pasteFragmentBytes(
    bytes: Uint8Array,
    lastMarkCovered: boolean,
    fragmentRows?: FragmentRows,
    ownCopy = false
  ): boolean | 'unsupported-content' | 'refused' {
    const suggestion = deps.editingMode() === 'suggest' ? deps.suggestion?.() : undefined;
    if (deps.editingMode() !== 'edit' && suggestion === undefined) return false;
    if (deps.storyScope().kind !== 'body') return false;
    // Copied whole rows at a caret in a table cell go above the caret's row, and the caret
    // stays. Text selected in that row counts as the caret: the rows go above, and the text
    // stays. A refusal stops the paste: the rows do not land as a nested table instead.
    if ((fragmentRows === 'rows' || fragmentRows === 'row-cells') && !deps.cellSelection()) {
      deps.flushPendingInputAndLayout();
      const { from, to } = deps.orderedRange();
      const start = caretRowsTarget(session.part(), from.paragraphId);
      const end =
        to.paragraphId === from.paragraphId
          ? start
          : caretRowsTarget(session.part(), to.paragraphId);
      const sameRow =
        typeof start === 'object' && typeof end === 'object' && start?.rowId === end?.rowId;
      const inControl = start === 'rows-in-control' && end === 'rows-in-control';
      const rows = sameRow || inControl ? start : null;
      if (rows === 'rows-in-control') {
        refuse(ROWS_IN_CONTROL_REASON);
        return 'refused';
      }
      const atCaret = rows
        ? pasteTableOverRows(bytes, rows, suggestion, ownCopy, from)
        : 'not-a-table';
      if (atCaret !== 'not-a-table') return atCaret === 'landed' ? true : 'refused';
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
      const rows = selectedRowsTarget(session.part(), selectedCells);
      const overRows = rows ? pasteTableOverRows(bytes, rows, suggestion, ownCopy) : 'not-a-table';
      if (overRows !== 'not-a-table') return overRows === 'landed';
      // The attempt committed nothing, but a commit clears the rectangle: put it back.
      if (rows) deps.setCellSelection?.(selectedCells);
    }
    deps.flushPendingInputAndLayout();
    // Over a cell rectangle every selected cell is cleared and takes its row's paragraph as
    // runs (`FragmentPasteInput.cells`), as plain text fills the cells line by line. A table
    // with a plain grid fills cell by cell, with each source cell's formatting.
    const rectangle = deps.cellSelection();
    const shape = rectangle ? (cellLayout?.shape ?? null) : null;
    // Another block over cells pastes as text, through the next lane.
    if (rectangle && !shape) return false;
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
    const plan: RangeDeletionPlan & {
      readonly outsidePromptId?: string;
      readonly cellLandings?: readonly CellLanding[];
    } = rectangle
      ? (deps.typingSelectionPlan?.({ everyCell: true }) ?? deps.deleteSelectionPlan())
      : (deps.typingSelectionPlan?.() ?? deps.deleteSelectionPlan());
    const cells = rectangle
      ? plan.cellLandings?.map((cell) => ({ ...cell.landing, row: cell.row, column: cell.column }))
      : undefined;
    if (rectangle && (cells === undefined || cells.length === 0)) return false;
    // Suggesting: the selection is struck, not removed, and the paste is one proposal.
    const priorOps = suggestion
      ? (deps.trackedOps?.(plan.ops, suggestion.date) ?? plan.ops)
      : plan.ops;
    const target = cells?.[0] ?? plan.replaceAt ?? plan.collapseTo;
    const spaceWords =
      pastingWholeWords &&
      ownCopy &&
      !suggestion &&
      !cells &&
      !lastMarkCovered &&
      priorOps.length === 0;
    let landed = false;
    let unsupported = false;
    let end: FragmentPasteEnd | undefined;
    deps.commit(
      () => {
        // The readiness gate the typing lane asks. A fragment paste reaches the store
        // through `applyFragmentPaste`, past `applyOps`, so without this a disconnected
        // replica landed a rich paste locally and never replicated it. The selection-
        // clearing plan is the op-shaped half of the write, so it is what the gate sees.
        const fieldCode = fieldCodePasteRefusal((id) => partOfNodeId(session, id), target);
        pasteKeptOnlyText ||= fieldCode !== null;
        const collaborationRefusal =
          deps.collaborationGate(priorOps, { kind: 'body' }) ?? fieldCode;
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
          session.applyFragmentPaste(
            { kind: 'body' },
            {
              paragraphId: target.paragraphId,
              offset: target.offset,
              fragmentBytes: bytes,
              lastMarkCovered,
              ...(spaceWords
                ? { landing: (part: OoxmlPart) => wordPasteLanding(part, target) }
                : {}),
              priorOps: priorOps as unknown as TreeDocOp[],
              ...(actorId !== undefined ? { actorId } : {}),
              ...(suggestion ? { revision: suggestion } : {}),
              ...(historyGroup !== undefined ? { historyGroup } : {}),
              ...(cells ? { cells } : {}),
            }
          )
        );
        landed = result.ok;
        if (result.ok) end = result.end;
        if (landed && suggestion) deps.trackedChangeLanded?.();
        unsupported = !result.ok && result.detail === 'fragment-merge:unsupported-content';
        return {
          committed: result.ok,
          rejected: !result.ok,
          opCount: result.ok ? 1 : 0,
          ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
        } as unknown as TreeApplyResult;
      },
      () => {
        deps.retainPromptBoundary?.(plan.outsidePromptId);
        if (plan.outsidePromptId) {
          const part = session.part();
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
        return collapsedAt(end ?? target);
      }
    );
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
      const drawingNodeId = floatingDrawingEndingAt(session.part(), end.paragraphId, end.offset);
      if (drawingNodeId) deps.selectPastedDrawing?.(drawingNodeId, end.paragraphId);
    }
    return unsupported ? 'unsupported-content' : landed;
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
  ): 'landed' | 'refused' | 'not-a-table' {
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
        const refusal = deps.collaborationGate([gated], { kind: 'body' });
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
          session.applyFragmentPaste(
            { kind: 'body' },
            {
              paragraphId: caret.paragraphId,
              offset: caret.offset,
              fragmentBytes: bytes,
              lastMarkCovered: false,
              tableRows: { tableId: rows.tableId, rowId: rows.rowId },
              ...(actorId !== undefined ? { actorId } : {}),
              ...(suggestion ? { revision: suggestion } : {}),
              ...(historyGroup !== undefined ? { historyGroup } : {}),
            }
          )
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
          ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
        } as unknown as TreeApplyResult;
      },
      () => collapsedAt(caret)
    );
    if (landed) return 'landed';
    return notTable ? 'not-a-table' : 'refused';
  }

  /** The paste router entry — fidelity order with continuous degrade to plain. */
  function pasteRichNow(text: string, html: string | null): boolean {
    const forcePlain =
      forcePlainPasteArmedAt !== null &&
      deps.now() - forcePlainPasteArmedAt < FORCE_PLAIN_PASTE_WINDOW_MS;
    forcePlainPasteArmedAt = null;
    // A copied chart pastes where a copied drawing does: before a selected drawing's anchor.
    const chartPlaced =
      !forcePlain && chartClipboardToken(html) !== null
        ? placeDrawingPaste(text, html, true)
        : null;
    if (chartPlaced === false) return false;
    const chart = forcePlain ? null : pasteCopiedChart(deps, html);
    if (chart !== null) {
      if (chart === false && chartPlaced) chartPlaced();
      return chart;
    }
    const storyOpen = (deps.richPasteAllowed?.() ?? true) && deps.storyScope().kind === 'body';
    // A copied drawing lands only at a caret in the main story. Elsewhere it refuses, rather than
    // pasting a text box's text alone or nothing at all. Cmd+Shift+V still pastes the text.
    const cells = deps.cellSelection() !== null;
    const viewing = deps.editingMode() === 'view';
    const drawingCopy = !forcePlain && isDrawingCopyHtml(html);
    if (drawingCopy && (!storyOpen || cells || viewing)) {
      const reason = viewing
        ? DRAWING_PASTE_VIEWING_REASON
        : storyOpen
          ? DRAWING_PASTE_CELLS_REASON
          : DRAWING_CLIPBOARD_STORY_REASON;
      refuse(reason);
      return false;
    }
    // While a drawing is selected the paste goes before its anchor run or into its text box.
    const placed = placeDrawingPaste(text, forcePlain ? null : html, drawingCopy);
    if (placed === false) return false;
    const revision = deps.session.packageRevision();
    // A text box takes the plain lane: an HTML-only payload brings its visible text there.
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
    // Read again: a paste into a text box takes the text box's plain lane.
    const richStory = (deps.richPasteAllowed?.() ?? true) && deps.storyScope().kind === 'body';
    if (
      richStory &&
      deps.pendingPaste?.(text, forcePlain ? null : html, () =>
        routeRichPaste(text, html, forcePlain)
      )
    )
      return true;
    pasteKeptOnlyText = false;
    routedPlainText = text;
    const restored =
      !forcePlain && richStory && !deps.cellSelection() ? deps.restoreWholeCut?.(text, html) : null;
    if (restored != null) return restored;
    // A paste of this session's last cut moves the cut content (`clipboard-cut-link.ts`).
    pastingCut = forcePlain ? null : pastedCutOf(session, html);
    pastingWholeWords = !forcePlain && isWordPaste(session, html);
    const lane = routePaste(
      {
        richLaneOpen:
          richStory &&
          (deps.editingMode() === 'edit' ||
            (deps.editingMode() === 'suggest' && deps.suggestion?.() !== undefined)),
        pasteFragment: (fragmentBytes, lastMarkCovered, rows, ownCopy) =>
          pasteFragmentBytes(fragmentBytes, lastMarkCovered, rows, ownCopy),
        insertPlainText,
      },
      { html, text, forcePlain }
    );
    if (lane === 'unsupported-content') {
      // Read again only on refusal: a chart refuses with the sentence hosts translate.
      const fragment = html ? fragmentFromHtml(html) : null;
      const chart = fragment !== null && fragmentRefusalOf(fragment.bytes) === 'chart';
      deps.commit(
        () =>
          ({
            committed: false,
            rejected: true,
            opCount: 0,
            reason: chart ? CHART_CLIPBOARD_REASON : 'unsupported-content',
          }) as TreeApplyResult
      );
      return false;
    }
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
