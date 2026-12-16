import type { TableRowFragmentRecord } from './semantic-records.ts';
import type { SemanticTableRow } from './semantic-table.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import { cellEndMarkHeight } from './table-cell-end-mark.ts';
import { cellContentInsets } from './table-cell-geometry.ts';
import { authoredRowMinimumFloorPt } from './table-row-minimum-insets.ts';
import { loneRestartFloorsRow } from './table-unsized-row-floor.ts';

export interface RowHeightSteps {
  readonly floor: number;
  readonly cells: readonly { readonly additions: readonly number[]; readonly mark: number }[];
}

// The caller admits only horizontal paragraphs without page exclusions,
// lists, cell spacing or occurrence-specific insets. A changed grid,
// measurement source or section context takes a new probe.
// Keep only numeric inputs to the vertical additions of an unbounded row.
// Translating its previous height can round differently at the new origin.
// A w:vMerge continuation (CT_VMerge, §17.4.84) contributes nothing in a
// mixed row. A row made entirely of continuations needs the first-cell rule.
export function rowHeightSteps(
  row: SemanticTableRow,
  placed: TableRowFragmentRecord,
  deps: TableFlowDeps
): RowHeightSteps | undefined {
  if (row.height.rule === 'exact' || loneRestartFloorsRow(row)) return;
  const entries = row.cells.map((cell) => ({ cell, insets: cellContentInsets(cell, true) }));
  const cells: RowHeightSteps['cells'][number][] = [];
  for (const [i, { cell, insets }] of entries.entries()) {
    if (cell.vMergeContinue) continue;
    const content = placed.cells[i]!;
    if (!cell.blocks.length || content.blocks.length !== cell.blocks.length) return;
    // w:tcMar (CT_TcMar, §17.4.68) surrounds the paragraph boxes including
    // applied w:spacing (CT_Spacing, §17.3.1.33). A zero-height paragraph
    // may suppress the cell mark. Borders introduce separate flow steps.
    const additions = [insets.top];
    for (const block of content.blocks) {
      if (
        block.kind !== 'paragraph' ||
        !block.paragraphEnd ||
        block.borders ||
        block.clipToBox ||
        block.anchorDisplacement ||
        !block.lines.length ||
        block.lines[0]!.box.height <= 0
      )
        return;
      additions.push(block.spacing.before);
      for (const line of block.lines) additions.push(line.box.height);
      additions.push(block.spacing.after);
    }
    additions.push(insets.bottom);
    const { x, width } = content.box;
    cells.push({
      additions,
      mark: cellEndMarkHeight(cell, x + width - insets.right - (x + insets.left), deps),
    });
  }
  if (!cells.length) return;
  // Preserve the authored minimum of w:trHeight (CT_Height, §17.4.80).
  const floor =
    row.height.rule === 'atLeast' ? authoredRowMinimumFloorPt(row.height.valuePt, entries) : 0;
  return { floor, cells };
}

export function rowBottomAt(steps: RowHeightSteps, top: number): number | undefined {
  let bottom = top;
  for (const { additions, mark } of steps.cells) {
    let y = top;
    for (const amount of additions) y += amount;
    bottom = Math.max(bottom, y, top + mark);
  }
  if (!Number.isFinite(bottom) || !(bottom > top + 0.001)) return;
  return Math.max(bottom, top + steps.floor);
}
