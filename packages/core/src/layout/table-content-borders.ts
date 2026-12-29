// Table-level edges participate in measurement even when tcBorders omits them.
// Keep authored borders separate: conflict resolution still needs their provenance.
import {
  borderExtentPt,
  reservedStrokePt,
  resolveTableCellBorderGrid,
  type CellBorderBox,
  type TableBorderBox,
  type TableBorderSide,
  type ResolvedTableBorderEdge,
  type ResolvedCellBorders,
  type BorderGridCell,
} from './table-borders.ts';
import { borderContentInset, ownTopBandWidthPt } from './table-cell-geometry.ts';
import type { SemanticTableRow, SemanticTableCell } from './semantic-table.ts';
import {
  buildColumnOwnershipIndexes,
  ownerAt,
  type ColumnOwnershipIndexes,
} from './table-border-ownership.ts';
import { resolveVMergeSpans } from './table-vmerge.ts';
import { effectiveBorderSide } from './table-border-cascade.ts';

/** Resolve physical coordinates without reversing the stored cell traversal order. */
export function physicalTableRows(
  rows: readonly SemanticTableRow[],
  columns: number,
  bidiVisual: boolean
): readonly SemanticTableRow[] {
  return bidiVisual
    ? rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({
          ...cell,
          margins: { ...cell.margins, left: cell.margins.right, right: cell.margins.left },
          borders: { ...cell.borders, left: cell.borders.right, right: cell.borders.left },
          ...(cell.rowTableBorders
            ? {
                rowTableBorders: {
                  ...cell.rowTableBorders,
                  left: cell.rowTableBorders.right,
                  right: cell.rowTableBorders.left,
                },
              }
            : {}),
          logicalGridColumn: cell.gridColumn,
          gridColumn: Math.max(0, columns - cell.gridColumn - cell.gridSpan),
        })),
      }))
    : rows;
}

/** A w:gridSpan (CT_DecimalNumber, ECMA-376 Part 1, 17.4.17) can cover several
 * cells across a boundary. Check both ends, since rows can omit outer columns. */
function spansSeveralCells(
  row: SemanticTableRow,
  neighbor: number,
  ownership: ColumnOwnershipIndexes
): boolean {
  return row.cells.some(({ gridColumn, gridSpan }) => {
    if (gridSpan < 2) return false;
    const end = gridColumn + gridSpan;
    const first = ownerAt(ownership, neighbor, gridColumn)?.cell;
    const last = ownerAt(ownership, neighbor, end - 1)?.cell;
    return (
      first?.gridColumn === gridColumn &&
      !!last &&
      first !== last &&
      last.gridColumn + last.gridSpan === end
    );
  });
}

/**
 * Clearance each authored ROW reserves above its content, per cell, in points.
 *
 * A collapsed horizontal band is charged entirely to the row BELOW it, at the full width of
 * the widest rule reserved across the boundary, and the row above is charged nothing. Every
 * column's stroke then starts at the shared boundary and runs DOWNWARD by its own width, so
 * a wider rule in one column reaches further into the row below without moving the boundary.
 *
 * `own` is the part of the band that always adds to the top cell margin (`w:tcMar`, CT_TcMar,
 * ECMA-376 Part 1 §17.4.68): the row's widest top rule. A wider `w:bottom` (CT_Border, §17.4.3)
 * of the row above can use that margin. The first row, and a row at a boundary that touches a
 * vertical merge or a `w:tblPrEx` exception, adds its whole band when it has a top rule.
 *
 * Resolved per authored ROW, including rows made of `w:vMerge` continuation cells, which own
 * no content and therefore appear nowhere in the span-scoped content border grid.
 */
function resolveRowTopBands(
  rows: readonly SemanticTableRow[],
  table: TableBorderBox,
  resolved: readonly (readonly ResolvedCellBorders[])[],
  merged: ReadonlyMap<string, number>,
  ownership: ColumnOwnershipIndexes,
  columns: number,
  authoredRows: readonly SemanticTableRow[]
): readonly { readonly band: number; readonly own: number }[] {
  // Painted band width feeding each row, per grid column: the rule published by whichever
  // cell's span ENDS on the boundary above. A suppressed vMerge seam leaves it at zero.
  const bandPt = rows.map(() => new Float64Array(columns));
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    for (let cellIndex = 0; cellIndex < rows[rowIndex]!.cells.length; cellIndex += 1) {
      const cell = rows[rowIndex]!.cells[cellIndex]!;
      if (cell.vMergeContinue) continue;
      const below = rowIndex + (merged.get(cell.id) ?? 1);
      const target = bandPt[below];
      if (!target) continue;
      for (const segment of resolved[rowIndex]![cellIndex]!.edgeSegments ?? []) {
        if (segment.side !== 'bottom') continue;
        const width = borderExtentPt(segment.edge);
        const end = Math.min(segment.gridEnd, columns);
        for (let column = Math.max(0, segment.gridStart); column < end; column += 1)
          target[column] = Math.max(target[column]!, width);
      }
    }
  }
  // One boundary carries one content band, so the row's widest reserve sets it for every
  // cell: the captured mixed-width control charges `m3` and `m6` by their single 4pt column.
  let specialAbove = false;
  let plainAbove = false;
  return rows.map((row, rowIndex) => {
    let widest = 0;
    let ownWidest = 0;
    let repeatedWidest = 0;
    let special = false;
    // No cell has a top margin or takes borders from a `w:tblPrEx` exception.
    let plain = true;
    // Inside w:vMerge (CT_VMerge, ECMA-376 Part 1, 17.4.84), the border grid
    // omits the seam. For clearance, a row that inherits a visible w:top
    // (CT_Border, 17.4.74) or splits or joins cells also clears the preceding
    // member's w:bottom (CT_Border, 17.4.3). So does a row whose aligned continuation
    // repeats that single rule, when neither row has a top margin (w:tcMar, CT_TcMar,
    // 17.4.68) or border exceptions. Otherwise its own top rules suffice.
    const above = rows[rowIndex - 1];
    const shareMergeBand =
      above &&
      merged.size > 0 &&
      row.cells.some((cell) => cell.vMergeContinue) &&
      (row.cells.some((cell) => !cell.vMergeContinue && cell.borders.top.state === 'omitted') ||
        spansSeveralCells(row, rowIndex - 1, ownership) ||
        spansSeveralCells(above, rowIndex, ownership));
    for (let cellIndex = 0; cellIndex < row.cells.length; cellIndex += 1) {
      const cell = row.cells[cellIndex]!;
      if (cell.rowTableBorders || authoredRows[rowIndex]!.cells[cellIndex]!.vMergeContinue)
        special = true;
      if (cell.rowTableBorders || cell.margins.top !== 0) plain = false;
      const mayRepeat = plainAbove && plain && cell.borders.bottom.state === 'edge';
      if (cell.vMergeContinue && (shareMergeBand || mayRepeat)) {
        const member = ownerAt(ownership, rowIndex - 1, cell.gridColumn)?.cell;
        if (member?.gridColumn === cell.gridColumn && member.gridSpan === cell.gridSpan) {
          const extent = borderExtentPt(member.borders.bottom);
          if (shareMergeBand) widest = Math.max(widest, extent);
          else if (sameSingleRule(member.borders.bottom, cell.borders.bottom))
            repeatedWidest = Math.max(repeatedWidest, extent);
        }
      }
      // A row's `w:tblPrEx` (CT_TblPrEx, ECMA-376 §17.4.60) can state `w:tblBorders`
      // (CT_TblBorders, §17.4.39), which replace the table's `w:tblBorders` (§17.4.38) for
      // that row. The rule the row inherits above it is then the exception's `w:insideH`
      // (CT_Border, §17.4.22), or its `w:top` in the first row. A row whose exception clears
      // that rule states no top rule: it reserves only the band a cell or the row above still
      // paints, and that band shares the row's top margin (`own` is zero).
      const rowTable = cell.rowTableBorders ?? table;
      const tableSide = rowIndex === 0 ? rowTable.top : rowTable.insideH;
      const own = ownTopBandWidthPt(cell.borders.top, tableSide);
      ownWidest = Math.max(ownWidest, own);
      widest = Math.max(widest, own);
      const last = Math.min(cell.gridColumn + cell.gridSpan, columns);
      for (let column = cell.gridColumn; column < last; column += 1)
        widest = Math.max(widest, bandPt[rowIndex]?.[column] ?? 0);
    }
    // A later cell can still state a margin or an exception, so decide after the whole row.
    if (plain) widest = Math.max(widest, repeatedWidest);
    const addsWholeBand = rowIndex === 0 || (ownWidest > 0 && (special || specialAbove));
    specialAbove = special;
    plainAbove = plain;
    return { band: widest, own: addsWholeBand ? widest : ownWidest };
  });
}

/**
 * Resolve the same winners as paint before their clearance affects wrapping and row height.
 * `authoredRows` keeps the vertical merges of a caller that resolves `rows` without them.
 */
export function withTableContentBorders(
  rows: readonly SemanticTableRow[],
  table: TableBorderBox,
  columns: number,
  collapsed = true,
  authoredRows = rows
): readonly SemanticTableRow[] {
  if (!collapsed) return separatedContentBorders(rows, table, columns);
  const merged = resolveVMergeSpans(rows);
  // The border grid reads only these fields. A copy of every cell would cost a long table more.
  const grid = rows.map((row) =>
    row.cells.map((cell): BorderGridCell => {
      const mergeRowSpan = merged.get(cell.id) ?? 1;
      const { gridColumn, gridSpan, vMergeContinue, borders, rowTableBorders } = cell;
      return rowTableBorders
        ? { gridColumn, gridSpan, vMergeContinue, borders, mergeRowSpan, rowTableBorders }
        : { gridColumn, gridSpan, vMergeContinue, borders, mergeRowSpan };
    })
  );
  const ownership = buildColumnOwnershipIndexes(grid, columns);
  const resolved = resolveTableCellBorderGrid(grid, table, columns);
  // Continuation cells have no content of their own. Their bottom edge, below the last
  // member, clears the merged head's content box. Their own side borders do not: a merged
  // cell (`w:vMerge`, ECMA-376 Part 1 §17.4.84) takes its side insets from its first row and
  // from the borders its neighbors declare beside the later rows.
  const headById = new Map<string, SemanticTableCell>();
  const headRow = new Map<string, number>();
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    for (const cell of rows[rowIndex]!.cells) {
      if (cell.vMergeContinue) continue;
      headById.set(cell.id, cell);
      headRow.set(cell.id, rowIndex);
      const end = rowIndex + (merged.get(cell.id) ?? 1);
      for (let r = rowIndex + 1; r < end; r++) {
        const owner = ownerAt(ownership, r, cell.gridColumn);
        const continuation = owner && rows[r]?.cells[owner.cellIndex];
        if (continuation?.vMergeContinue) headById.set(continuation.id, cell);
      }
    }
  }
  const boxes = new Map<string, CellBorderBox>();
  const empty = (edge: TableBorderSide): TableBorderSide =>
    edge.state === 'none' ? edge : { state: 'omitted' };
  for (const row of rows)
    for (const cell of row.cells) {
      boxes.set(cell.id, {
        top: empty(cell.borders.top),
        bottom: empty(cell.borders.bottom),
        left: empty(cell.borders.left),
        right: empty(cell.borders.right),
      });
    }
  const sideNeighborBorder = (
    head: SemanticTableCell,
    side: 'left' | 'right',
    row: number
  ): TableBorderSide | null => {
    const column = side === 'left' ? head.gridColumn - 1 : head.gridColumn + head.gridSpan;
    if (column < 0 || column >= columns) return null;
    const owner = ownerAt(ownership, row, column);
    const neighbor = owner && rows[row]?.cells[owner.cellIndex];
    const facing = neighbor && (side === 'left' ? neighbor.borders.right : neighbor.borders.left);
    return facing && facing.state === 'edge' ? facing : null;
  };
  const include = (
    cell: SemanticTableCell,
    side: 'top' | 'left' | 'bottom' | 'right',
    edge: ResolvedTableBorderEdge,
    row?: number
  ) => {
    const head = headById.get(cell.id) ?? cell;
    let candidate: TableBorderSide = { state: 'edge', ...edge };
    if (
      row !== undefined &&
      (side === 'left' || side === 'right') &&
      row > (headRow.get(head.id) ?? row)
    ) {
      // Beside a later member row only the neighbor's own facing border moves the content.
      // The member's own side borders paint there and leave the merged cell's text in place.
      const facing = sideNeighborBorder(head, side, row);
      if (!facing) return;
      candidate = facing;
    }
    const box = boxes.get(head.id)!;
    const shared = side === 'top' || side === 'bottom';
    // One content rectangle must clear every incident interval, not just the interval
    // whose border has the largest conflict weight (a lighter rule can have the wider band).
    if (
      box[side].state !== 'edge' ||
      borderContentInset(head.margins[side], candidate, shared, !shared) >
        borderContentInset(head.margins[side], box[side], shared, !shared)
    ) {
      boxes.set(head.id, { ...box, [side]: candidate });
    }
  };
  let closingRule: Extract<TableBorderSide, { state: 'edge' }> | undefined;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r]!.cells.length; c++) {
      const cell = rows[r]!.cells[c]!;
      for (const segment of resolved[r]![c]!.edgeSegments ?? []) {
        if (segment.side === 'left' || segment.side === 'right') {
          // Equal winners join across rows, so one segment can stand beside several members.
          for (let row = segment.gridStart; row < segment.gridEnd; row++)
            include(cell, segment.side, segment.edge, row);
        } else include(cell, segment.side, segment.edge);
        if (segment.side === 'right') {
          const column = cell.gridColumn + cell.gridSpan;
          for (let neighborRow = segment.gridStart; neighborRow < segment.gridEnd; neighborRow++) {
            const owner = ownerAt(ownership, neighborRow, column);
            const neighbor = owner && rows[neighborRow]?.cells[owner.cellIndex];
            if (neighbor) include(neighbor, 'left', segment.edge, neighborRow);
          }
        } else if (segment.side === 'bottom') {
          const neighborRow = r + (merged.get(cell.id) ?? 1);
          // The last row needs the widest collapsed w:bottom (CT_Border, ECMA-376 Part 1
          // §17.4.3) in w:tcBorders (CT_TcBorders, §17.4.66) below its tallest content
          // (w:trHeight, CT_Height, §17.4.80). A w:vMerge (CT_VMerge, §17.4.84) can
          // prevent a later row probe. Reserve the band here without changing paint.
          if (neighborRow === rows.length) {
            if (!closingRule || reservedStrokePt(segment.edge) > reservedStrokePt(closingRule))
              closingRule = { state: 'edge', ...segment.edge };
            continue;
          }
          for (let column = segment.gridStart; column < segment.gridEnd; column++) {
            const owner = ownerAt(ownership, neighborRow, column);
            const neighbor = owner && rows[neighborRow]?.cells[owner.cellIndex];
            if (neighbor) include(neighbor, 'top', segment.edge);
          }
        }
      }
    }
  }
  // A collapsed interior edge insets the text on its two sides differently. The cell on the
  // left clears the winning rule (`w:tcBorders`, CT_TcBorders, ECMA-376 Part 1 §17.4.66). The
  // cell on the right clears only its own left rule: its `w:left`, or the table's `w:insideV`
  // (CT_Border, §17.4.22) when it omits one. The left cell's right rule paints on the edge and
  // does not move the text beside it. A merged cell takes this rule from its first row. In a
  // right-to-left table (`w:bidiVisual`, §17.4.1) the cell on the right clears no rule there.
  const ownLeftRule = (cell: SemanticTableCell): TableBorderSide => {
    // Only a mirrored right-to-left cell carries its stored column.
    if (cell.logicalGridColumn !== undefined) return { state: 'none' };
    const side = effectiveBorderSide(cell.borders.left, (cell.rowTableBorders ?? table).insideV);
    return side.state === 'edge' ? side : { state: 'none' };
  };
  const topBands = resolveRowTopBands(
    rows,
    table,
    resolved,
    merged,
    ownership,
    columns,
    authoredRows
  );
  // Content borders answer for the merged head's whole SPAN; band clearance answers for the
  // authored ROW, so a continuation cell carries one and not the other.
  return rows.map((row, index) => {
    // The row's first cell, after any `w:gridBefore` gap, stands on the table's outer edge.
    const first = row.cells.reduce<SemanticTableCell | undefined>(
      (a, b) => (a && a.gridColumn <= b.gridColumn ? a : b),
      undefined
    );
    return {
      ...row,
      cells: row.cells.map((cell) => {
        const { band, own } = topBands[index]!;
        // The row's own top rule, set directly or through `w:insideH`, adds to its top margin.
        // A wider rule of the row above lets the rest of its band share that margin: the
        // content starts below the wider of the two. This holds for `w:tcBorders` (ECMA-376
        // §17.4.66) and `w:tcMar` (§17.4.68) in every compatibility mode, nested or not.
        const topBandClearancePt = Math.max(own, band - cell.margins.top);
        if (cell.vMergeContinue) return { ...cell, topBandClearancePt };
        const contentBorders = boxes.get(cell.id)!;
        const left = cell !== first ? ownLeftRule(cell) : contentBorders.left;
        const contentBottomIsOuter = index + (merged.get(cell.id) ?? 1) === rows.length;
        const bottom = contentBottomIsOuter && closingRule ? closingRule : contentBorders.bottom;
        return {
          ...cell,
          topBandClearancePt,
          contentBorders,
          ...(sameSide(left, contentBorders.left) && sameSide(bottom, contentBorders.bottom)
            ? {}
            : { insetBorders: { ...contentBorders, left, bottom } }),
          contentBottomIsOuter,
        };
      }),
    };
  });
}

function separatedContentBorders(
  rows: readonly SemanticTableRow[],
  tableBox: TableBorderBox,
  columns: number
): readonly SemanticTableRow[] {
  const side = (own: TableBorderSide, inherited: TableBorderSide) =>
    own.state === 'omitted' && inherited.state === 'edge' ? inherited : own;
  // A spaced table's outer borders draw its frame (`table-spacing-frame.ts`): every cell,
  // at the table's edge or not, takes the inside borders on all four sides.
  const own = (cell: SemanticTableCell): CellBorderBox => {
    // A row's `w:tblPrEx` borders replace the table's own for its cells.
    const table = cell.rowTableBorders ?? tableBox;
    return {
      top: side(cell.borders.top, table.insideH),
      bottom: side(cell.borders.bottom, table.insideH),
      left: side(cell.borders.left, table.insideV),
      right: side(cell.borders.right, table.insideV),
    };
  };
  const merged = resolveVMergeSpans(rows);
  const ownership =
    merged.size > 0
      ? buildColumnOwnershipIndexes(
          rows.map((row) =>
            row.cells.map((cell) => ({ ...cell, mergeRowSpan: merged.get(cell.id) ?? 1 }))
          ),
          columns
        )
      : null;
  return rows.map((row, rowIndex) => ({
    ...row,
    cells: row.cells.map((cell) => {
      const sides = own(cell);
      const span = cell.vMergeContinue ? 1 : (merged.get(cell.id) ?? 1);
      if (span <= 1 || !ownership) return { ...cell, contentBorders: sides };
      // A merged cell paints each member's edges (`w:vMerge`, ECMA-376 Part 1 §17.4.84;
      // `w:tcBorders`, §17.4.66): the top from the restart, the sides beside each row from that
      // row's member, the bottom from the last member. Its content box takes the top and sides
      // of the restart cell and the bottom of the last member.
      const members = [sides];
      for (let r = rowIndex + 1; r < rowIndex + span; r += 1) {
        const owner = ownerAt(ownership, r, cell.gridColumn);
        const member = owner && rows[r]?.cells[owner.cellIndex];
        if (member?.vMergeContinue) members.push(own(member));
      }
      return {
        ...cell,
        separatedSides: sides,
        contentBorders: {
          top: sides.top,
          bottom: members[members.length - 1]!.bottom,
          left: sides.left,
          right: sides.right,
        },
      };
    }),
  }));
}

/** Both sides state the same plain `single` rule (`w:val`, ST_Border, §17.18.2). */
function sameSingleRule(a: TableBorderSide, b: TableBorderSide): boolean {
  return (
    a.state === 'edge' &&
    b.state === 'edge' &&
    a.style === 'single' &&
    b.style === 'single' &&
    !a.line &&
    !b.line &&
    a.widthPt === b.widthPt &&
    a.sizePt === b.sizePt &&
    a.color === b.color
  );
}

function sameSide(a: TableBorderSide, b: TableBorderSide): boolean {
  if (a.state !== 'edge' || b.state !== 'edge') return a.state !== 'edge' && b.state !== 'edge';
  return reservedStrokePt(a) === reservedStrokePt(b) && a.style === b.style;
}
