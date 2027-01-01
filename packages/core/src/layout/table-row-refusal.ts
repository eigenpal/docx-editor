// The refusals of a body row that no page can take (`table-flow-pagination.ts`).

import {
  MAX_TABLE_ROW_FRAGMENTS,
  TablePaginationError,
  type LayoutRowBoundedResult,
} from './semantic-table-layout.ts';
import type { SemanticTableRow } from './semantic-table.ts';

/** Refuse a row that continues over more pages than a row may have. */
export function requireFragmentCount(row: SemanticTableRow, fragments: number): void {
  if (fragments > MAX_TABLE_ROW_FRAGMENTS) {
    throw new TablePaginationError(
      'table-row-fragment-limit',
      `Table row ${row.id} exceeded ${MAX_TABLE_ROW_FRAGMENTS} page fragments`
    );
  }
}

/** The refusal for a row whose repeated header rows fill a fresh page. */
export function noRoomBelowRepeatError(row: SemanticTableRow): TablePaginationError {
  return new TablePaginationError(
    'table-row-overheight',
    `Table row ${row.id} cannot fit after repeated header rows`
  );
}

/** Refuse a part of a split row that placed nothing on its page, or runs past `bottom`. */
export function requirePlacedPart(
  row: SemanticTableRow,
  placed: LayoutRowBoundedResult,
  bottom: number
): void {
  if (!placed.fitted) {
    throw new TablePaginationError(
      placed.nestedSplitBlocked ? 'table-row-split-unsupported' : 'table-row-overheight',
      placed.nestedSplitBlocked
        ? `Table row ${row.id} contains a nested table taller than the page content box`
        : `Table row ${row.id} has content that cannot fit a page content box`
    );
  }
  if (placed.bottom > bottom + 0.001) {
    throw new TablePaginationError(
      'table-row-overheight',
      `Table row ${row.id} overflowed the page content box`
    );
  }
}
