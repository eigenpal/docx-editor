// The bottom margin of a vertically merged cell.
//
// Each cell of a row takes the largest bottom margin of its row (`raiseRowMargins`). The
// content of a vertically merged cell (`w:vMerge`, ECMA-376 Part 1 §17.4.84, `CT_VMerge`)
// ends in the last row of the merge. So its bottom margin (`w:tcMar` §17.4.68, `CT_TcMar`;
// `w:bottom` §17.4.2, `CT_TblWidth`) is the largest bottom margin of that last row. A larger
// bottom margin in the first row of the merge adds no space below the merged content.

import type { SemanticTableRow } from './semantic-table.ts';
import { resolveVMergeSpans } from './table-vmerge.ts';

type Cell = SemanticTableRow['cells'][number];

/** One copy per input row and margin signature, so a resolve that reuses a row reuses its copy. */
const copies = new WeakMap<
  SemanticTableRow,
  { readonly key: string; readonly row: SemanticTableRow }
>();

function largestBottom(row: SemanticTableRow): number {
  let bottom = 0;
  for (const cell of row.cells) bottom = Math.max(bottom, cell.margins.bottom);
  return bottom;
}

/**
 * `rows` with the bottom margin of each merge head taken from the last row of its merge.
 * Returns `rows` itself when no head changes.
 */
export function withMergedCellBottomMargins(rows: SemanticTableRow[]): SemanticTableRow[] {
  if (!rows.some((row) => row.cells.some((cell) => cell.vMergeContinue))) return rows;
  const spans = resolveVMergeSpans(rows);
  let out: SemanticTableRow[] | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const bottoms: (number | null)[] = row.cells.map((cell) => {
      const span = spans.get(cell.id) ?? 1;
      if (span <= 1 || cell.vMergeContinue) return null;
      const bottom = largestBottom(rows[Math.min(rows.length - 1, index + span - 1)]!);
      return bottom === cell.margins.bottom ? null : bottom;
    });
    if (bottoms.every((bottom) => bottom === null)) continue;
    const key = bottoms.join(',');
    let copy = copies.get(row);
    if (copy?.key !== key) {
      const cells: Cell[] = row.cells.map((cell, cellIndex) => {
        const bottom = bottoms[cellIndex];
        return bottom == null ? cell : { ...cell, margins: { ...cell.margins, bottom } };
      });
      copy = { key, row: { ...row, cells } };
      copies.set(row, copy);
    }
    out ??= [...rows];
    out[index] = copy.row;
  }
  return out ?? rows;
}
