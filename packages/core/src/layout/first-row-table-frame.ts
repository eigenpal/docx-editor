import type { SemanticTableCell, SemanticTableRow } from './semantic-table.ts';
import { borderExtentPt, type TableBorderSide } from './table-borders.ts';

type Rows = readonly SemanticTableRow[];

const frames = new WeakMap<Rows, { columns: number; value: number | undefined }>();

function plainRulePt(side: TableBorderSide): number | undefined {
  if (side.state !== 'edge' || side.style !== 'single' || side.line || !(side.widthPt > 0))
    return undefined;
  return borderExtentPt(side);
}

const sidesOf = (cell: SemanticTableCell) => cell.contentBorders ?? cell.borders;

function readFrame(rows: Rows, columns: number): number | undefined {
  const opening = rows[0];
  const first = opening?.cells[0];
  const last = opening?.cells.at(-1);
  if (!first || !last) return undefined;
  const width = plainRulePt(sidesOf(first).left);
  if (width === undefined || plainRulePt(sidesOf(last).right) !== width) return undefined;

  // A frame around other dividers, the same in every row, is not a first-row frame.
  let differs = opening!.cells.every((cell) => {
    const { left, right } = sidesOf(cell);
    return plainRulePt(left) === width && plainRulePt(right) === width;
  });
  for (const row of rows) {
    const start = row.cells[0];
    const end = row.cells.at(-1);
    // Rows that skip grid columns keep their own geometry.
    if (start?.gridColumn !== 0 || !end || end.gridColumn + end.gridSpan !== columns)
      return undefined;
    // A vertical merge continuation shows the rules of the cell that starts the merge.
    differs ||=
      (!start.vMergeContinue && plainRulePt(sidesOf(start).left) !== width) ||
      (!end.vMergeContinue && plainRulePt(sidesOf(end).right) !== width);
  }
  return differs ? width : undefined;
}

/**
 * The outer rule that sizes and places a table whose rows have different side rules, or
 * `undefined` when the first row has no such rule.
 *
 * An AutoFit w:tblLayout (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) with an automatic
 * w:tblW (CT_TblWidth, §17.4.63) takes one frame for the shared w:tblGrid (CT_TblGrid,
 * §17.4.48). When both outer rules of the first row are single rules of one width, they set
 * that frame. The w:tcBorders (CT_TcBorders, §17.4.66) of a later row change only what that
 * row paints. The caller checks the table shape and handles rules that are uniform.
 */
export function firstRowFrameRulePt(rows: Rows, columns: number): number | undefined {
  const known = frames.get(rows);
  if (known?.columns === columns) return known.value;
  const value = readFrame(rows, columns);
  frames.set(rows, { columns, value });
  return value;
}

/** Carry the answer when a row copy changes only its side-rule layout flags. */
export function carryFirstRowFrame(source: Rows, copy: Rows): void {
  const known = frames.get(source);
  if (known) frames.set(copy, known);
}
