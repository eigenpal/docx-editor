import { carryLayoutReadCaches } from './layout-read-caches.ts';
import { carryFragmentPageRoutes } from './fragment-page-routes.ts';
import { carryParagraphPageRoutes } from './paragraph-lines.ts';
import { carryBodyOnlyPages, previousBodyLayout } from './previous-body-pages.ts';
import { carryPageParagraphNames } from './story-fragments.ts';
import { carryPageOrder } from './document-order.ts';
import type { LayoutSession } from './layout-session.ts';
import type { SectionPrepass } from './section-prepass-types.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import type { BlockLayoutResult } from './column-balance-layout.ts';
import { withContentControlMetadata } from './content-control-boundary-layout.ts';
import { autofitContextMatches } from './autofit-context-reuse.ts';
import { valueDigest } from './autofit-value-token.ts';
import { sameTableLead } from './cell-edge-neighbours.ts';
import { autofitContextOf, carryTableAutofitScope } from './table-autofit-widths.ts';
import { restoreTableReflow } from './table-reflow-history.ts';
import type { LayoutSteps } from './layout-steps.ts';
import { updateTableTextSteps } from './table-text-update.ts';
import { carryPreviewStarts, carryTableTextUpdate } from './table-page-restart.ts';
import { registerTableWidthReuseScope } from './table-width-reuse-scope.ts';
import type { TablePageBand } from './table-width-update.ts';
import { carryPageTableContributions, carryTableCaretContexts } from './table-caret-context.ts';
import { offerPreviousRows, offerUnchangedTableRows } from './table-row-placement-reuse.ts';

type Result = Omit<BlockLayoutResult, 'overflowShellAt'>;

let observer: { updates: number } | null = null;
/** Counts the passes that update a table's pages in place after a text edit, for tests. */
export function tableTextUpdateTestRecorder(): { readonly updates: number; dispose(): void } {
  const counts = { updates: 0 };
  observer = counts;
  return {
    get updates() {
      return counts.updates;
    },
    dispose() {
      if (observer === counts) observer = null;
    },
  };
}

function resultOf(session: LayoutSession): Result {
  const layout = session.previous!;
  return {
    layout,
    pages: layout.pages,
    lineCounter: session.endLineCounter,
    endCursorY: session.endCursorY,
    endSpaceAfter: session.endSpaceAfter,
    endsOpenPage: session.endsOpenPage,
  };
}
export function reuseUnchangedLayout(
  session: LayoutSession,
  revision: number,
  lineCounterStart: number
): Result {
  // The sheets a notes pass added for its w:endnoteReference text (CT_FtnEdnRef, ECMA-376
  // Part 1 §17.11.7) are not body pages: kept here, each pass would add its own after them.
  const previous = previousBodyLayout(session.previous)!;
  session.previous = withContentControlMetadata({ revision, pages: previous.pages }, previous);
  carryLayoutReadCaches(previous, session.previous);
  // The checkpoints keep line counters from the pass that made them, so they are not moved
  // when this section's start count moves. That is safe: body line ids are paragraph-local
  // (`bodyLineId`), and the counter only carries a line total to the next section's start.
  session.endLineCounter = lineCounterStart + session.endLineCounter - session.startLineCounter;
  session.startLineCounter = lineCounterStart;
  session.stats = {
    placed: 0,
    total: session.keys.length,
    reusedPages: previous.pages.length,
    fullPasses: session.stats.fullPasses,
  };
  return resultOf(session);
}
export function* tryUpdateTableSessionSteps(input: {
  session: LayoutSession | undefined;
  previous: SectionPrepass | null | undefined;
  prepass: SectionPrepass;
  inputsEqual: boolean;
  /**
   * Unchanged section inputs except list items and numbering: each rebuilt table key proves its
   * own list and hosted-list tokens.
   */
  rowInputsEqual?: boolean;
  /**
   * Unchanged section inputs except list items. A numbering change is excluded: w:ind (CT_Ind,
   * ECMA-376 Part 1 §17.3.1.12) in the w:pPr of a level (§17.9.22) can indent the text of an
   * AutoFit table (w:tblLayout, §17.4.52) whose nodes all stay the same.
   */
  widthInputsEqual?: boolean;
  eligible: boolean;
  /** Effective keys after the section mark's page-break rule. */
  flowKeys: string[];
  /** Only restore a pass without note reserves or note-only sheets. */
  canRestore: boolean;
  firstChanged: number;
  commonSuffix: number;
  deps: TableFlowDeps;
  /** The body band of each previous page, by the index the pass fills it at. */
  pageBand: TablePageBand;
  /** The document index of the pass's first page. */
  pageIndexStart: number;
  revision: number;
  lineCounterStart: number;
}): LayoutSteps<Result | null> {
  const { session, previous, prepass, deps, revision, lineCounterStart } = input;
  // Kept heads before the edited table change only in what they read from their chain. The
  // table update then proves that the opening they read is unchanged (`keptOpening`).
  const firstChanged = previous
    ? afterKeptHeads(previous, prepass, input.firstChanged)
    : input.firstChanged;
  const keptOpening = firstChanged > input.firstChanged;
  const sameInputs = carryTableAutofitScope(
    previous,
    prepass,
    input.inputsEqual,
    deps,
    input.widthInputsEqual === true
  );
  registerTableWidthReuseScope(deps, sameInputs);
  const rowInputsEqual =
    sameInputs ||
    (input.rowInputsEqual &&
      autofitContextMatches(
        previous,
        true,
        autofitContextOf(deps),
        [
          valueDigest(deps.fieldCodeRanges),
          valueDigest(deps.tocLinkStyleRanges),
          valueDigest(deps.noteMarks),
        ].join('\0')
      ));
  if (input.eligible && rowInputsEqual && previous && session?.previous)
    offerUnchangedTableRows(deps, previous, prepass, session.previous.pages);
  if (
    !input.eligible ||
    !sameInputs ||
    !session?.previous ||
    !previous ||
    prepass.prepared.length !== session.keys.length ||
    input.commonSuffix !== prepass.prepared.length - firstChanged - 1
  )
    return null;
  const oldEntry = previous.prepared[firstChanged];
  const entry = prepass.prepared[firstChanged];
  if (oldEntry?.kind !== 'table' || entry?.kind !== 'table') return null;
  // The update compares only the table, so a restyled block above it needs a pagination.
  const update = sameTableLead(previous, prepass, firstChanged)
    ? yield* updateTableTextSteps(
        oldEntry.table,
        entry.table,
        session.previous.pages,
        prepass.contentWidth,
        deps,
        input.pageBand,
        keptOpening,
        input.pageIndexStart
      )
    : null;
  if (!update) {
    if (
      input.canRestore &&
      restoreTableReflow(
        session,
        previous,
        prepass,
        firstChanged,
        input.flowKeys,
        input.pageIndexStart & 1
      )
    )
      return reuseUnchangedLayout(session, revision, lineCounterStart);

    // The full pagination that follows can still reuse every unchanged row, in place or moved
    // by a row inserted, deleted or grown above it. A moved row keeps its old row and cell
    // fields, so reuse proves them against the new structure (`placedRowFieldsHold`).
    offerPreviousRows(entry.table, session.previous.pages);
    return null;
  }
  if (observer) observer.updates += 1;
  carryTableTextUpdate(
    session.previous.pages,
    entry.table.id,
    update.replacements,
    update.textStructure,
    update.lineDelta
  );
  if (!update.textStructure) carryPreviewStarts(update.replacements);
  const reusedPages = update.pages.reduce(
    (count, page, index) => count + Number(page === session.previous!.pages[index]),
    0
  );
  const oldLayout = session.previous;
  session.previous = withContentControlMetadata(
    { ...session.previous, revision, pages: update.pages },
    session.previous
  );
  // updateTableTextSteps proves ordinary text edits and preserves all table occurrences. Only a known
  // change of the drawn paragraphs drops these answers. An update that keeps the column widths
  // does not compare the pages, and it leaves each paragraph in its row.
  if (update.paragraphPagesUnchanged !== false)
    carryTableCaretContexts(oldLayout, session.previous);
  // It replaces only the sheets that hold the table, and it adds no note sheet.
  carryBodyOnlyPages(oldLayout.pages, update.pages);
  if (update.paragraphPagesUnchanged) {
    carryParagraphPageRoutes(oldLayout, session.previous);
    carryFragmentPageRoutes(oldLayout, session.previous);
    for (let index = 0; index < update.pages.length; index++) {
      const before = oldLayout.pages[index]!;
      const after = update.pages[index]!;
      if (before === after) continue;
      carryPageParagraphNames(before, after);
      carryPageTableContributions(before, after);
      carryPageOrder(before, after);
    }
  }
  // w:sectPr (CT_SectPr, ECMA-376 Part 1 §17.6.18) can put the last
  // two blocks on a break page. Keep those dependencies after a row edit,
  // as a complete pagination does. The prepass has not applied them yet.
  session.keys = input.flowKeys;
  session.checkpoints = session.checkpoints.map((mark, index) => {
    // Checkpoints precede their block. A table edit cannot change an earlier checkpoint.
    if (index <= firstChanged) return mark;
    let fragments: (typeof mark.pageFragments)[number][] | undefined;
    for (let at = 0; at < mark.pageFragments.length; at += 1) {
      const fragment = mark.pageFragments[at]!;
      // Only table fragments enter the replacement map. Avoid hashing unrelated paragraphs.
      const replacement = fragment.kind === 'table' ? update.replacements.get(fragment) : undefined;
      if (replacement && replacement !== fragment) {
        fragments ??= mark.pageFragments.slice();
        fragments[at] = replacement;
      }
    }
    if (!fragments && update.lineDelta === 0) return mark;
    return {
      ...mark,
      lineCounter: mark.lineCounter + update.lineDelta,
      pageFragments: fragments ?? mark.pageFragments,
    };
  });
  // Only the section's start count moves the end count here; see `reuseUnchangedLayout`.
  session.endLineCounter =
    lineCounterStart + session.endLineCounter - session.startLineCounter + update.lineDelta;
  session.startLineCounter = lineCounterStart;
  session.stats = {
    placed: 1,
    total: prepass.prepared.length,
    reusedPages,
    fullPasses: session.stats.fullPasses,
  };
  return resultOf(session);
}

/**
 * The first block at or after `from` that is not a kept paragraph whose key changed only in
 * its `w:keepNext` chain (ECMA-376 Part 1 §17.3.1.15): its key before the keep-chain fold
 * matches the previous pass.
 */
function afterKeptHeads(previous: SectionPrepass, prepass: SectionPrepass, from: number): number {
  let index = from;
  while (
    index < prepass.prepared.length &&
    prepass.prepared[index]!.kind === 'paragraph' &&
    previous.prepared[index]?.kind === 'paragraph' &&
    prepass.keepBaseKeys[index] === previous.keepBaseKeys[index]
  )
    index += 1;
  return index;
}
