// Where a dragged table can land: above each paragraph or table of its story, at the top of
// that block's first painted fragment. The slots are the gaps of a key step
// (`surface-table-move-gaps.ts`), so a drop can land between two paragraphs of a block-level
// content control (`w:sdt`, ECMA-376 §17.5.2.29), and never inside locked content.

import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { BlockFragmentRecord, LayoutBox, SemanticLayout } from '../layout/semantic-records.ts';
import { tableMoveGaps } from './surface-table-move-gaps.ts';

/** A slot in sheet space: `origin` (the content box of the page or story) plus `x`/`y`. */
export interface TableDropSlot {
  /** The block the table moves before. */
  readonly beforeBlockId: string;
  /** True where a drop leaves the table in place. */
  readonly stays: boolean;
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly origin: LayoutBox;
}

/** Every slot the table could move to, including the two that leave it where it is. */
export function tableDropSlots(
  layout: SemanticLayout,
  part: OoxmlPart,
  tableId: string
): TableDropSlot[] {
  const gaps = tableMoveGaps(part, tableId);
  if (!gaps) return [];
  // Keyed by the painted leaf. The table's own top and the leaf below it leave it in place.
  const stays = new Map<string, { readonly before: string; readonly stays: boolean }>([
    [tableId, { before: tableId, stays: true }],
  ]);
  gaps.leaves.forEach((leaf, at) => {
    if (leaf.landingGuarded) return;
    stays.set(leaf.id, { before: leaf.beforeBlockId, stays: at === gaps.current });
  });
  const slots: TableDropSlot[] = [];
  const visit = (
    fragments: readonly BlockFragmentRecord[],
    pageIndex: number,
    origin: LayoutBox
  ): void => {
    for (const fragment of fragments) {
      const id = fragment.kind === 'paragraph' ? fragment.paragraphId : fragment.tableId;
      const slot = stays.get(id);
      if (fragment.fragmentIndex === 0 && slot !== undefined) {
        const { x, y, width } = fragment.box;
        slots.push({
          beforeBlockId: slot.before,
          stays: slot.stays,
          pageIndex,
          x,
          y,
          width,
          origin,
        });
      }
      if (fragment.kind === 'table') {
        for (const row of fragment.rows) {
          for (const cell of row.cells) visit(cell.blocks, pageIndex, origin);
        }
      }
    }
  };
  layout.pages.forEach((page, pageIndex) => {
    visit(page.fragments, pageIndex, page.contentBox);
    for (const story of [page.header, page.footer]) {
      if (story) visit(story.fragments, pageIndex, story.box);
    }
  });
  return slots;
}

/**
 * The slot nearest a sheet-space point. Slots whose line spans the pointer's x come first, so
 * in a multi-column section the drop stays in the column under the pointer.
 */
export function nearestTableDropSlot(
  slots: readonly TableDropSlot[],
  sheetX: number,
  sheetY: number,
  pageOffsetX: (pageIndex: number) => number
): TableDropSlot | null {
  const left = (slot: TableDropSlot) => slot.origin.x + slot.x + pageOffsetX(slot.pageIndex);
  /** Out of column ranks after every in-column slot; within a rank, nearer wins. */
  const rank = (slot: TableDropSlot): readonly [number, number] => {
    const dy = Math.abs(slot.origin.y + slot.y - sheetY);
    const from = left(slot);
    if (sheetX >= from && sheetX <= from + slot.width) return [0, dy];
    const dx = Math.min(Math.abs(sheetX - from), Math.abs(sheetX - from - slot.width));
    return [1, Math.hypot(dx, dy)];
  };
  let best: TableDropSlot | null = null;
  let bestRank: readonly [number, number] = [2, 0];
  for (const slot of slots) {
    const [tier, distance] = rank(slot);
    if (tier < bestRank[0] || (tier === bestRank[0] && distance < bestRank[1])) {
      best = slot;
      bestRank = [tier, distance];
    }
  }
  return best;
}
