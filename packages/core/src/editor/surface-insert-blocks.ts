// Insert › Table and Insert › Table of Contents at the caret.
//
// Both commands put a new block where `insertBlockAnchor` says: before the caret's paragraph
// at its start, after it at its end, and between its halves inside its text.

import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition, SemanticSelection } from '@docx-editor.dev/core/layout';
import {
  detectBodyTocs,
  validateTreeOp,
  type DetectedToc,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { newTableDefaults } from '../layout/new-table-settings.ts';
import { sectionTextAreaTwips } from '../layout/page-margin-settings.ts';
import { MIN_TABLE_COLUMN_WIDTH_TWIPS } from '../store/store/table-constraints.ts';
import { insertBlockAnchor } from './insert-block-anchor.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import { trackCommittedCaret } from './surface-committed-caret.ts';
import { pageNumbersFor } from './surface-toc-refresh.ts';
import { insertTocOp, splitsTocSource } from './surface-toc-insert.ts';
import { TOC_EXISTS_REFUSAL } from './surface-toc-commands.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';

/** Where undo puts the caret back, as the surface's `selectionMark` gives it. */
type Mark = Parameters<TreeDocxSessionView['applyTreeOps']>[1];

export interface SurfaceInsertBlockDeps {
  readonly session: TreeDocxSessionView;
  readonly selection: () => SemanticSelection;
  readonly editingMode: () => SurfaceEditingMode;
  /** Whether a text box has the caret. Insert › Table is off there. */
  readonly textboxActive: () => boolean;
  readonly storyScope: () => StoryScope;
  /** The first paragraph of the caret's line (`hiddenMarks.lineFirst`). */
  readonly lineFirst: (position: SemanticPosition) => string;
  /** The section properties that apply to a paragraph. */
  readonly sectionPropertiesAt: (paragraphId: string) => Parameters<typeof sectionTextAreaTwips>[0];
  readonly layout: () => SemanticLayout;
  readonly selectionTouchesToc: () => boolean;
  readonly opTouchesToc: (op: TreeDocOp) => boolean;
  readonly actorId: () => string | undefined;
  readonly tocAlias: () => string;
  readonly selectionMark: () => Mark;
  /** Apply ops in the caret's story, as the surface's `applyOps`. */
  readonly applyOps: (ops: readonly TreeDocOp[], before: Mark) => TreeApplyResult;
  /** Apply body ops through the journal, as the surface's `applyJournaledOps`. */
  readonly applyBodyOps: (ops: readonly TreeDocOp[], before: Mark) => TreeApplyResult;
  /** The surface's `commit`: the edit, then the selection to install after it. */
  readonly commit: (
    run: () => TreeApplyResult,
    selectionAfter: () => SemanticSelection | null
  ) => unknown;
  /** Run `run` as one undo step, as `commitHistoryGroup.around`. */
  readonly historyGroup: <T>(run: () => T, keep: (result: T) => boolean) => T;
  readonly refreshToc: (tocId: string, mode: 'entire' | 'pageNumbers') => boolean;
  readonly refuse: (reason: string, raw: string) => void;
  readonly collapsedAt: (position: SemanticPosition) => SemanticSelection;
  /** Whether the body already has a table of contents. Insert › Table of Contents refuses then. */
  readonly hasTableOfContents: () => boolean;
}

export function createSurfaceInsertBlocks(deps: SurfaceInsertBlockDeps) {
  const { session } = deps;

  /**
   * The op behind Insert › Table, or null when the size is not one this engine authors.
   *
   * Column width is the caret SECTION's content width divided evenly, not the document's:
   * in a mixed-orientation document the table is about to live on the caret's page, and a
   * grid sized for another section's width is a table that overhangs its own margin.
   */
  function insertTableOp(rows: number, cols: number) {
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1) return null;
    const head = deps.selection().head;
    const anchor = insertBlockAnchor(session, head, deps.lineFirst);
    if (anchor === null) return null;
    const section = deps.sectionPropertiesAt(head.paragraphId);
    const contentWidth = sectionTextAreaTwips(section, session.settingsRoot()).widthTwips;
    // A section whose margins swallow the page still gets a usable table rather than a
    // refusal: the floor is the same minimum a column resize may drag to.
    const columnWidthTwips = Math.max(
      MIN_TABLE_COLUMN_WIDTH_TWIPS,
      Math.floor(contentWidth / cols)
    );
    return { op: 'insertTable' as const, ...anchor, rows, cols, columnWidthTwips };
  }

  function tableInsertion(rows: number, cols: number) {
    if (deps.textboxActive()) return null;
    if (deps.editingMode() === 'view' || !session.editable) return null;
    const op = insertTableOp(rows, cols);
    // Validated against the part the CARET is in, the same part `applyOps` will write to.
    // Against the body part, a caret in a header named a paragraph that part has never heard
    // of, so the op was refused as `unknown-paragraph` before it was ever applied — and the
    // refusal reached the toolbar as a message about where tables may go.
    const part = session.partFor(deps.storyScope()) ?? session.part();
    return op && validateTreeOp(part, op) === null ? { insertion: op, part } : null;
  }

  function canInsertTable(rows: number, cols: number): boolean {
    return tableInsertion(rows, cols) !== null;
  }

  function insertTable(rows: number, cols: number): boolean {
    const plan = tableInsertion(rows, cols);
    if (!plan) return false;
    const { insertion, part } = plan;
    const defaults = newTableDefaults(
      session.currentPackage(),
      part,
      insertion.beforeParagraphId,
      insertion.splitAt ?? 0
    );
    const op = defaults ? { ...insertion, defaults } : insertion;
    // The op publishes the first cell's paragraph as its caret hint, and that hint is the
    // whole point of the gesture — the user keeps typing in cell one. Adopting it needs the
    // committed-caret subscription, the same way a table command plan does: without it the
    // pre-edit selection mark is restored and the caret stays in the anchor paragraph
    // BELOW the new table.
    // A collaboration session renames the new cells after the commit; see the tracker.
    const committedCaret = trackCommittedCaret(session);
    let committed = false;
    try {
      deps.commit(
        () => {
          const applied = deps.applyOps([op], deps.selectionMark());
          if (!applied.committed) {
            deps.refuse(
              applied.reason ?? 'the table could not be inserted here',
              applied.reason ?? 'table-insert-refused'
            );
          }
          committed = applied.committed;
          return applied;
        },
        () => {
          const caret = committedCaret.take();
          return caret ? deps.collapsedAt(caret) : null;
        }
      );
    } finally {
      committedCaret.dispose();
    }
    return committed;
  }

  function tocParagraphIds(): ReadonlySet<string> {
    return new Set(
      detectBodyTocs(session.part()).flatMap((toc) => [
        toc.beginParagraphId,
        ...toc.resultParagraphIds,
        toc.endParagraphId,
      ])
    );
  }

  const planInsertToc = () =>
    insertTocOp({
      session,
      head: deps.selection().head,
      lineFirst: deps.lineFirst,
      suggesting: deps.editingMode() === 'suggest',
      pageNumbers: (ids) => pageNumbersFor(deps.layout(), ids),
      tocParagraphIds: tocParagraphIds(),
      actorId: deps.actorId(),
      alias: deps.tocAlias(),
    });

  function canInsertToc(): boolean {
    if (deps.editingMode() === 'view' || !session.editable || deps.selectionTouchesToc())
      return false;
    const op = planInsertToc();
    return op !== null && !deps.opTouchesToc(op) && validateTreeOp(session.part(), op) === null;
  }

  function insertToc(): boolean {
    if (deps.hasTableOfContents()) {
      deps.refuse(TOC_EXISTS_REFUSAL, 'table-of-contents-exists');
      return false;
    }
    if (!canInsertToc()) return false;
    const op = planInsertToc();
    if (!op) return false;
    const existing = new Set(detectBodyTocs(session.part()).map((toc) => toc.id));
    // A split heading becomes two headings, so its entries are planned again in the same
    // undo step. Otherwise only the page numbers converge, as their own step.
    const replan = splitsTocSource(op);
    let created: DetectedToc | undefined;
    let replanned = true;
    const inserted = deps.historyGroup(
      () => {
        const result = deps.applyBodyOps([op], deps.selectionMark());
        created = detectBodyTocs(session.part()).find((toc) => !existing.has(toc.id));
        if (result.committed && replan && created)
          replanned = deps.refreshToc(created.id, 'entire');
        return result;
      },
      (result) => result.committed
    );
    if (!inserted.committed) {
      deps.refuse(
        inserted.reason ?? 'the table of contents could not be inserted',
        inserted.reason ?? 'table-of-contents-refused'
      );
      return false;
    }
    // A refused replan keeps its reason in `lastRejection`, and the command reports it.
    if (!created || replan) return replanned;
    return deps.refreshToc(created.id, 'pageNumbers');
  }

  return { canInsertTable, insertTable, canInsertToc, insertToc };
}
