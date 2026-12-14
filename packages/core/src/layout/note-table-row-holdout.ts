// The hold-out for a table row that a footnote reserve moved to the next page.

import { bodyCursorBottomPt } from './note-fragment-geometry.ts';
import { layoutNoteCached } from './note-layout.ts';
import type { HoldOutArgs, HoldOutRef } from './note-reserve-holdout.ts';
import { noteColumnBudgetPt, RESERVE_BOUNDARY_BACKOFF_PT } from './note-reserves.ts';
import { splitNoteHead, TABLE_ROW_SPLIT_NOTE_MIN_LINES } from './note-eviction-guard.ts';
import {
  canLeaveOpeningRow,
  referencePairTop,
  rowKeepsWithNext,
  rowOwnsReference,
  stacksInOneColumn,
  tableReferenceRowBand,
  type TableReferenceRowBand,
} from './note-table-reference-band.ts';
import { isOutOfFlowFragment } from './fragment-flow.ts';
import type { PageRecord, TableFragmentRecord } from './semantic-records.ts';

/**
 * Reserve (pt) `bodyPage` must keep so the table row that opens `nextPage` stays there.
 *
 * The row counterpart of the paragraph hold-out ({@link holdOutReserveNeed}). A reserve evicts
 * the opening row after an independent paragraph, a body row after another row,
 * or a split paragraph and its blank line below a kept heading. Without the
 * reference the source page can release the reserve and pull that content back.
 * Hold it out only when a repeat would evict it again.
 *
 * Both pages must stack in one column. The next page must open with the
 * displaced content. Rows ahead of the reference row return on their own, so
 * a later reference row holds nothing. A source page whose own notes leave no room for the
 * row down to its first band bottom needs no reserve to keep the row out. A note the
 * eviction guard would split anyway (taller than the note column minus the header rows and
 * the row above its reference) does not count.
 *
 * The return replays the eviction guard with the row below the source page's body and its
 * band as the next page reports it: the lowest legal split that keeps the reference line in a
 * row that can continue below it ({@link referenceRowCut}), else the whole row. The hold
 * stands only when a note would evict the row again.
 */
export function tableRowHoldOutNeed(
  args: HoldOutArgs,
  bodyPage: PageRecord,
  nextPage: PageRecord,
  table: TableFragmentRecord,
  candidates: readonly HoldOutRef[]
): number {
  if (!stacksInOneColumn(bodyPage) || !stacksInOneColumn(nextPage)) return 0;
  const row = table.rows.find((candidate) => !candidate.isHeaderRepeat);
  if (!row) return 0;
  if (table.fragmentIndex === 0) {
    if (row.isContinuation || !canLeaveOpeningRow(bodyPage.fragments.at(-1))) return 0;
  } else {
    const tail = lastInFlowFragment(bodyPage);
    if (tail?.kind !== 'table' || tail.tableId !== table.tableId) return 0;
    const above = tail.rows.at(-1);
    if (!above || above.isHeaderRepeat || above.isHeaderRow || rowKeepsWithNext(above)) return 0;
    if (row.isContinuation) {
      const heading = tail.rows.at(-2);
      if (
        above.id !== row.id ||
        !above.hasContinuation ||
        above.isContinuation ||
        row.hasContinuation ||
        !heading ||
        heading.isHeaderRow ||
        !rowKeepsWithNext(heading) ||
        !candidates.some((ref) => referencePairTop(row, ref) !== null)
      )
        return 0;
    }
  }
  const pulled: { readonly ref: HoldOutRef; readonly band: TableReferenceRowBand }[] = [];
  for (const ref of candidates) {
    if (!rowOwnsReference(row, ref)) continue;
    const band = tableReferenceRowBand(nextPage, table, ref, args.opts.compatibilityMode);
    if (band === null || band === 'table' || band.row !== row) return 0;
    pulled.push({ ref, band });
  }
  if (pulled.length === 0) return 0;

  const contentHeight = bodyPage.contentBox.height;
  const bodyBottom = bodyCursorBottomPt(bodyPage);
  const slack = contentHeight - bodyBottom;
  // The least of the row that can return with a reference: down to its first band bottom
  // (the reference line in a row that continues below it, else the whole row). A page whose
  // own notes leave no room for that needs no reserve to keep the row out, and publishing
  // one for every naturally full page would churn the reserve fingerprints.
  let seat = Number.POSITIVE_INFINITY;
  for (const { band } of pulled) seat = Math.min(seat, band.bottom - row.box.y);
  if (slack - args.existingAreaHeight < seat - 0.001) return 0;

  const columnBudget = noteColumnBudgetPt(contentHeight, args.plainSeparatorHeight);
  const fullNoteColumn = Math.max(0, contentHeight - args.plainSeparatorHeight);
  const area = args.existingAreaHeight > 0 ? args.existingAreaHeight : args.plainSeparatorHeight;
  let stacked = 0;
  let evicts = false;
  for (const { ref, band } of pulled) {
    const laid = layoutNoteCached(
      args.footnotesPart,
      ref.noteId,
      bodyPage.contentBox.width,
      args.opts,
      args.noteLayoutCache
    );
    if (!laid) continue;
    if (laid.flowHeight > columnBudget - (band.bottom - band.blockTop) + 0.001) continue;
    // The guard's room on return: below the band, under the source page's notes.
    const room = Math.max(
      0,
      contentHeight - (bodyBottom + band.bottom - row.box.y) - area - stacked
    );
    if (laid.flowHeight <= room + 0.001) {
      stacked += laid.flowHeight;
      continue;
    }
    const head = splitNoteHead(laid, room, fullNoteColumn);
    if (head.lines < TABLE_ROW_SPLIT_NOTE_MIN_LINES) {
      evicts = true;
      break;
    }
    stacked += head.height;
  }
  // Backed off like the eviction reserve, so the body budget lands inside the row.
  return evicts ? Math.max(0, slack - RESERVE_BOUNDARY_BACKOFF_PT) : 0;
}

function lastInFlowFragment(page: PageRecord): PageRecord['fragments'][number] | undefined {
  for (let index = page.fragments.length - 1; index >= 0; index -= 1) {
    const fragment = page.fragments[index]!;
    if (isOutOfFlowFragment(fragment)) continue;
    if (fragment.kind === 'paragraph' && fragment.positionedFrame) continue;
    return fragment;
  }
  return undefined;
}
