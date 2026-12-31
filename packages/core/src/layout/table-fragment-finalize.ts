// Turning a page fragment's placed rows into the rows that get painted.
//
// Everything here runs AFTER placement, on measured geometry: a vertically merged cell's box
// is the extent of the rows its span really covered, `w:vAlign` is re-applied over that box
// rather than over the head's own row, and collapsed borders are resolved once the whole
// grid of the fragment is known. Split out of row layout because the two answer different
// questions — row layout decides what fits, this decides what the result looks like — and
// because a row cannot know its merged neighbour's box until every row of the span is down.

import { fragmentBorders } from './table-fragment-borders.ts';
import { cellAlignedContentBottom } from './cell-anchor-align-extent.ts';
import { shiftInlineDrawingRecord } from './drawing-layout.ts';
import {
  exactOpeningExtensionPt,
  exactTerminalBorderPt,
  resizeClosingBorderPt,
} from './table-exact-terminal-border.ts';
import { openingBorderDeltaPt } from './table-fragment-content-insets.ts';
import { rowResizeBorderFields } from './table-row-record-fields.ts';
import { rememberMovableCopy } from './table-row-geometry-reuse.ts';
import { relayOutMergedVerticalCell } from './table-cell-text-direction.ts';
import { separatedCellBorders, separatedMergedCellBorders } from './table-spacing-frame.ts';
import { cellDiagonalRecords } from './table-cell-diagonals.ts';
import { republishAnchoredParagraphsInBlocks } from './table-anchor-republish.ts';
import type { CellContentInsets } from './table-cell-geometry.ts';
import {
  mergedOuterBottomInsetFloor,
  sharedCellContentInsets,
} from './cell-content-insets-memo.ts';
import {
  type BorderGridCell,
  type BorderGridGeometry,
  type TableBorderBox,
  type TableBorderOwnershipBudget,
} from './table-borders.ts';
import {
  resolveVMergeSpans,
  type TableVMergeResolveBudget,
  type TableVMergeResolveWork,
} from './table-vmerge.ts';
import type {
  SemanticTableCell,
  SemanticTableRow,
  SemanticTableStructure,
} from './semantic-table.ts';
import type {
  BlockFragmentRecord,
  TableCellFragmentRecord,
  TableFragmentRecord,
  TableRowFragmentRecord,
} from './semantic-records.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';
import { movedListMarker } from './list-marker-move.ts';
import {
  cutDrawingsToContent,
  holdsLineDrawing,
  type StoryContentArea,
} from './story-content-clip.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

/**
 * A complete table fragment moved by `dy`, with the anchored drawings its cell paragraphs
 * already published moved along through `shiftAnchor`.
 */
export function shiftTableFragment(
  fragment: TableFragmentRecord,
  dy: number,
  shiftAnchor: (paragraphId: string, dy: number) => void
): TableFragmentRecord {
  const shifted = shiftBlocks([fragment], dy)[0] as TableFragmentRecord;
  if (Math.abs(dy) <= 0.001) return shifted;
  const shiftParagraphAnchors = (blocks: readonly BlockFragmentRecord[]): void => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') shiftAnchor(block.paragraphId, dy);
      else
        for (const row of block.rows)
          for (const cell of row.cells) shiftParagraphAnchors(cell.blocks);
    }
  };
  for (const row of fragment.rows) for (const cell of row.cells) shiftParagraphAnchors(cell.blocks);
  return shifted;
}

export function shiftBlocks(
  blocks: readonly BlockFragmentRecord[],
  dy: number
): BlockFragmentRecord[] {
  if (dy === 0) return [...blocks];
  return blocks.map((block) => {
    if (block.kind === 'table') {
      return {
        ...block,
        box: { ...block.box, y: block.box.y + dy },
        rows: block.rows.map((row) => ({
          ...row,
          box: { ...row.box, y: row.box.y + dy },
          cells: row.cells.map((cell) => ({
            ...cell,
            box: { ...cell.box, y: cell.box.y + dy },
            blocks: shiftBlocks(cell.blocks, dy),
          })),
        })),
      };
    }
    return rememberMovableCopy(block, {
      ...block,
      box: { ...block.box, y: block.box.y + dy },
      ...(block.shadingBox
        ? { shadingBox: { ...block.shadingBox, y: block.shadingBox.y + dy } }
        : {}),
      ...(block.bottomBorder
        ? {
            bottomBorder: {
              ...block.bottomBorder,
              box: { ...block.bottomBorder.box, y: block.bottomBorder.box.y + dy },
            },
          }
        : {}),
      // Every `w:pBdr` stroke, not only the bottom one. vAlign moves the whole paragraph
      // down its cell; a frame left at the pre-shift y would sit above the text it encloses.
      ...(block.borders
        ? {
            borders: block.borders.map((strokeRecord) => ({
              ...strokeRecord,
              box: { ...strokeRecord.box, y: strokeRecord.box.y + dy },
            })),
          }
        : {}),
      // The picture bullet and the pieces move with the marker, or a marker in a bottom-aligned
      // cell paints them at the pre-shift origin.
      ...(block.marker
        ? { marker: movedListMarker(block.marker, (box) => ({ ...box, y: box.y + dy })) }
        : {}),
      lines: block.lines.map((line) => ({
        ...line,
        box: { ...line.box, y: line.box.y + dy },
        spans: line.spans.map((span) => ({
          ...span,
          box: { ...span.box, y: span.box.y + dy },
        })),
        ...(line.drawings
          ? {
              drawings: line.drawings.map((drawing) => shiftInlineDrawingRecord(drawing, 0, dy)),
            }
          : {}),
      })),
    });
  });
}

const NO_MERGES: ReadonlyMap<string, number> = new Map();

// Without a w:vMerge continuation (CT_VMerge, ECMA-376 Part 1 §17.4.84),
// every restart spans just its own row. Charge exactly the same cell budget.
// Leave partial budgets and work counters to the general walk.
function fragmentMergeSpans(
  rows: readonly TableRowFragmentRecord[],
  work?: TableVMergeResolveWork,
  budget?: TableVMergeResolveBudget
): ReadonlyMap<string, number> {
  let count = 0;
  if (
    !work &&
    rows.every((row) => {
      count += row.cells.length;
      return !row.cells.some((cell) => cell.vMergeContinue);
    }) &&
    (!budget || budget.cellsRemaining >= count)
  ) {
    if (budget) budget.cellsRemaining -= count;
    return NO_MERGES;
  }
  return resolveVMergeSpans(rows, work, budget, { pageFragment: true });
}

/**
 * The area a placed cell gives its lines, on the axis the lines stack: down the cell, or across it
 * for vertical text (`w:textDirection`, CT_TextDirection, ECMA-376 Part 1 §17.4.72).
 */
function cellContentArea(
  cell: TableCellFragmentRecord,
  authored: SemanticTableCell,
  insets: CellContentInsets,
  terminalBudget: number
): StoryContentArea {
  const { y, width, height } = cell.box;
  if (authored.textDirection !== 'horizontal') {
    const top = y + (authored.textDirection === 'tbRl' ? insets.right : insets.left);
    return { top, bottom: top + width - insets.left - insets.right, cell: true };
  }
  const below = terminalBudget > 0 ? terminalBudget + authored.margins.bottom : insets.bottom;
  return { top: y + insets.top, bottom: y + height - below, cell: true };
}

/** `row` with the drawings of its cells cut to `areaOf` each cell; the same row without a cut. */
function withContentCuts(
  row: TableRowFragmentRecord,
  areaOf: (cell: TableCellFragmentRecord) => StoryContentArea | null
): TableRowFragmentRecord {
  let changed = false;
  const cells = row.cells.map((cell) => {
    if (!holdsLineDrawing(cell.blocks)) return cell;
    const area = areaOf(cell);
    const blocks = area ? cutDrawingsToContent(cell.blocks, area) : cell.blocks;
    if (blocks === cell.blocks) return cell;
    changed = true;
    return { ...cell, blocks };
  });
  return changed ? { ...row, cells } : row;
}

/**
 * After all rows of a table fragment are placed: expand vMerge restart boxes, re-apply
 * vAlign over the full span, and publish collapsed border edges.
 */
export function finalizeTableRows(
  rows: readonly TableRowFragmentRecord[],
  structure: SemanticTableStructure,
  sourceRows: readonly SemanticTableRow[],
  ownershipBudget?: TableBorderOwnershipBudget,
  vMergeBudget?: TableVMergeResolveBudget,
  vMergeWork?: TableVMergeResolveWork,
  onAnchorShift?: (paragraphId: string, dy: number) => void,
  anchorDeps?: TableFlowDeps,
  occurrenceInsets?: ReadonlyMap<TableRowFragmentRecord, ReadonlyMap<string, CellContentInsets>>,
  /**
   * Rows taken whole from an earlier finalize of the same rows, with only x geometry changed.
   * Their merges, heights and vertical alignment are already final, so only their borders are
   * resolved again. A row with any merge is finalized as usual.
   */
  settledRows?: ReadonlySet<TableRowFragmentRecord>,
  /**
   * Deps that name the exact row closing with its bottom rule below its authored height
   * (`tableTerminalDeps`), for a caller that passes no `anchorDeps`. Vertical alignment then
   * keeps cell text inside the authored height of that row.
   */
  terminalDeps: TableFlowDeps | undefined = anchorDeps,
  purpose: 'paint' | 'pagination' | 'cell' = 'paint'
): TableRowFragmentRecord[] {
  if (rows.length === 0) return [];

  // Map laid-out cells back to authored structure cells (same order within each row).
  const authoredById = new Map<string, SemanticTableCell>();
  for (const row of sourceRows) {
    for (const cell of row.cells) authoredById.set(cell.id, cell);
  }

  const mergeSpanById = fragmentMergeSpans(rows, vMergeWork, vMergeBudget);

  // Expand restart heights and shift content for vAlign over the full span.
  // A single-row cell with top alignment already has its final position.
  // w:vAlign (CT_VerticalJc, ECMA-376 Part 1 §17.4.83) and w:vMerge
  // (CT_VMerge, §17.4.84) can still shift other cells. Always resolve borders.
  const settled = (row: TableRowFragmentRecord): boolean => {
    const previous = settledRows?.has(row);
    return row.cells.every(
      (cell) =>
        !cell.vMergeContinue &&
        cell.rowSpan === 1 &&
        (mergeSpanById.get(cell.id) ?? 1) === 1 &&
        (previous || cell.blocks.length === 0 || authoredById.get(cell.id)?.vAlign === 'top')
    );
  };
  // The part of an exact row's box that its closing rule takes below its authored height.
  const terminalBudgetOf = (terminalIndex: number): number => {
    const source = sourceRows[terminalIndex];
    const row = rows[terminalIndex]!;
    if (!terminalDeps || !source || row.isHeaderRepeat || row.isContinuation) return 0;
    if (source.height?.rule !== 'exact') return 0;
    const budget = exactTerminalBorderPt(source, terminalDeps);
    const height = source.height.valuePt + exactOpeningExtensionPt(source, terminalDeps) + budget;
    return Math.abs(row.box.height - height) < 0.001 ? budget : 0;
  };
  const expanded: TableRowFragmentRecord[] = rows.map((row, rowIndex) =>
    settled(row)
      ? row
      : {
          ...row,
          cells: row.cells.map((cell) => {
            const resolvedSpan = mergeSpanById.get(cell.id);
            if (cell.vMergeContinue && resolvedSpan === undefined) {
              return { ...cell, paintInert: true, rowSpan: 1, borders: {}, blocks: [] };
            }
            // A carried-in continuation paints like the restart it continues: layout draws the
            // merged cell's rules, fill and box on every page the merge crosses. Its content
            // stayed with the restart on the earlier page, so `blocks` is empty either way.
            const carried = cell.vMergeContinue;
            const span = resolvedSpan ?? 1;
            let height = cell.box.height;
            if (span > 1) {
              const last = rows[rowIndex + span - 1]!;
              height = last.box.y + last.box.height - cell.box.y;
            }
            const authored = authoredById.get(cell.id);
            const terminalBudget = terminalBudgetOf(rowIndex + span - 1);
            // A merged `btLr` head lays its text along the rows its merge covers in this fragment.
            let blocks =
              (span > 1 && relayOutMergedVerticalCell(cell.blocks, height)) || cell.blocks;
            // A cell holding floats keeps the alignment its row gave it: its floats stay where
            // they were placed, so the band of its blocks no longer says where the text began.
            const holdsFloats = blocks.some(
              (block) => block.kind === 'table' && block.floatingWrap
            );
            if (authored && authored.vAlign !== 'top' && blocks.length > 0 && !holdsFloats) {
              const insets =
                occurrenceInsets?.get(row)?.get(cell.id) ??
                sharedCellContentInsets(authored, tableBordersCollapse(structure));
              // Content was placed relative to the first row; measure current content band.
              let contentTop = Number.POSITIVE_INFINITY;
              let contentBottom = Number.NEGATIVE_INFINITY;
              for (const block of blocks) {
                contentTop = Math.min(contentTop, block.box.y);
                contentBottom = Math.max(contentBottom, block.box.y + block.box.height);
              }
              const drawingDeps = anchorDeps ?? terminalDeps;
              if (drawingDeps)
                contentBottom = cellAlignedContentBottom(
                  contentTop,
                  contentBottom,
                  authored,
                  blocks,
                  drawingDeps
                );
              if (Number.isFinite(contentTop) && Number.isFinite(contentBottom)) {
                const vertical = authored.textDirection !== 'horizontal';
                const available =
                  (vertical
                    ? cell.box.width - insets.left - insets.right
                    : height -
                      terminalBudget -
                      insets.top -
                      (terminalBudget > 0 ? authored.margins.bottom : insets.bottom)) -
                  (contentBottom - contentTop);
                // Reset any per-row shift by measuring from cell top + inset.
                const desiredTop =
                  cell.box.y +
                  (authored.textDirection === 'tbRl'
                    ? insets.right
                    : vertical
                      ? insets.left
                      : insets.top) +
                  (available > 0 ? (authored.vAlign === 'center' ? available / 2 : available) : 0);
                const dy = desiredTop - contentTop;
                if (Math.abs(dy) > 0.001) {
                  blocks = shiftBlocks(blocks, dy);
                  for (const block of blocks) {
                    if (block.kind === 'paragraph') onAnchorShift?.(block.paragraphId, dy);
                  }
                }
              }
            }
            const finalizedCellBox = Object.freeze({
              x: cell.box.x,
              y: cell.box.y,
              width: cell.box.width,
              height,
            });
            if (
              authored &&
              anchorDeps &&
              (span > 1 || (authored.vAlign !== 'top' && blocks.length > 0))
            ) {
              const insets =
                occurrenceInsets?.get(row)?.get(cell.id) ??
                sharedCellContentInsets(authored, tableBordersCollapse(structure));
              const cellContentBox = {
                x: finalizedCellBox.x + insets.left,
                y: finalizedCellBox.y + insets.top,
                width: Math.max(1, finalizedCellBox.width - insets.left - insets.right),
                height: Math.max(0, finalizedCellBox.height - insets.top - insets.bottom),
              };
              republishAnchoredParagraphsInBlocks(
                blocks,
                authored.blocks,
                finalizedCellBox,
                anchorDeps,
                cellContentBox
              );
            }
            return {
              ...cell,
              ...(carried ? { vMergeContinue: false, paintInert: false } : {}),
              rowSpan: span,
              blocks,
              box: { ...cell.box, height },
            };
          }),
        }
  );

  // The authored member of a vertical merge in row `rowIndex` of this fragment, if any.
  // A page-break probe reads line and row positions, including merged cells.
  // w:tcBorders (CT_TcBorders, ECMA-376 Part 1 §17.4.66) and w:tblBorders
  // (CT_TblBorders, §17.4.38) already supplied the layout insets. Only the
  // published fragment needs to decide which cell paints each shared edge.
  if (purpose === 'pagination') return expanded;

  // Every row, settled ones too: a cut drawing stays inside the same area when it is cut again.
  for (const [rowIndex, row] of expanded.entries()) {
    expanded[rowIndex] = withContentCuts(row, (cell) => {
      const authored = authoredById.get(cell.id);
      if (!authored) return null;
      const insets =
        occurrenceInsets?.get(rows[rowIndex]!)?.get(cell.id) ??
        sharedCellContentInsets(authored, tableBordersCollapse(structure));
      return cellContentArea(
        cell,
        authored,
        insets,
        terminalBudgetOf(rowIndex + (cell.rowSpan ?? 1) - 1)
      );
    });
  }

  const mergeMember = (rowIndex: number, gridColumn: number): SemanticTableCell | undefined => {
    const member = rows[rowIndex]?.cells.find(
      (candidate) => candidate.vMergeContinue && candidate.gridColumn === gridColumn
    );
    return member ? authoredById.get(member.id) : undefined;
  };

  // A spaced table's cells draw their own whole boxes (`table-spacing-frame.ts`).
  if (!tableBordersCollapse(structure)) {
    return withSeparatedCellBorders(expanded, authoredById, mergeMember);
  }

  // Border grid from authored structure (same row/cell order as laid-out fragment rows).
  // Header repeats use the same authored header row; match by cell id.
  const gridRows: BorderGridCell[][] = expanded.map((row, rowIndex) =>
    row.cells.map((cell) => {
      // A merge carried onto this page is headed by a zero-height copy of its restart row. The
      // first member placed here gives the merged cell its edges on this page: its own top, or
      // the table's, never the restart cell's (`w:vMerge`, ECMA-376 Part 1 §17.4.84;
      // `w:tcBorders`, §17.4.66).
      const carriedHead =
        row.isContinuation === true &&
        !row.isHeaderRepeat &&
        row.box.height === 0 &&
        (cell.rowSpan ?? 1) > 1;
      const authored =
        (carriedHead ? mergeMember(rowIndex + 1, cell.gridColumn) : undefined) ??
        authoredById.get(cell.id);
      return {
        gridColumn: cell.gridColumn,
        gridSpan: cell.gridSpan,
        vMergeContinue: cell.vMergeContinue,
        borders: authored?.borders ?? {
          top: { state: 'omitted' as const },
          left: { state: 'omitted' as const },
          bottom: { state: 'omitted' as const },
          right: { state: 'omitted' as const },
        },
        mergeRowSpan: cell.rowSpan ?? 1,
        ...(authored?.rowTableBorders ? { rowTableBorders: authored.rowTableBorders } : {}),
      };
    })
  );

  const tableBorders: TableBorderBox = structure.tableBorders;
  const geometry: BorderGridGeometry = {
    collapsedHorizontal: tableBordersCollapse(structure),
    columnWidthsPt: structure.columnWidthsPt,
    rowBands: expanded.map((row) => ({ y: row.box.y, height: row.box.height })),
    cellBoxes: expanded.map((row, rowIndex) =>
      row.cells.map((cell) => {
        const authored = authoredById.get(cell.id);
        const insets =
          authored &&
          (occurrenceInsets?.get(rows[rowIndex]!)?.get(cell.id) ??
            sharedCellContentInsets(authored, tableBordersCollapse(structure)));
        // Split/merged occurrences can decline the terminal re-probe. Do not move their
        // stroke into content until admission has reserved the complete outer inset.
        // A merged cell's bottom edge is its last member's, as the border grid draws it.
        const last =
          authored && (cell.rowSpan ?? 1) > 1
            ? (mergeMember(rowIndex + (cell.rowSpan ?? 1) - 1, cell.gridColumn) ?? authored)
            : authored;
        const outerBottomInsetReserved =
          authored && last && insets
            ? insets.bottom >=
              mergedOuterBottomInsetFloor(
                authored,
                last,
                (last.rowTableBorders ?? structure.tableBorders).bottom
              ) -
                0.001
            : false;
        return {
          width: cell.box.width,
          height: cell.box.height,
          outerBottomInsetReserved,
          centeredSideRules:
            authored?.centeredSideRules === true && tableBordersCollapse(structure),
          centeredSidePaint:
            authored?.centeredSidePaint === true && tableBordersCollapse(structure),
        };
      })
    ),
  };
  const resolved = fragmentBorders(
    terminalDeps?.cache,
    rows[0]!.id,
    gridRows,
    tableBorders,
    geometry,
    ownershipBudget
  );

  // Only a complete fragment has the page context for its opening and closing
  // borders. An incremental repaint of individual rows keeps the previous values.
  const first = sourceRows[0];
  const last = sourceRows.at(-1);
  const opening =
    terminalDeps &&
    first &&
    first !== structure.rows[0] &&
    purpose !== 'cell' &&
    !rows[0]!.isHeaderRepeat &&
    !rows[0]!.isContinuation
      ? openingBorderDeltaPt(structure, first, terminalDeps)
      : 0;
  const closing =
    terminalDeps && last && !rows.at(-1)!.hasContinuation && !rows.at(-1)!.isContinuation
      ? resizeClosingBorderPt(structure, last, terminalDeps, purpose === 'cell' ? 'cell' : 'story')
      : 0;
  return expanded.map((row, rowIndex) => ({
    ...row,
    ...(terminalDeps &&
      rowResizeBorderFields(
        row,
        (rowIndex === 0 ? opening : 0) + (rowIndex === expanded.length - 1 ? closing : 0)
      )),
    cells: row.cells.map((cell, cellIndex) => {
      if (paintsNothing(cell)) return inertCell(cell);
      return { ...cell, borders: resolved[rowIndex]![cellIndex]! };
    }),
  }));
}

function withSeparatedCellBorders(
  rows: readonly TableRowFragmentRecord[],
  authoredById: ReadonlyMap<string, SemanticTableCell>,
  mergeMember: (rowIndex: number, gridColumn: number) => SemanticTableCell | undefined
): TableRowFragmentRecord[] {
  // Paint each member's own sides. A merged head's `contentBorders` is its content box.
  const sidesOf = (cell: SemanticTableCell | undefined) =>
    cell?.separatedSides ?? cell?.contentBorders ?? cell?.borders;
  return rows.map((row, rowIndex) => ({
    ...row,
    cells: row.cells.map((cell) => {
      if (paintsNothing(cell)) return inertCell(cell);
      const authored = authoredById.get(cell.id);
      const sides = sidesOf(authored);
      const { width, height } = cell.box;
      const span = cell.rowSpan ?? 1;
      const borders =
        sides && span > 1
          ? separatedMergedBorders(rows, rowIndex, cell, sides, sidesOf, mergeMember)
          : sides
            ? separatedCellBorders(sides, width, height)
            : {};
      const diagonals = authored ? cellDiagonalRecords(authored.borders, width, height) : [];
      return { ...cell, borders: diagonals.length > 0 ? { ...borders, diagonals } : borders };
    }),
  }));
}

type FragmentCell = TableRowFragmentRecord['cells'][number];
type SeparatedSides = NonNullable<SemanticTableCell['contentBorders']>;

/**
 * A merged cell's separated borders from its members on this fragment: the restart, or on a
 * later page the first member placed here, then each following member.
 */
function separatedMergedBorders(
  rows: readonly TableRowFragmentRecord[],
  rowIndex: number,
  cell: FragmentCell,
  headSides: SeparatedSides,
  sidesOf: (cell: SemanticTableCell | undefined) => SeparatedSides | undefined,
  mergeMember: (rowIndex: number, gridColumn: number) => SemanticTableCell | undefined
) {
  const span = cell.rowSpan ?? 1;
  const row = rows[rowIndex]!;
  // A merge carried onto this page is headed by a zero-height copy of its restart row.
  const carried = row.isContinuation === true && !row.isHeaderRepeat && row.box.height === 0;
  const members: SeparatedSides[] = [];
  const tops: number[] = [];
  for (let index = 0; index < span; index += 1) {
    const r = rowIndex + index;
    const own =
      index === 0
        ? carried
          ? sidesOf(mergeMember(r + 1, cell.gridColumn))
          : headSides
        : undefined;
    members.push(own ?? sidesOf(mergeMember(r, cell.gridColumn)) ?? headSides);
    tops.push((rows[r]?.box.y ?? row.box.y) - row.box.y);
  }
  return separatedMergedCellBorders(members, tops, cell.box.width, cell.box.height);
}

/** A merged-over or continued cell: it keeps its box but paints no borders of its own. */
const paintsNothing = (cell: FragmentCell): boolean =>
  cell.paintInert === true || cell.vMergeContinue === true;

const inertCell = (cell: FragmentCell): FragmentCell => ({
  ...cell,
  borders: {},
  paintInert: true,
});

/** A row fragment whose rest continues on the next page: the head of a split row. */
export function splitHead(record: TableRowFragmentRecord): TableRowFragmentRecord {
  return { ...record, hasContinuation: true };
}
