/**
 * The cell spacing inside the spanning cells of a fixed-layout table that states no width.
 *
 * A cell with a w:gridSpan (CT_DecimalNumber, ECMA-376 Part 1 §17.4.17) covers the gaps between
 * its columns, and its absolute w:tcW (CT_TblWidth, §17.4.71) includes them. A w:gridCol
 * (CT_TblGridCol, §17.4.16) also includes the w:tblCellSpacing (CT_TblWidth, §17.4.43 and
 * §17.4.45) around the cell of its column. The table adds every gap once, after its columns
 * settle, so both widths give their gaps up first.
 *
 * Measured in modes 14 and 15 with spacing of 0, 7, 40 and 120 twips on the table and its rows:
 * cells that state their grid columns less the spacing around them keep the grid's total width,
 * and rows that span the columns differently keep one set of column edges.
 */
export class SpannedCellSpacing {
  /** What each column that only spanning cells cover gave up from its grid width. */
  private readonly given = new Map<number, number>();

  constructor(
    /** The gap between neighbouring cells: twice the spacing. */
    private readonly gapPt: number,
    private readonly columnCount: number,
    /** No column gets narrower than this. */
    private readonly leastPt: number
  ) {}

  /**
   * The width that the cells of columns `from` to `end` share, for a spanning cell that states
   * `statedPt`. Columns without a cell of their own (`claimed`) first give up their spacing in
   * `settled`, then take back what this width still leaves. A cell that states more than others
   * over the same columns thus keeps its width, in any row order.
   */
  settle(
    settled: (number | undefined)[],
    claimed: ReadonlySet<number>,
    from: number,
    end: number,
    statedPt: number
  ): number {
    const width = statedPt - (end - from - 1) * this.gapPt;
    let left = width;
    let room = 0;
    let open = false;
    for (let column = from; column < end; column += 1) {
      const current = settled[column];
      if (current === undefined) {
        open = true;
        continue;
      }
      if (!claimed.has(column) && !this.given.has(column)) {
        const outer = (column === 0 ? 1 : 0) + (column === this.columnCount - 1 ? 1 : 0);
        const own = this.gapPt * (1 + outer / 2);
        const gives = Math.max(0, Math.min(own, current - this.leastPt));
        this.given.set(column, gives);
        settled[column] = current - gives;
      }
      room += this.given.get(column) ?? 0;
      left -= settled[column]!;
    }
    // A column that no width settles takes the rest instead.
    if (open || left <= 0 || room <= 0) return width;
    const share = Math.min(1, left / room);
    for (let column = from; column < end; column += 1) {
      const given = this.given.get(column);
      if (!given) continue;
      settled[column] = settled[column]! + given * share;
      this.given.set(column, given * (1 - share));
    }
    return width;
  }
}
