// The pages near the screen first, for a table edit that paginates the whole table again.
//
// In an AutoFit table (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) a new line in a
// cell can move the column widths and the height of its row (w:tr, CT_Row, §17.4.78) together.
// No earlier page then stands as it was, so the pagination starts at the first row, and in a
// table of hundreds of pages the edit waited for every page above it.
//
// The preview starts at a page start the previous pass recorded just above the screen
// (`TablePageStart`) and paginates with the new widths to the end of the pages near the
// screen. A host shows those pages with the previous pages around them. The flow then goes
// back to its state before the table, and the pass paginates the table from its first row. The
// preview assumes that the rows above keep their heights. When they do not, the pages move once
// the pass ends. The preview decides nothing in that pass: only its pages leave this module.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { FlowCheckpoint } from './layout-session.ts';
import type { LayoutProgress, LayoutSteps } from './layout-steps.ts';
import { furnitureWaits } from './published-story-projections.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import type { PageRecord, TableFragmentRecord } from './semantic-records.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import { readTableStructure } from './semantic-table.ts';
import { autofitContextOf } from './table-autofit-widths.ts';
import type { TableFlowPlacementResult } from './table-flow-cursor.ts';
import {
  previewPageStart,
  resumeAtPageStart,
  type TablePageStart,
  type TableRestart,
} from './table-page-restart.ts';
import { holdPreviousRows } from './table-row-placement-reuse.ts';

/** Fewer pages than this above the screen are cheaper to paginate than to preview. */
const MIN_SKIPPED_PAGES = 12;
/** The furthest page above the screen a preview starts at. */
const MAX_LEAD_PAGES = 8;
/** More pages than this near the screen are not a screen: no host asked for a first part. */
const MAX_NEAR_PAGES = 24;

let observer: { previews: number } | null = null;

/** @internal Counts the previews shown, for tests that need one. */
export function tableEditPreviewTestRecorder(): { readonly previews: number; dispose(): void } {
  const counts = { previews: 0 };
  observer = counts;
  return {
    get previews() {
      return counts.previews;
    },
    dispose() {
      if (observer === counts) observer = null;
    },
  };
}

export interface TablePreviewPlan extends TableRestart {
  /** The last page near the screen, in the pages of the pass. */
  readonly lastNear: number;
}

/** The first and last page near the screen in the run of the table's pages, or null. */
function nearPages(
  pages: readonly PageRecord[],
  first: number,
  tableId: string,
  pageIndexStart: number
): { readonly from: number; readonly to: number } | null {
  let from = -1;
  for (let at = first; at < pages.length; at += 1) {
    if (!tableFragmentOn(pages[at]!, tableId)) return null;
    const near = !furnitureWaits(pageIndexStart + at);
    // The page after the last one near the screen holds the table too.
    if (from >= 0 && !near) return { from, to: at - 1 };
    if (near && from < 0) from = at;
    if (from >= 0 && at - from >= MAX_NEAR_PAGES) return null;
  }
  return null;
}

function tableFragmentOn(page: PageRecord, tableId: string): TableFragmentRecord | undefined {
  return page.fragments.find(
    (item): item is TableFragmentRecord => item.kind === 'table' && item.tableId === tableId
  );
}

/** The first child of `after` that `before` does not hold at the same place. */
function firstChangedChild(before: OoxmlElement, after: OoxmlElement): string | undefined {
  const index = after.children.findIndex((child, at) => child !== before.children[at]);
  return after.children[index]?.id;
}

/** Where a preview of the edited table `entry` starts and ends, or null for none. */
export function planTablePreview(input: {
  readonly entry: PreparedBlock | undefined;
  readonly previous: PreparedBlock | undefined;
  /** The flow before the table in the previous pass. */
  readonly before: FlowCheckpoint | undefined;
  readonly pages: readonly PageRecord[];
  readonly pageIndexStart: number;
  readonly width: number;
  readonly deps: TableFlowDeps;
}): TablePreviewPlan | null {
  const { entry, previous, before, pages, deps } = input;
  if (entry?.kind !== 'table' || previous?.kind !== 'table' || !before) return null;
  const { table } = entry;
  if (previous.table.id !== table.id) return null;
  const first = before.pageCount;
  if (pages.length - first <= MIN_SKIPPED_PAGES) return null;
  const near = nearPages(pages, first, table.id, input.pageIndexStart);
  if (!near || near.from - first <= MIN_SKIPPED_PAGES) return null;
  const changedId = firstChangedChild(previous.table, table);
  if (changedId === undefined) return null;
  const structure = readTableStructure(
    table,
    input.width,
    0,
    deps.styleCascade,
    deps.displayMode,
    deps.revisionAuthorFilter,
    deps.compatibilityMode,
    autofitContextOf(deps)
  );
  if (!structure || structure.float) return null;
  // Rows are compared by their nodes: an edit keeps every other row's node.
  const changed = structure.rows.findIndex((row) => row.id === changedId);
  if (changed < 0) return null;
  for (let at = near.from; at > first && near.from - at <= MAX_LEAD_PAGES; at -= 1) {
    const fragment = tableFragmentOn(pages[at]!, table.id)!;
    const start: TablePageStart | undefined = previewPageStart(fragment);
    if (!start || start.rowIndex > changed || pages[at]!.fragments[0] !== fragment) continue;
    const opening = fragment.rows.find((row) => !row.isHeaderRepeat);
    if (!opening || structure.rows[start.rowIndex]?.id !== opening.id) continue;
    const ordinals = new Map<string, number>();
    for (let row = 0; row < start.rowIndex; row += 1) ordinals.set(structure.rows[row]!.id, row);
    return { ...resumeAtPageStart(start, before, at, ordinals, deps), lastNear: near.to };
  }
  return null;
}

/**
 * Paginate from the start of `plan` to the last page near the screen, and report those pages
 * with the previous ones around them. `restore` puts the flow back before the table: it runs
 * whatever the pagination does.
 */
export function* tablePreviewSteps(input: {
  readonly plan: TablePreviewPlan;
  readonly table: OoxmlElement;
  readonly previous: readonly PageRecord[];
  readonly paginate: () => LayoutSteps<TableFlowPlacementResult>;
  readonly restore: () => void;
}): LayoutSteps<void> {
  const { plan, previous } = input;
  const offerAgain = holdPreviousRows(input.table);
  let shown: PageRecord[] | undefined;
  const steps = input.paginate();
  try {
    for (;;) {
      const next = steps.next();
      // A table that ends near the screen has content after it that no preview places.
      if (next.done) break;
      const pages = (next.value as LayoutProgress | undefined)?.pages;
      if (!pages || pages.length <= plan.lastNear) continue;
      const count = plan.lastNear + 1;
      shown = [...pages.slice(0, count), ...previous.slice(count)];
      break;
    }
  } catch {
    // Rows the whole pagination places can fail here: it alone decides what the table does.
    shown = undefined;
  } finally {
    steps.return({ outOfFlow: false });
    plan.restoreBudgets();
    offerAgain();
    input.restore();
  }
  if (!shown) return;
  if (observer) observer.previews += 1;
  yield { pages: shown, screenReady: true };
}
