// The page order of a table whose column widths changed (`table-width-update.ts`), with a
// pause after each page.
//
// One letter in an AutoFit cell (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) can
// move every column edge of a table that fills hundreds of pages. The pages with the edit and
// the pages near the screen are placed first. A host can then show them, with the previous
// pages after them, and place the others in short tasks. The update stays all or nothing: a
// page that refuses ends it, and the caller runs the full pagination.

import { carryBlockMetadataIdentity } from './block-metadata-identity.ts';
import { carryBodyReviewAnchors } from './body-review-anchors.ts';
import type { LayoutSteps } from './layout-steps.ts';
import { markTableWithoutListMarkers } from './list-marker-reuse.ts';
import { furnitureWaits } from './published-story-projections.ts';
import type { BlockFragmentRecord, PageRecord, TableFragmentRecord } from './semantic-records.ts';
import { withBudgetProof } from './table-budget-proof.ts';
import { markHorizontalTableFragment } from './table-cell-text-direction.ts';

/** Edited pages away from the screen that go first: they decide most refusals. */
const EDITED_PAGES_FIRST = 4;
/** Fewer pages than this left are cheaper to place now than to show in two steps. */
const MIN_LATER_PAGES = 8;

export interface TableWidthFragments {
  readonly pages: readonly PageRecord[];
  /** The table's fragments, by the index of their page in `pages`. */
  readonly fragments: ReadonlyMap<number, readonly TableFragmentRecord[]>;
  /** The number the document gives to the first of `pages`, less one. */
  readonly pageIndexStart: number;
  /** Whether a fragment holds a row with changed content. */
  edited(fragment: TableFragmentRecord): boolean;
  /** Place one fragment again, or null to refuse the update. */
  place(fragment: TableFragmentRecord): TableFragmentRecord | null;
  /** Whether the replacement of a fragment keeps its attribution and its drawings. */
  keepsMetadata(fragment: TableFragmentRecord): boolean;
  /** The edit changed text values only, so every page keeps its block metadata. */
  readonly textOnly: boolean;
}

export interface PlacedTableWidths {
  readonly pages: readonly PageRecord[];
  readonly replacements: ReadonlyMap<BlockFragmentRecord, BlockFragmentRecord>;
}

function pageOrder(input: TableWidthFragments): { order: number[]; first: number } {
  const near: number[] = [];
  const edited: number[] = [];
  const rest: number[] = [];
  for (const [pageIndex, fragments] of input.fragments) {
    const holdsEdit = fragments.some((fragment) => input.edited(fragment));
    if (!furnitureWaits(input.pageIndexStart + pageIndex)) {
      if (holdsEdit) near.unshift(pageIndex);
      else near.push(pageIndex);
    } else if (holdsEdit && edited.length < EDITED_PAGES_FIRST) edited.push(pageIndex);
    else rest.push(pageIndex);
  }
  return { order: [...edited, ...near, ...rest], first: edited.length + near.length };
}

export function* placeTableWidthsSteps(
  input: TableWidthFragments
): LayoutSteps<PlacedTableWidths | null> {
  const { pages } = input;
  const { order, first } = pageOrder(input);
  const replacements = new Map<BlockFragmentRecord, BlockFragmentRecord>();
  // Each page record is built once. The pages shown first are then the final ones, and a host
  // does not paint them again.
  const next = pages.slice();
  for (const [at, pageIndex] of order.entries()) {
    const page = pages[pageIndex]!;
    const own = input.fragments.get(pageIndex)!;
    for (const fragment of own) {
      const replacement = input.place(fragment);
      if (!replacement) return null;
      // Every cell, header rows included, is horizontal and holds paragraphs only, so no row
      // of the replacement reads bottom to top.
      markHorizontalTableFragment(replacement);
      markTableWithoutListMarkers(replacement);
      replacements.set(fragment, withBudgetProof(replacement, true));
    }
    const fragments = page.fragments.map((fragment) => replacements.get(fragment) ?? fragment);
    const placed = { ...page, fragments };
    const keeps = own.every((fragment) => input.keepsMetadata(fragment));
    if (keeps || input.textOnly) carryBlockMetadataIdentity(page.fragments, fragments);
    if (keeps) carryBodyReviewAnchors(page, placed);
    next[pageIndex] = placed;
    if (at + 1 === first && order.length - first >= MIN_LATER_PAGES)
      yield { pages: next.slice(), screenReady: true };
    else yield;
  }
  return { pages: next, replacements };
}
