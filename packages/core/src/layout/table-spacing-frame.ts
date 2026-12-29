// The borders of a table with `w:tblCellSpacing` (17.4.45): a frame around the whole table
// and a box around every cell, apart from each other.
//
// For spacing `s`, outer border widths `bw` and inside
// border widths `cb`:
// - The table's outer borders (`w:top`, `w:left`, `w:bottom`, `w:right`) draw one frame
//   around the table, gaps included. The left rule runs inward from the table's left edge
//   and the right rule outward from its right edge, as in a table without spacing.
// - No cell takes an outer border. Every cell draws all four sides itself, from its own
//   `w:tcBorders` or else `w:insideH` (top, bottom) and `w:insideV` (left, right).
// - The outer cells sit `2s + 1.5 × bw - cb` in from the table's left edge and
//   `2s + 0.5 × bw - cb` in from its right edge, and `2s + 2 × bw - cb` below its top and
//   above its bottom. Neighbouring cell boxes stay `2s` apart; a cell's border lies inside
//   its box, so a row grows by its cells' top and bottom borders.
// - At a page break the frame closes and reopens on each page, and the rows on either side
//   sit `s + bw` from it. A row that ends a page reserves that room, and the table's last
//   row its full closing gap, or moves to the next page.
// - An exact-height row opens the gap and the frame inside its height. Below the first row
//   the height counts from the middle of the gap above the row's cells.
// - A row's `w:tblPrEx` side borders draw beside that row only, centred on the table's
//   edges, from `s` above its cells to `s` below; its outer cells move in by their width.
//
// An explicit zero spacing (`resolveTableCellSpacing`) keeps this whole model with `s = 0`:
// the boxes meet, and each still draws its own borders. The frame on the rows is what states
// that the borders are apart; the gap does not.
//
// The insets use the table-level inside borders. When the first cell of a row states its own
// borders (`w:tcBorders`), those place the row instead (`ownBorderInsets`).

import {
  cssStyleForEdge,
  publishFromIntervals,
  type CellBorderBox,
  type RawInterval,
  type ResolvedCellBorders,
  type TableBorderBox,
  type TableBorderSide,
  type TableBorderSideName,
} from './table-borders.ts';
import { cellSpacingGapPt } from './table-cell-spacing.ts';
import type { TableFragmentRecord, TableSpacingFrame } from './semantic-records.ts';
import { shareRowFacts } from './table-row-facts.ts';
import type { SemanticTableRow } from './semantic-table.ts';
import { outerBandPt } from './table-spacing-band.ts';

/**
 * Each row of a spaced table with its frame insets. Rows share one record per position, so
 * most tables carry three. Returns `rows` unchanged with no spacing, unless `separated` says
 * that a zero spacing keeps the borders apart.
 */
export function withSpacingFrame(
  rows: readonly SemanticTableRow[],
  borders: TableBorderBox,
  cellSpacingPt: number,
  separated = false
): readonly SemanticTableRow[] {
  const gap = cellSpacingGapPt(cellSpacingPt);
  if ((gap === 0 && !separated) || rows.length === 0) return rows;
  const outer = (side: 'top' | 'left' | 'bottom' | 'right') => outerBandPt(borders[side]);
  const insideH = outerBandPt(borders.insideH);
  const insideV = outerBandPt(borders.insideV);
  // The total gap at an edge never goes below zero.
  const inset = (extra: number) => Math.max(0 - gap, extra);
  // With no gap to give way, the right inset may take back what the left one adds and no
  // more. The cells then keep their grid widths and move together, as with a narrow gap.
  const sides = (left: number, right: number) => {
    const leftPt = inset(left);
    return { leftPt, rightPt: gap > 0 ? inset(right) : Math.max(0 - leftPt, right) };
  };
  const { top, left, bottom, right } = borders;
  const base: TableSpacingFrame = {
    spacingPt: cellSpacingPt,
    ...sides(1.5 * outer('left') - insideV, 0.5 * outer('right') - insideV),
    topPt: inset(2 * outer('top') - insideH),
    bottomPt: inset(2 * outer('bottom') - insideH),
    // At a page break the rows sit the spacing plus the rule from the frame: less than the
    // gap when the rule is thinner than the spacing.
    breakTopPt: outer('top') - cellSpacingPt,
    breakBottomPt: outer('bottom') - cellSpacingPt,
    borders: { top, left, bottom, right },
  };
  const shared = new Map<string, TableSpacingFrame>();
  const end = rows.length - 1;
  return rows.map((row, index) => {
    const exception = rowException(row, borders);
    const own = ownBorderInsets(row, borders, inset, sides);
    const key = `${index === 0 ? 'f' : ''}${index === end ? 'l' : ''}${own ? JSON.stringify(own) : ''}`;
    let spacingFrame = exception ? undefined : shared.get(key);
    if (!spacingFrame) {
      const rowBase = own ? { ...base, ...own } : base;
      spacingFrame = {
        ...rowBase,
        ...(index === 0 ? { first: true as const } : {}),
        ...(index === end ? { last: true as const } : {}),
        ...(exception ? withRowBorders(rowBase, exception) : {}),
      };
      if (!exception) shared.set(key, spacingFrame);
    }
    // The copy keeps the row's memoized facts: none of them reads the frame.
    return shareRowFacts(row, { ...row, spacingFrame });
  });
}

/** Frame insets from a cell's own borders; `cellSideBandPt` feeds `spacingFrameParts`. */
type OwnBorderInsets = Partial<
  Pick<TableSpacingFrame, 'leftPt' | 'rightPt' | 'topPt' | 'bottomPt'>
> & {
  readonly cellSideBandPt?: number;
};

/**
 * The frame insets a row takes from the borders of its first cell's own `w:tcBorders`
 * (CT_TcBorders, ECMA-376 Part 1 §17.4.66) in a table with cell spacing (`w:tblCellSpacing`,
 * CT_TblWidth, §17.4.45), or undefined when that cell states none of them. Measured rules,
 * with spacing `s`, the table's outer rules `T` and `B`, and the cell's own left rule `c`:
 * - An own left rule moves the outer cells by it instead of by the table's rules: the first
 *   cell sits `2s + c / 2` in from the table's left edge, and the last cell `2s - c / 2` in
 *   from its right edge. An own right rule alone moves nothing.
 * - An own top rule puts the first row `2s + T` below the table's top; an own bottom rule
 *   puts the last row `2s + B` above its bottom.
 */
function ownBorderInsets(
  row: SemanticTableRow,
  table: TableBorderBox,
  inset: (extra: number) => number,
  sides: (left: number, right: number) => Pick<TableSpacingFrame, 'leftPt' | 'rightPt'>
): OwnBorderInsets | undefined {
  const own = row.cells[0]?.borders;
  if (!own) return undefined;
  const result: {
    -readonly [K in 'leftPt' | 'rightPt' | 'topPt' | 'bottomPt' | 'cellSideBandPt']?: number;
  } = {};
  if (own.left.state === 'edge') {
    const band = outerBandPt(own.left);
    Object.assign(result, sides(band / 2, -band / 2));
    result.cellSideBandPt = band;
  }
  if (own.top.state === 'edge') result.topPt = inset(outerBandPt(table.top));
  if (own.bottom.state === 'edge') result.bottomPt = inset(outerBandPt(table.bottom));
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * A row's `w:tblPrEx` side borders that differ from the table's own, when any does. A side
 * that repeats the table's border, or that the exception leaves to the table, leaves the
 * frame as it is on that side.
 */
function rowException(
  row: SemanticTableRow,
  table: TableBorderBox
): Pick<TableBorderBox, 'left' | 'right'> | undefined {
  const own = row.cells[0]?.rowTableBorders;
  if (!own) return undefined;
  const differs = (side: 'left' | 'right') =>
    own[side].state === 'edge' && !sameBorderSide(own[side], table[side]);
  if (!differs('left') && !differs('right')) return undefined;
  return {
    left: differs('left') ? own.left : OMITTED,
    right: differs('right') ? own.right : OMITTED,
  };
}

const OMITTED: TableBorderSide = { state: 'omitted' };

function sameBorderSide(a: TableBorderSide, b: TableBorderSide): boolean {
  if (a.state !== 'edge' || b.state !== 'edge') return a.state === b.state;
  return (
    a.style === b.style &&
    a.color === b.color &&
    a.widthPt === b.widthPt &&
    a.sizePt === b.sizePt &&
    a.line === b.line
  );
}

/**
 * A row exception's side borders sit centred on the table's edges beside that row, and move
 * its outer cells in by their width.
 */
function withRowBorders(
  base: TableSpacingFrame,
  sides: Pick<TableBorderBox, 'left' | 'right'>
): Pick<TableSpacingFrame, 'leftPt' | 'rightPt' | 'rowBorders'> {
  return {
    leftPt: base.leftPt + outerBandPt(sides.left),
    rightPt: base.rightPt + outerBandPt(sides.right),
    rowBorders: sides,
  };
}

/** A separated cell's border box, drawn whole inside its `width` × `height` box. */
export function separatedCellBorders(
  sides: Pick<CellBorderBox, 'top' | 'left' | 'bottom' | 'right'>,
  width: number,
  height: number
): ResolvedCellBorders {
  return publishSeparatedBox(sides, width, height, true);
}

/**
 * The borders of a vertically merged cell in a spaced table. A merge (`w:vMerge`, ECMA-376
 * Part 1 §17.4.84) keeps each member's own `w:tcBorders` (§17.4.66) with cell spacing
 * (`w:tblCellSpacing`, §17.4.43 in a row, §17.4.45 in a table) as without it: the first
 * member gives the top edge, each row's member the side edges beside that row, and the last
 * member the bottom edge.
 * `memberTops` are the members' offsets from the cell's top, in order, starting at 0.
 * @internal
 */
export function separatedMergedCellBorders(
  members: readonly Pick<CellBorderBox, 'top' | 'left' | 'bottom' | 'right'>[],
  memberTops: readonly number[],
  width: number,
  height: number
): ResolvedCellBorders {
  const first = members[0];
  const last = members[members.length - 1];
  if (!first || !last || members.length !== memberTops.length) {
    return first ? separatedCellBorders(first, width, height) : {};
  }
  const offsets = [...memberTops.map((top) => Math.min(height, Math.max(0, top))), height];
  for (let index = 1; index < offsets.length; index += 1) {
    offsets[index] = Math.max(offsets[index]!, offsets[index - 1]!);
  }
  const perRow = (side: 'left' | 'right'): RawInterval[] =>
    members.flatMap((member, index) =>
      member[side].state === 'edge'
        ? [{ gridStart: index, gridEnd: index + 1, edge: member[side] }]
        : []
    );
  return publishSeparatedIntervals(
    whole(first.top),
    perRow('left'),
    whole(last.bottom),
    perRow('right'),
    width,
    height,
    offsets,
    true
  );
}

/**
 * The strokes of the frame a spaced table draws around `fragment`, in the fragment box's own
 * coordinates, or undefined when it has no outer border. The left and top rules run inward
 * from the box, the bottom rule inward from its foot, and the right rule outward. @internal
 */
export function spacedTableFrameBorders(
  fragment: Pick<TableFragmentRecord, 'rows' | 'box'>
): ResolvedCellBorders | undefined {
  const frame = fragment.rows[0]?.spacingFrame;
  if (!frame) return undefined;
  const { box } = fragment;
  const framed = publishSeparatedBox(frame.borders, box.width, box.height);
  const strokes = [...(framed.strokes ?? [])];
  // A row's own side borders run from the spacing above its cells to the spacing below.
  for (const row of fragment.rows) {
    const sides = row.spacingFrame?.rowBorders;
    if (!sides || row.cells.length === 0) continue;
    const s = row.spacingFrame!.spacingPt;
    let top = Infinity;
    let bottom = -Infinity;
    for (const cell of row.cells) {
      top = Math.min(top, cell.box.y);
      bottom = Math.max(bottom, cell.box.y + cell.box.height);
    }
    const y = top - s - box.y;
    const height = bottom - top + 2 * s;
    for (const [side, edge] of [
      ['left', sides.left],
      ['right', sides.right],
    ] as const) {
      if (edge.state !== 'edge') continue;
      // A hairline that reserves no width still paints its stroke.
      const width = outerBandPt(edge) || edge.widthPt;
      strokes.push({
        side,
        role: 'edge',
        color: edge.color,
        cssStyle: cssStyleForEdge(edge.style),
        x: (side === 'left' ? 0 : box.width) - width / 2,
        y,
        width,
        height,
      });
    }
  }
  return strokes.length > 0 ? { ...framed, strokes } : undefined;
}

/**
 * Strokes for a box that draws each of its four sides whole, inside a `width` × `height`
 * box: a separated cell of a spaced table, or a spaced table's frame. No conflict, no grid.
 * Each side's rules, compound ones included, lie inside the box against their edge. The
 * right side runs outward from the box's right edge instead, as every vertical rule of a
 * collapsed table does, unless `rightInside`, as in a separated cell.
 */
function publishSeparatedBox(
  sides: Pick<CellBorderBox, TableBorderSideName>,
  width: number,
  height: number,
  rightInside = false
): ResolvedCellBorders {
  return publishSeparatedIntervals(
    whole(sides.top),
    whole(sides.left),
    whole(sides.bottom),
    whole(sides.right),
    width,
    height,
    [0, height],
    rightInside
  );
}

/** A whole side as one interval, or none when it draws nothing. */
function whole(side: TableBorderSide): RawInterval[] {
  return side.state === 'edge' ? [{ gridStart: 0, gridEnd: 1, edge: side }] : [];
}

/**
 * The separated box of `publishSeparatedBox`, with side rules given per row: `left` and
 * `right` intervals index `rowOffsets`, which run from 0 to `height`.
 */
function publishSeparatedIntervals(
  top: RawInterval[],
  left: RawInterval[],
  bottom: RawInterval[],
  right: RawInterval[],
  width: number,
  height: number,
  rowOffsets: readonly number[],
  rightInside: boolean
): ResolvedCellBorders {
  const box = publishFromIntervals(
    top,
    left,
    bottom,
    right,
    width,
    height,
    [width],
    0,
    rowOffsets,
    0,
    false,
    false,
    false,
    true
  );
  if (!box.strokes) return box;
  // The collapsed geometry can centre a rule on its grid line; a separated box holds each
  // side's band against its own edge.
  const shift = { top: 0, left: 0, bottom: 0, right: 0 };
  for (const name of ['top', 'left', 'bottom', 'right'] as const) {
    const horizontal = name === 'top' || name === 'bottom';
    let start = Infinity;
    let end = -Infinity;
    for (const stroke of box.strokes) {
      if (stroke.side !== name) continue;
      const from = horizontal ? stroke.y : stroke.x;
      start = Math.min(start, from);
      end = Math.max(end, from + (horizontal ? stroke.height : stroke.width));
    }
    if (start === Infinity) continue;
    shift[name] =
      name === 'top' || name === 'left'
        ? -start
        : name === 'bottom'
          ? height - end
          : rightInside
            ? width - end
            : width - start;
  }
  // Horizontal rules run between the vertical ones, and vertical rules between the
  // horizontal ones: each follows the bands it meets at its ends.
  const strokes = box.strokes.map((stroke) =>
    stroke.side === 'top' || stroke.side === 'bottom'
      ? {
          ...stroke,
          x: stroke.x + shift.left,
          y: stroke.y + shift[stroke.side],
          width: stroke.width + shift.right - shift.left,
        }
      : verticalStroke(stroke, shift, rowOffsets)
  );
  return { ...box, strokes };
}

/**
 * A side rule moved against its edge. A rule in the first row starts at the top band, and a
 * rule in the last row ends at the bottom band; a rule between two rows keeps its span.
 */
function verticalStroke<T extends { x: number; y: number; height: number; side: string }>(
  stroke: T,
  shift: {
    readonly top: number;
    readonly left: number;
    readonly bottom: number;
    readonly right: number;
  },
  rowOffsets: readonly number[]
): T {
  const epsilon = 0.001;
  const firstRowEnd = rowOffsets[1] ?? Infinity;
  const lastRowStart = rowOffsets[rowOffsets.length - 2] ?? -Infinity;
  const atTop = stroke.y < firstRowEnd - epsilon;
  const atBottom = stroke.y + stroke.height > lastRowStart + epsilon;
  const top = atTop ? shift.top : 0;
  const bottom = atBottom ? shift.bottom : 0;
  return {
    ...stroke,
    x: stroke.x + shift[stroke.side as 'left' | 'right'],
    y: stroke.y + top,
    height: stroke.height + bottom - top,
  };
}
