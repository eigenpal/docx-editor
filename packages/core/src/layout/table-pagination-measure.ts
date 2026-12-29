// A w:tblpPr table (CT_TblPPr, ECMA-376 Part 1 §17.4.57) needs the
// height of the whole table, but only the opening needs the line positions.
import type { TableRowFragmentRecord } from './semantic-records.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { measuringFlowDeps } from './table-probe-deps.ts';
import {
  createTableBorderOwnershipBudget,
  createTableVMergeResolveBudget,
  layoutRowFragment,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import { placeTableRows } from './table-unpaginated-layout.ts';
import { inlineCellParagraph } from './table-row-probe-reuse.ts';
import { rowBottomAt, rowHeightSteps, type RowHeightSteps } from './table-row-height-steps.ts';
import { tableMeasureSeed, tableWidthReuseScope } from './table-width-reuse-scope.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

// A nested w:tr (CT_Row, §17.4.78) cannot split. Vertical alignment
// translates its contents without changing any row or line heights.
export function tallestRowPiece(row: TableRowFragmentRecord): number {
  let height = -Infinity;
  for (const cell of row.cells) {
    for (const block of cell.blocks) {
      if (block.kind === 'table') {
        for (const nested of block.rows) {
          height = Math.max(height, nested.box.height, tallestRowPiece(nested));
        }
      } else {
        for (const line of block.lines) height = Math.max(height, line.box.height);
      }
    }
  }
  return height;
}

interface RowMeasure {
  readonly steps?: RowHeightSteps;
  readonly scope: string;
  readonly columns: readonly number[];
  readonly top: number;
  readonly bottom: number;
  readonly tallest: number;
}

// Retain numbers only. A different origin can change rounding, so
// replay the vertical additions or take a fresh measurement there.
const rowMeasures = new WeakMap<SemanticTableRow, RowMeasure>();

function simpleRow(row: SemanticTableRow, deps: TableFlowDeps): boolean {
  return (
    !deps.tableTopLeads?.has(row.id) &&
    row.cells.every(
      (cell) =>
        cell.textDirection === 'horizontal' &&
        cell.blocks.every(
          (block) =>
            !deps.listItems?.has(block.id) &&
            block.id !== deps.documentFirstParagraphId &&
            inlineCellParagraph(block)
        )
    )
  );
}

/** Page breaks need no paint borders, row ordinals or column hit targets. */
export function measureTableForPagination(
  structure: SemanticTableStructure,
  source: TableFlowDeps,
  room?: number
) {
  const { rows, columnWidthsPt, cellSpacingPt } = structure;
  const deps: TableFlowDeps = {
    ...measuringFlowDeps(source, false),
    onCellBreakKey: undefined,
    borderOwnershipBudget: createTableBorderOwnershipBudget(),
    vMergeResolveBudget: createTableVMergeResolveBudget(),
  };
  // Only the registered outer section flow proves the measurement producer,
  // drawings, projections, numbering, field ranges and style inputs.
  const canStore =
    room !== undefined &&
    tableBordersCollapse(structure) &&
    !deps.cellContentInsets &&
    !deps.cellMinimumContentInsets;
  const scope = canStore ? tableWidthReuseScope(source) : undefined;
  const seed = scope ?? (canStore ? tableMeasureSeed(source) : undefined);
  // Rebuilt grids can have the same widths. Compare each prior grid once.
  const equalGrids = new Map<readonly number[], boolean>();
  function sameColumns(previous: readonly number[]) {
    if (previous === columnWidthsPt) return true;
    let same = equalGrids.get(previous);
    if (same === undefined) {
      same =
        previous.length === columnWidthsPt.length &&
        previous.every((width, i) => width === columnWidthsPt[i]);
      equalGrids.set(previous, same);
    }
    return same;
  }
  const first = room === undefined ? -1 : rows.findIndex((row) => !row.isHeader);
  let tallest = -Infinity;

  // Keep the w:tblHeader prefix (CT_OnOff, §17.4.49), the first body row
  // and the entire row containing the cut. Never end the opening inside a
  // w:vMerge (CT_VMerge, §17.4.84). Its last cell can move the first line.
  function measureRest(index: number, top: number): number | undefined {
    if (
      first < 0 ||
      index <= first ||
      room === undefined ||
      !(top > room + 0.001) ||
      rows[index]!.cells.some((cell) => cell.vMergeContinue)
    )
      return;
    for (let i = index; i < rows.length; i++) {
      const row = rows[i]!;
      const key = seed && simpleRow(row, deps) ? seed : undefined;
      const last = scope && key && rowMeasures.get(row);
      if (last && last.scope === key && sameColumns(last.columns)) {
        const bottom = last.top === top ? last.bottom : last.steps && rowBottomAt(last.steps, top);
        if (bottom !== undefined) {
          tallest = Math.max(tallest, last.tallest);
          top = bottom;
          continue;
        }
      }
      const placed = layoutRowFragment(row, columnWidthsPt, 0, top, false, 0, deps, cellSpacingPt);
      const height = tallestRowPiece(placed.record);
      if (key) {
        const steps = rowHeightSteps(row, placed.record, deps);
        rowMeasures.set(row, {
          ...(steps && rowBottomAt(steps, top) === placed.bottom ? { steps } : {}),
          scope: key,
          columns: columnWidthsPt,
          top,
          bottom: placed.bottom,
          tallest: height,
        });
      }
      tallest = Math.max(tallest, height);
      top = placed.bottom;
    }
    return top;
  }

  const result = placeTableRows(
    structure,
    0,
    0,
    0,
    deps,
    'pagination',
    undefined,
    Infinity,
    room === undefined ? undefined : measureRest
  );
  return { rows: result.rows, box: { height: result.bottom }, tallest };
}
