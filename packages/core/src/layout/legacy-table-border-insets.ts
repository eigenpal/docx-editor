import type { SemanticTableCell, SemanticTableRow } from './semantic-table.ts';
import { borderExtentPt, type TableBorderSide } from './table-borders.ts';
import { tableRowReuseEnabled } from './table-structure-rows.ts';

/**
 * ECMA-376 Part 1, 17.4.50 w:tblInd (CT_TblWidth) locates the table.
 * In measured legacy layouts a single w:start border (CT_Border, 17.4.33
 * and 17.4.36) splits at a whole twip. The grid moves out by the larger
 * half. The text clears the smaller half. Keep the painted stroke intact.
 */
function halfTwips(rule: TableBorderSide | undefined): number | undefined {
  if (rule?.state !== 'edge' || rule.style !== 'single' || rule.line) return undefined;
  return borderExtentPt(rule) * 10;
}

/** Only a single rule changes its outer reservation. */
export function legacyOuterHalfPt(rule: TableBorderSide | undefined, otherwise: number): number {
  const half = halfTwips(rule);
  return half === undefined ? otherwise : Math.ceil(half) / 20;
}

// w:tcMar (CT_TcMar, 17.4.68) overrides w:tblCellMar (CT_TblCellMar,
// 17.4.42). When the margin already clears the stroke, keep the cell.
function innerRule(cell: SemanticTableCell): SemanticTableCell {
  if (!cell.centeredSideRules && !cell.legacyContentAlignment) return cell;
  const borders = cell.insetBorders ?? cell.contentBorders ?? cell.borders;
  const left = borders.left;
  const half = halfTwips(left);
  if (
    left.state !== 'edge' ||
    half === undefined ||
    Number.isInteger(half) ||
    cell.margins.left * 20 >= half
  )
    return cell;
  // The shared content-inset calculation halves a centered rule. Only
  // its read-only inset view uses twice the reserved inner half.
  const widthPt = Math.floor(half) / 10;
  return {
    ...cell,
    insetBorders: { ...borders, left: { ...left, widthPt, sizePt: widthPt } },
  };
}

const measured = new WeakMap<SemanticTableRow, SemanticTableRow>();

export function withLegacyInnerRules(row: SemanticTableRow): SemanticTableRow {
  const known = tableRowReuseEnabled() ? measured.get(row) : undefined;
  if (known) return known;
  let cells: SemanticTableCell[] | undefined;
  for (const [i, cell] of row.cells.entries()) {
    const next = innerRule(cell);
    if (next !== cell) (cells ??= row.cells.slice())[i] = next;
  }
  const result = cells ? { ...row, cells } : row;
  if (tableRowReuseEnabled()) measured.set(row, result);
  return result;
}
