// Refresh of a table of contents (TOC field, ECMA-376 Part 1, 17.16.5.68): new rows from the
// document's headings, then page numbers until they settle.
//
// One refresh is one undo step: the new rows and every page-number pass after them. A long
// table moves the headings it lists, so the numbers settle over several writes. Inside a
// grouped command (insertToc), the refresh joins that command's step.

import type { TocChanges } from '../store/package/toc-customize.ts';
import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import {
  formatPageNumber,
  type SemanticLayout,
  type SemanticPosition,
} from '@docx-editor.dev/core/layout';
import {
  detectBodyTocs,
  planTocEntries,
  resolveTocRowHeadings,
  TOC_MAX_PAGE_PASSES,
  type DetectedToc,
  type SelectionMark,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { paragraphStartPages } from '../layout/paragraph-start-page.ts';
import { resolveTocSources } from '../store/package/toc-sources.ts';
import type { CommitHistoryGroup } from './history-group-scope.ts';
import { caretBesideToc, firstTocRowCaret } from './surface-toc-caret.ts';
import { refreshedToc, refreshesWhole } from './surface-toc-commands.ts';

/** Every paragraph one TOC owns. Re-read per pass: a replace mints new result ids. */
export function tocRegionOf(toc: DetectedToc): ReadonlySet<string> {
  return new Set([toc.beginParagraphId, toc.endParagraphId, ...toc.resultParagraphIds]);
}

/** The page number text of each paragraph, from the page its text starts on. */
export function pageNumbersFor(
  layout: SemanticLayout,
  paragraphIds: readonly string[]
): ReadonlyMap<string, string> {
  // A heading that opens with a page break starts on the page its text is painted on.
  const result = new Map<string, string>();
  for (const [id, page] of paragraphStartPages(layout.pages, new Set(paragraphIds))) {
    const source = page.pageFieldSource;
    result.set(id, formatPageNumber(source?.pageNumber ?? page.index + 1, source?.format));
  }
  return result;
}

export interface TocRefreshDeps {
  readonly session: Pick<TreeDocxSessionView, 'part' | 'documentOutline' | 'paragraphIds'>;
  readonly layout: () => SemanticLayout;
  /** Finish a progressive open: page numbers read the whole pagination. */
  readonly completeOpen: () => void;
  readonly beginSelectionHistory: () => () => void;
  readonly target: (tocId?: string) => DetectedToc | null | undefined;
  readonly canRefresh: (tocId: string) => boolean;
  /** Whether the table's menu points at `toc`, or the caret is in its rows. */
  readonly pointed: (toc: DetectedToc) => boolean;
  /** Whether either end of the selection is in the rows of `toc`. */
  readonly caretInRows: (toc: DetectedToc) => boolean;
  /** Where undo puts the caret back: the caret in the rows, or the table itself. */
  readonly undoMark: (toc: DetectedToc) => SelectionMark | undefined;
  readonly apply: (
    ops: readonly TreeDocOp[],
    before: SelectionMark | null | undefined,
    changes?: TocChanges
  ) => TreeApplyResult;
  readonly refuse: (reason: string, raw: string) => void;
  readonly select: (at: SemanticPosition) => void;
  readonly actorId: () => string | undefined;
  readonly history: CommitHistoryGroup;
  /** The surface whose command this is: its bound history group is taken. */
  readonly owner: () => object;
}

export function createTocRefresh(deps: TocRefreshDeps) {
  const { session } = deps;

  /**
   * `undoMark` names where undo puts the caret back when the refresh is one part of a larger
   * command, such as a document field update: that command's own selection, not the table.
   * `null` is a selection that no mark can hold (it crosses paragraphs), and undo keeps the
   * selection as it is. Inside such a command, the caret moves to the first new row only when
   * it was in the rows the refresh replaces: a table that the context menu named earlier does
   * not move it.
   */
  function refreshToc(
    tocId?: string,
    mode: 'entire' | 'pageNumbers' = 'entire',
    undoMark?: SelectionMark | null,
    changes?: TocChanges
  ): boolean {
    const toc = deps.target(tocId);
    if (!toc || !deps.canRefresh(toc.id)) return false;
    deps.completeOpen();
    let layout = deps.layout();
    const outline = session.documentOutline();
    const sources = resolveTocSources(session.part(), outline, toc.instruction);
    if (!sources) return false;
    const outlineBlockIds = sources.map((entry) => entry.blockId);
    const whole = refreshesWhole(toc, mode);
    // A page-number pass keeps the rows, so a caret in them stays where it is.
    const partOfCommand = undoMark !== undefined;
    const inRows = whole && deps.caretInRows(toc);
    const pointed = whole && (partOfCommand ? inRows : deps.pointed(toc));
    const before = partOfCommand ? undoMark : deps.undoMark(toc);
    // A standalone TOC update (§17.16.5.68) bypasses the surface commit
    // wrapper. Capture the selection after undoMark has moved a context-menu
    // target beside the field. Redo needs the caret in the rebuilt rows.
    const run = () => refreshNow(toc);
    if (deps.history.value) return run();
    const finish = deps.beginSelectionHistory();
    try {
      return deps.history.around(deps.owner(), run, (done) => done);
    } finally {
      finish();
    }

    function refreshNow(toc: DetectedToc): boolean {
      if (whole) {
        const plan = planTocEntries(
          session.part(),
          outline,
          toc.instruction,
          pageNumbersFor(layout, outlineBlockIds),
          tocRegionOf(toc),
          deps.actorId()
        );
        const replaced = deps.apply(
          [
            {
              op: 'replaceTocResult',
              tocId: toc.id,
              entries: plan.entries,
              bookmarksToCreate: plan.bookmarksToCreate,
            },
          ],
          before,
          changes
        );
        if (!replaced.committed) {
          deps.refuse(
            replaced.reason ?? 'the table of contents could not be refreshed',
            replaced.reason ?? 'table-of-contents-refused'
          );
          return false;
        }
        layout = deps.layout();
        const next = refreshedToc(detectBodyTocs(session.part()), toc);
        if (!next) return true;
        toc = next;
      }
      // New rows, from the table's menu or under the caret: the caret goes to the first row, in
      // view, and undo returns it. A table with no rows takes no caret, so a caret that was in the
      // old rows goes next to the table: never into a paragraph that the rebuild removed.
      if (pointed) {
        const at =
          firstTocRowCaret(session.part(), toc) ??
          (inRows ? caretBesideToc(session.part(), session.paragraphIds(), toc) : undefined);
        if (at) deps.select(at);
      }

      let previousSignature = '';
      for (let pass = 0; pass < TOC_MAX_PAGE_PASSES; pass += 1) {
        const numbers = pageNumbersFor(layout, outlineBlockIds);
        // Each row is rewritten from the heading IT names, read from the row's own anchor or
        // title. Pairing rows with plan entries by POSITION looks equivalent right after a full
        // replace and is wrong everywhere else: one heading added or removed since the cache was
        // written shifts every page number by one, silently, which is the exact state that
        // "update page numbers only" exists to repair.
        const headings = resolveTocRowHeadings(session.part(), toc, outline, tocRegionOf(toc));
        const updates = toc.resultParagraphIds.flatMap((paragraphId, index) => {
          const headingId = headings[index];
          const pageNumberText = headingId ? numbers.get(headingId) : undefined;
          return pageNumberText === undefined ? [] : [{ paragraphId, pageNumberText }];
        });
        if (updates.length === 0) break;
        const signature = updates
          .map((update) => `${update.paragraphId}\u0000${update.pageNumberText}`)
          .join('\u0001');
        if (signature === previousSignature) break;
        previousSignature = signature;
        const rewritten = deps.apply(
          [{ op: 'rewriteTocPageNumbers', tocId: toc.id, updates }],
          before
        );
        if (!rewritten.committed) {
          if (rewritten.rejected) {
            deps.refuse(
              rewritten.reason ?? 'the table of contents page numbers were refused',
              rewritten.reason ?? 'table-of-contents-refused'
            );
            return false;
          }
          break;
        }
        layout = deps.layout();
        toc = deps.target(toc.id) ?? toc;
      }

      return true;
    }
  }

  return { refreshToc };
}
