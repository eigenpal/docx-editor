import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
// Carry bounded merged text between physical row groups without changing the tree.
// The carried record keeps the authored head row and cell identity on every page.
//
// A vertical merge (ECMA-376 Part 1 §17.4.84 `w:vMerge`) whose rows cross a page break keeps
// every row at its own height. The rows of the span stay on the page beside the head row as
// space allows, and the merged text breaks at the page boundary and continues beside the rows
// on the next page. Only merged text taller than all the span's rows grows the last row, and an
// `hRule="exact"` last row (§17.18.37) clips that text instead.
// This applies to every row kind: `w:cantSplit`, `hRule="exact"`, and rows that can split.
//
// §17.4.84: "This element specifies that this cell is part of a vertically merged set of cells
// in a table." The merge joins cells, not rows, so each row keeps its own height rule.
// §17.4.80 (`w:trHeight`): "If omitted, then the table row shall automatically resize its
// height to the height required by its contents". The merged text belongs to the merged cell,
// so it does not count as the contents of one row.
// §17.4.6 (`w:cantSplit`): without it, a page break can fall within the contents of a row.
//
// A nested table (`nested-table-layout.ts`) uses the same rules. Its progress is saved between
// two pages, because each page lays out the outer cell again.
//
// Overlapping merges carry their text together when the row heights are stable.
// A merge can start in a row that an earlier merge covers. Each merge keeps
// its own text and its own last row.
//
// Each fragment of a carried merge paints its share of the text in one head row: the placed
// head row on the first page, and a zero-height carried head row on each later page. Merges
// from one row share these head rows (`table-vmerge-head-rows.ts`), and a merge that starts in
// a later row has its own.
import type {
  SemanticTableCell,
  SemanticTableRow,
  SemanticTableStructure,
} from './semantic-table.ts';
import type {
  BlockFragmentRecord,
  TableCellFragmentRecord,
  TableRowFragmentRecord,
} from './semantic-records.ts';
import {
  initialCellCursors,
  layoutRowFragmentBounded,
  measureRowHeight,
  TablePaginationError,
  type CellPlaceCursor,
  type LayoutRowBoundedResult,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import { cellContentInsets, type CellContentInsets } from './table-cell-geometry.ts';
import { fragmentTopBandPt } from './table-fragment-content-insets.ts';
import { sharedCellContentInsets } from './cell-content-insets-memo.ts';
import type { RowVMergeLayoutOptions } from './table-vmerge-heights.ts';
import { resolveVMergeSpans } from './table-vmerge.ts';
import { rowWithoutHeadContent } from './table-unsized-row-floor.ts';
import { flowsAcrossPages } from './table-vmerge-carry-content.ts';
import { stripAnchorSinksForProbe } from './table-probe-deps.ts';
import { withoutZeroHeightBottomEdge } from './table-vmerge-boundary.ts';
import { isCarriedHeadRow } from './table-carried-head-row.ts';
import { shiftBlocks } from './table-fragment-finalize.ts';
import { cellAlignmentShift } from './table-row-vertical.ts';
import {
  carriedHeadRow,
  createHeadRowEdits,
  withCells,
  withTopAlignedCells,
  type HeadRowEdits,
  type HeadRowKind,
} from './table-vmerge-head-rows.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

const blockBottom = (block: BlockFragmentRecord): number => block.box.y + block.box.height;

/** Whether `blocks` hold a line of text or a nested table. */
const holdsText = (blocks: readonly BlockFragmentRecord[]): boolean =>
  blocks.some((block) => block.kind !== 'paragraph' || block.lines.length > 0);

const EPSILON = 0.001;

interface Head {
  readonly cell: SemanticTableCell;
  cursor: CellPlaceCursor | null;
  complete: boolean;
  /** An earlier fragment placed a line of this text. */
  started?: true;
  /** The height of the last fragment that had no room for a line of this text. */
  emptyRoomPt?: number;
  /** The page bottom that the last row was measured against, or undefined without a limit. */
  measuredTo?: number;
}

interface Group {
  readonly first: number;
  readonly last: number;
  readonly source: SemanticTableRow;
  heads: Head[];
  physicalHeights: number[];
  heights: number[];
  active: boolean;
  /** The last row is `hRule="exact"`: the last fragment clips what the rows cannot hold. */
  clipsTail?: true;
  /**
   * Where the merged text starts in the open fragment. `pending` marks a fragment that opened
   * with the continuation of a split row: the last row grows when the next row is offered,
   * once the continued part has been placed.
   */
  fragmentStart?: { readonly index: number; readonly top: number; pending?: boolean };
  headRecord?: TableRowFragmentRecord;
  /** The merges that share rows and take this path with it (`stableFamily`). */
  family?: readonly Group[];
  /** Growing this row leaves every merge start in place. */
  commonLast?: number;
}

/**
 * The progress of the carried merges of a nested table between two pages. Layout can place the
 * same continuation more than once, so a saved state never changes.
 */
export type VMergeCarryState = ReadonlyMap<string, SavedGroup>;

type SavedGroup = Readonly<
  Pick<Group, 'physicalHeights' | 'heights' | 'headRecord' | 'clipsTail'> & {
    readonly heads: readonly Readonly<Head>[];
  }
>;

/** Where a nested table (`w:tbl` in a `w:tc`, `CT_Tc`, §17.4.65) places its merges. */
export interface NestedVMergeCarry {
  readonly depth: number;
  /** Where the page starts, when the table opens it. */
  readonly pageTop?: number;
  /** The row that a page break split. A merge it starts without saved progress is not carried. */
  readonly continuedRow?: number;
  /** The progress saved by the fragment before. */
  readonly state?: VMergeCarryState;
}

export interface VMergeFragmentCarry {
  rowAt(index: number, row: SemanticTableRow, top: number, bottom: number): SemanticTableRow;
  optionsAt(index: number, top: number, bottom: number): RowVMergeLayoutOptions | undefined;
  adjustPlacement(
    index: number,
    placed: LayoutRowBoundedResult,
    bottom: number
  ): LayoutRowBoundedResult;
  /**
   * Whether merged text this row still carries places a line between `top` and `bottom`.
   * `undefined` when the row carries no text past a page break, so the row's own cells decide.
   * The last row of a span can continue only to hold the merged text, and then its own cells
   * have nothing left to place.
   */
  carriedTextFitsAt(index: number, top: number, bottom: number): boolean | undefined;
  /** A split row continues at `top` in a new fragment, so the merged text starts there. */
  continuedAt(index: number, top: number): void;
  finish(rows: TableRowFragmentRecord[]): TableRowFragmentRecord[];
  /** The progress a later fragment restores, after `publish`; undefined with no merge open. */
  save(nextIndex: number): VMergeCarryState | undefined;
  publish(
    records: TableRowFragmentRecord[],
    sources: SemanticTableRow[],
    insets: Map<TableRowFragmentRecord, ReadonlyMap<string, CellContentInsets>>,
    left: number
  ): { rows: TableRowFragmentRecord[]; sources: SemanticTableRow[] };
}

const continuing = new WeakMap<SemanticTableRow, boolean>();

/** Whether a cell of `row` continues a vertical merge. */
function continuesMerge(row: SemanticTableRow): boolean {
  let known = continuing.get(row);
  if (known === undefined)
    continuing.set(row, (known = row.cells.some((cell) => cell.vMergeContinue)));
  return known;
}

/**
 * `sorted` (by first row) split into runs of merges that share rows. `last` is the last row
 * that a run covers.
 */
function overlappingClusters(sorted: readonly Group[]): { members: Group[]; last: number }[] {
  const clusters: { members: Group[]; last: number }[] = [];
  for (const group of sorted) {
    const open = clusters.at(-1);
    if (open && group.first <= open.last) {
      open.members.push(group);
      open.last = Math.max(open.last, group.last);
    } else clusters.push({ members: [group], last: group.last });
  }
  return clusters;
}

/** Whether `group` decides activation for its family: the first member, or a lone merge. */
const leadsFamily = (group: Group): boolean => (group.family?.[0] ?? group) === group;

/**
 * Merges whose rows can cross a page while their text uses a cursor. Their content must flow
 * across pages (`flowsAcrossPages`, `table-vmerge-carry-content.ts`).
 */
export function createVMergeFragmentCarry(
  structure: SemanticTableStructure,
  rows: readonly SemanticTableRow[],
  deps: TableFlowDeps,
  left: () => number,
  tableTop: number,
  nested?: NestedVMergeCarry
): VMergeFragmentCarry {
  const depth = nested?.depth ?? 0;
  const groups: Group[] = [];
  const atRow = new Map<number, Group[]>();
  const headsAtRow = new Map<number, Set<string>>();
  const rowIndex = new Map(rows.map((row, index) => [row.id, index]));
  // Most tables continue no merge; a structure read keeps its rows, so each row is asked once.
  const spans = rows.some(continuesMerge) ? resolveVMergeSpans(rows) : new Map<string, number>();
  const grouped = new Map<string, Group>();
  let work = 0;
  for (const [index, row] of rows.entries()) {
    for (const cell of row.cells) {
      const count = spans.get(cell.id) ?? 1;
      if (count < 2 || cell.vMergeContinue) continue;
      work += count;
      if (work > 100_000 || grouped.size >= 4096) break;
      const last = index + count - 1;
      if (last >= rows.length) continue;
      const key = `${index}:${last}`;
      let group = grouped.get(key);
      if (!group) {
        group = {
          first: index,
          last,
          source: row,
          heads: [],
          physicalHeights: [],
          heights: [],
          active: false,
        };
        grouped.set(key, group);
      }
      group.heads.push({ cell, cursor: null, complete: false });
    }
    if (work > 100_000 || grouped.size >= 4096) break;
  }
  if (
    work <= 100_000 &&
    grouped.size < 4096 &&
    !structure.float &&
    // A saved merge has text on an earlier page, so it continues in every case.
    // A floating object above the table cannot change any of these row heights.
    (nested?.state !== undefined ||
      !deps
        .pageExclusionZones?.()
        .some(({ verticalBand: band }) => band.y + band.height > tableTop + EPSILON))
  ) {
    const candidates = [...grouped.values()].sort((a, b) => a.first - b.first);
    const nodeBudget = { remaining: 100_000 };
    const validGroup = (group: Group): boolean => {
      // An `hRule="exact"` head row (§17.18.37) clips its cells on the older path.
      const fixedHead = rows[group.first]!.height.rule === 'exact';
      if (
        !group.heads.every((head) =>
          flowsAcrossPages(head.cell, nodeBudget, fixedHead, deps.inlineDrawingLayout)
        )
      )
        return false;
      for (let index = group.first; index <= group.last; index++) {
        const row = rows[index]!;
        // A header row (`w:tblHeader`, §17.4.49) repeats only outside a cell.
        if (row.isHeader && !nested) return false;
        const cells = new Map<number, SemanticTableCell>();
        for (const cell of row.cells) {
          if (cells.has(cell.gridColumn)) return false;
          cells.set(cell.gridColumn, cell);
        }
        for (const head of group.heads) {
          const matching = cells.get(head.cell.gridColumn);
          if (
            !matching ||
            matching.gridSpan !== head.cell.gridSpan ||
            (index > group.first && !matching.vMergeContinue)
          ) {
            return false;
          }
        }
      }
      return true;
    };
    // Merges that share a row form one cluster. A cluster of one merge group takes this path
    // alone. A larger cluster takes it only if the merges agree on shared heights.
    for (const { members, last } of overlappingClusters(candidates)) {
      if (members.length > 1 && !stableFamily(members, last)) continue;
      if (!members.every(validGroup)) continue;
      const commonLast = members.every((member) => member.last === last);
      for (const group of members) {
        if (members.length > 1) {
          group.family = members;
          if (commonLast) group.commonLast = last;
        }
        groups.push(group);
        let ids = headsAtRow.get(group.first);
        if (!ids) {
          ids = new Set();
          headsAtRow.set(group.first, ids);
        }
        for (const head of group.heads) ids.add(head.cell.id);
        for (let index = group.first; index <= group.last; index++) {
          const here = atRow.get(index);
          if (here) here.push(group);
          else atRow.set(index, [group]);
        }
      }
    }
  }

  for (const group of nested?.state ? groups : []) {
    const saved = nested!.state!.get(`${group.first}:${group.last}`);
    if (!saved) continue;
    const { heads, ...progress } = saved;
    Object.assign(group, progress, { heads: heads.map((head) => ({ ...head })), active: true });
    group.heights = [...saved.heights];
  }

  /**
   * ECMA-376 Part 1, w:vMerge (CT_VMerge, §17.4.84), w:cantSplit (CT_OnOff, §17.4.6)
   * and w:trHeight (CT_Height, §17.4.80, ST_HeightRule, §17.18.37).
   * Each physical row can have an exact height or a minimum that moves
   * as a whole. Only a common last row can grow during preparation.
   */
  function stableFamily(cluster: readonly Group[], last: number): boolean {
    const first = cluster[0]!.first;
    // Predict a later merge start from the heights of the rows above it. Cell
    // spacing adds gaps between rows that the prediction does not hold, so such a table keeps
    // families to one head row.
    if (!tableBordersCollapse(structure) && cluster.some((group) => group.first !== first))
      return false;
    for (let index = first; index <= last; index++) {
      const { height, cantSplit } = rows[index]!;
      if (height.rule === 'exact') continue;
      if (
        !cantSplit ||
        height.rule !== 'atLeast' ||
        height.valuePt <= 0 ||
        !tableBordersCollapse(structure)
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * Whether a prepared group takes this path at `top`: a page break cuts its rows, and each row
   * fits a page. `table-vmerge-boundary.ts` and the head-row split decide the other merges.
   */
  function wantsCarry(group: Group, top: number, bottom: number): boolean {
    const total = group.heights.reduce((sum, height) => sum + height, 0);
    return (
      top + total > bottom + EPSILON &&
      group.physicalHeights.every((height) => height <= bottom + EPSILON)
    );
  }

  /** Activate the group, with every merge of its family when one of them needs the carry. */
  function activate(group: Group, top: number, bottom: number): void {
    const family = group.family ?? [group];
    if (!family.every(prepare)) return;
    // Members are ordered by start row. Walk the shared rows once, even
    // when many merges start inside a long one.
    let at = top;
    let index = group.first;
    const needsCarry = family.some((member) => {
      while (index < member.first) at += sharedRowHeight.get(index++) ?? 0;
      return wantsCarry(member, at, bottom);
    });
    if (!needsCarry) return;
    if (!family.every((member) => member.physicalHeights.every((h) => h <= bottom + EPSILON)))
      return;
    for (const member of family) member.active = true;
  }

  /** The active groups that cover the row at `index`. */
  const activeAt = (index: number): Group[] =>
    (atRow.get(index) ?? []).filter((group) => group.active);

  /** Dependencies for a measuring layout: no writes, sinks, or budgets, and its own line ids. */
  function probeDepsFor(linePrefix: string): TableFlowDeps {
    let lineId = 0;
    return {
      ...stripAnchorSinksForProbe(deps),
      cache: readOnlyBreakCache(deps.cache),
      borderOwnershipBudget: undefined,
      vMergeResolveBudget: undefined,
      onCellBreakKey: undefined,
      nextLineId: () => `${linePrefix}-${lineId++}`,
    };
  }

  // Remove all heads that start here together. A later merge must not size
  // a shared row while we measure an earlier merge against the same row.
  function emptied(index: number, row: SemanticTableRow): SemanticTableRow {
    const headIds = headsAtRow.get(index);
    if (!headIds) return row;
    return rowWithoutHeadContent(row, headIds, structure.columnWidthsPt, deps);
  }

  // Every member uses the same measurement of a shared row.
  const sharedRowHeight = new Map<number, number>();

  function prepare(group: Group): boolean {
    // The probe runs at zero, above the real table. Omit earlier wrap bands.
    const probeDeps = { ...probeDepsFor('probe-vmerge-fragment'), pageExclusionZones: undefined };
    const cols = structure.columnWidthsPt;
    const spacing = structure.cellSpacingPt;
    const heights: number[] = [];
    for (let index = group.first; index <= group.last; index++) {
      const row = rows[index]!;
      const shared = group.family !== undefined;
      const height =
        sharedRowHeight.get(index) ??
        measureRowHeight(emptied(index, row), cols, left(), depth, probeDeps, spacing);
      if (shared) sharedRowHeight.set(index, height);
      heights.push(height);
    }
    if (heights.some((height) => !Number.isFinite(height) || height < 0)) return false;
    group.physicalHeights = [...heights];
    let total = heights.reduce((sum, height) => sum + height, 0);
    // Only the last row grows for the merged text. When its height is fixed, the last fragment
    // clips the text at its bottom. A page break can leave part of a row empty, so text that
    // fits the unbroken rows can still reach past the last one. The clip then shows the line
    // it cuts, the way a fixed row does.
    if (rows[group.last]!.height.rule === 'exact') group.clipsTail = true;
    for (const head of group.heads) {
      const needed = measureRowHeight(
        { ...group.source, height: { rule: 'auto' }, cells: [head.cell] },
        cols,
        left(),
        depth,
        probeDeps,
        spacing
      );
      if (!Number.isFinite(needed) || needed < 0) return false;
      if (needed > total + EPSILON) {
        // A fixed last row cannot grow: `clipsTail` clips the rest in the last fragment.
        if (group.clipsTail) continue;
        // No later merge starts below a common last row. Each member can
        // request room there. `optionsAt` takes the maximum once for the row.
        if (group.family && group.commonLast !== group.last) return false;
        heights[group.last - group.first]! += needed - total;
        total = needed;
      }
    }
    group.heights = heights;
    return true;
  }

  // At a page break a w:vMerge (CT_VMerge, ECMA-376 Part 1, §17.4.84)
  // keeps the original cell's padding. Its top border comes from the opening
  // row's w:top (CT_Border, §17.4.74) or w:tblBorders (CT_TblBorders, §17.4.38).
  // Repeated headers have a separate boundary with the following row.
  const openingBands = new Map<number, number>();
  function openingInsets(
    group: Group,
    index: number
  ): ReadonlyMap<string, CellContentInsets> | undefined {
    if (
      index <= group.first ||
      !tableBordersCollapse(structure) ||
      (structure.rows[0]?.isHeader && !nested)
    )
      return undefined;
    let band = openingBands.get(index);
    if (band === undefined) {
      band = fragmentTopBandPt(structure, rows[index]!);
      openingBands.set(index, band);
    }
    const result = new Map<string, CellContentInsets>();
    for (const { cell } of group.heads) {
      const before = deps.cellContentInsets?.get(cell.id) ?? sharedCellContentInsets(cell, true);
      const top = cell.margins.top + band;
      if (Math.abs(top - before.top) > EPSILON) result.set(cell.id, { ...before, top });
    }
    return result.size ? result : undefined;
  }

  /**
   * Whether the merged text that starts at `top` opens its page. No later page then gives it
   * more room, so a nested table (`w:tbl` in a `w:tc`, §17.4.65) splits here and does not move.
   */
  const opensPage = (group: Group, top: number): boolean =>
    group.headRecord !== undefined ||
    Math.abs(top - (nested ? (nested.pageTop ?? Infinity) : 0)) <= EPSILON;

  function withOpening(
    base: TableFlowDeps,
    opening: ReadonlyMap<string, CellContentInsets> | undefined,
    rowAtPageStart = false
  ): TableFlowDeps {
    return {
      ...base,
      rowAtPageStart,
      ...(opening
        ? { cellContentInsets: new Map([...(base.cellContentInsets ?? []), ...opening]) }
        : {}),
    };
  }

  /** Lay out what is left of the text of `head` between `top` and `bottom`. */
  function placeRest(
    group: Group,
    head: Head,
    top: number,
    bottom: number,
    x: number,
    placementDeps: TableFlowDeps,
    fixed?: { readonly cell: SemanticTableCell; readonly heightPt: number }
  ): LayoutRowBoundedResult {
    const row: SemanticTableRow = {
      ...group.source,
      height: fixed ? { rule: 'exact', valuePt: fixed.heightPt } : { rule: 'auto' },
      cantSplit: false,
      cells: [{ ...(fixed?.cell ?? head.cell), vAlign: 'top' }],
    };
    const cursors = initialCellCursors(row);
    if (head.cursor) cursors[0] = head.cursor;
    return layoutRowFragmentBounded(
      row,
      structure.columnWidthsPt,
      x,
      top,
      bottom,
      false,
      head.cursor !== null,
      depth,
      { ...placementDeps, mergedTextContinues: true },
      cursors,
      structure.cellSpacingPt
    );
  }

  /**
   * The placement of the rest of the text of `head` without a page break, or undefined when the
   * text needs more than this page and the next. Layout asks on each page, so a longer text is
   * not measured to its end. `roomPt` is the height of the rows that are left for the text.
   */
  function measureRest(
    group: Group,
    head: Head,
    top: number,
    bottom: number,
    roomPt: number,
    probeDeps: TableFlowDeps
  ): LayoutRowBoundedResult | undefined {
    if (
      Number.isFinite(bottom) &&
      top + roomPt > 2 * bottom &&
      placeRest(group, head, top, 2 * bottom, left(), probeDeps).remainder !== null
    )
      return undefined;
    const whole = placeRest(group, head, top, Infinity, left(), probeDeps);
    if (whole.remainder !== null || !Number.isFinite(whole.bottom) || whole.bottom < top)
      throw new TablePaginationError(
        'table-row-split-unsupported',
        'Cannot measure the remaining merged text'
      );
    return whole;
  }

  function placeHead(
    group: Group,
    head: Head,
    first: TableRowFragmentRecord,
    bottom: number,
    x: number,
    final: boolean,
    placementDeps: TableFlowDeps
  ): TableCellFragmentRecord {
    // The fragment that ends the span places the rest of the text as one exact row, so the
    // line it cuts shows partly and the text below the span stays in the document.
    const clips = final && group.clipsTail === true;
    // The last piece is placed as a plain cell, because a merge head never clips to its row.
    const { headsVerticalMerge: _head, restartsVerticalMerge: _restart, ...plainCell } = head.cell;
    // `adjustedLastRow` made the last row hold the rest of the text. It is placed as measured.
    const cut = final && !clips ? (head.measuredTo ?? Infinity) : bottom;
    let blocks: readonly BlockFragmentRecord[] = [];
    if (!head.complete) {
      const fixed = clips ? { cell: plainCell, heightPt: bottom - first.box.y } : undefined;
      const placed = placeRest(group, head, first.box.y, cut, x, placementDeps, fixed);
      const cell = placed.record.cells[0]!;
      blocks = cell.blocks;
      if (holdsText(blocks)) head.started = true;
      else head.emptyRoomPt = bottom - first.box.y;
      head.complete = placed.remainder === null;
      head.cursor = placed.remainder?.[0] ?? null;
      if (!head.complete && !head.cursor)
        throw new TablePaginationError(
          'table-row-split-unsupported',
          'Merged text lost its continuation cursor'
        );
    }
    const original = group.headRecord!.cells.find((cell) => cell.id === head.cell.id)!;
    return {
      ...original,
      blocks,
      vMergeContinue: false,
      paintInert: false,
      box: {
        ...original.box,
        x: x + original.box.x - group.headRecord!.box.x,
        y: first.box.y,
        height: bottom - first.box.y,
      },
    };
  }

  // A page cut can leave less than one line unused. The unbroken height cannot
  // predict that loss. Measure the carried cursor again before placing this fragment.
  function growForRemainingText(group: Group, index: number, top: number, bottom: number): void {
    const start = group.fragmentStart;
    // The rows above `index` in this fragment hold the text from `textTop`, and they already
    // have their place: only the rows from `index` on can still grow.
    let textTop = top;
    if (start?.pending && start.index < index) {
      start.pending = false;
      textTop = start.top;
    } else if (start && (start.index !== index || start.top === top)) return;
    else group.fragmentStart = { index, top };
    if (rows[group.last]!.height.rule === 'exact') return;
    const probeDeps = withOpening(
      probeDepsFor('probe-vmerge-remainder'),
      openingInsets(group, group.fragmentStart?.index ?? index)
    );
    const available =
      top -
      textTop +
      group.heights.slice(index - group.first).reduce((sum, height) => sum + height, 0);
    let needed = available;
    for (const head of group.heads) {
      if (head.complete) continue;
      const whole = measureRest(group, head, textTop, bottom, available, probeDeps);
      // The last row grows again on the page where a longer text ends.
      needed = Math.max(needed, (whole?.bottom ?? 2 * bottom) - textTop);
    }
    if (needed > available + EPSILON)
      group.heights[group.last - group.first]! += needed - available;
  }

  function adjustedLastRow(
    group: Group,
    placed: LayoutRowBoundedResult,
    bottom: number
  ): LayoutRowBoundedResult {
    const top = group.fragmentStart?.top ?? placed.record.box.y;
    const probeDeps = withOpening(
      probeDepsFor('probe-vmerge-final-row'),
      openingInsets(group, group.fragmentStart?.index ?? group.last),
      opensPage(group, top)
    );
    // A nested table places its merges in another way when it is only measured. The result here
    // must be the one that `placeHead` gets.
    const placingDeps = { ...probeDeps, measuringOnly: deps.measuringOnly };
    let requiredBottom = placed.bottom;
    const room = placed.record.box.y - top + group.heights.at(-1)!;
    const pending = group.heads
      .filter((head) => !head.complete)
      .map((head) => {
        const whole = measureRest(group, head, top, bottom, room, placingDeps);
        requiredBottom = Math.max(requiredBottom, whole?.bottom ?? Infinity);
        return { head, whole };
      });
    const end = Math.min(bottom, requiredBottom);
    let incomplete = false;
    let fitted = placed.fitted;
    let progresses = placed.remainder !== null;
    for (const { head, whole } of pending) {
      const fits = whole !== undefined && requiredBottom <= bottom + EPSILON;
      const probe = fits ? whole : placeRest(group, head, top, end, left(), placingDeps);
      head.measuredTo = fits ? undefined : end;
      incomplete ||= probe.remainder !== null;
      progresses ||= holdsText(probe.record.cells[0]!.blocks);
      // Text that ends above this row is no reason to start the row on this page.
      fitted ||= probe.fitted && probe.bottom > placed.record.box.y + EPSILON;
    }
    if (end <= placed.bottom + EPSILON && !incomplete)
      return fitted === placed.fitted ? placed : { ...placed, fitted };
    // Repeated header rows can leave less than a line on each page. The fragment before had no
    // more room and placed no text, so another page does not help: the rest of the text stays
    // here and runs past the page bottom, as the text of an ordinary row does.
    if (
      !progresses &&
      pending.every(({ head }) => bottom - top <= (head.emptyRoomPt ?? -1) + EPSILON)
    ) {
      incomplete = false;
      fitted = true;
      for (const { head } of pending) head.measuredTo = undefined;
    }
    const height = end - placed.record.box.y;
    const record: TableRowFragmentRecord = {
      ...placed.record,
      box: { ...placed.record.box, height },
      cells: placed.record.cells.map((cell) => ({
        ...cell,
        box: { ...cell.box, height: height - (cell.box.y - placed.record.box.y) },
      })),
    };
    // Completed neighbours must not restart when only the merged head needs another page.
    const completed = initialCellCursors(rows[group.last]!).map((cursor, index) => ({
      ...cursor,
      blockIndex: rows[group.last]!.cells[index]!.blocks.length,
    }));
    return {
      ...placed,
      record,
      bottom: end,
      fitted,
      remainder: placed.remainder ?? (incomplete ? completed : null),
    };
  }

  /**
   * Align the merged text of `aligned` (heads of `group`) against the lowest line of the other
   * cells in a split last row.
   */
  function alignAboveSplitRow(
    group: Group,
    aligned: readonly Head[],
    last: TableRowFragmentRecord,
    placed: Map<string, TableCellFragmentRecord>
  ): void {
    const headIds = new Set(group.heads.map((head) => head.cell.id));
    let lineBottom = Number.NEGATIVE_INFINITY;
    for (const cell of last.cells) {
      if (headIds.has(cell.id)) continue;
      for (const block of cell.blocks) lineBottom = Math.max(lineBottom, blockBottom(block));
    }
    for (const head of aligned) {
      const cell = placed.get(head.cell.id);
      if (!cell || head.cell.vAlign === 'top' || cell.blocks.length === 0) continue;
      const room = lineBottom - Math.max(...cell.blocks.map(blockBottom));
      if (room > EPSILON)
        placed.set(head.cell.id, {
          ...cell,
          blocks: shiftBlocks(cell.blocks, cellAlignmentShift(head.cell.vAlign, room)),
        });
    }
  }

  /**
   * The content insets of the head cells of `group` in a fragment that a page break cuts,
   * where the merge's first and last rows in the fragment are `first` and `last`. A carried
   * fragment's first row does not hold the head cells, so their insets start from the shared
   * ones there.
   *
   * The merged cell closes the fragment with that row, so its bottom inset is the one its
   * own cell in that row uses, as the cells beside it do. A merge that reaches the table's
   * last row reserves the table's outer bottom rule (`w:bottom`, ECMA-376 Part 1 §17.4.4;
   * `CT_Border`, §17.3.4) inside its own box. A fragment that the merge continues past places
   * that rule as the cells beside it do. Without this, the merged cell's closing rule sits one
   * rule width above theirs.
   * When `last` is the head row, the head cell is that own cell: it then reserves what a cell
   * that does not close the table reserves, unless the row splits and its placement reserved
   * the inside rule at the cut (`cutRowContentDeps`).
   * Only the bottom inset changes. The other sides keep what the head row's placement gave.
   */
  function cutInsets(
    group: Group,
    first: TableRowFragmentRecord,
    last: TableRowFragmentRecord,
    opening: ReadonlyMap<string, CellContentInsets> | undefined,
    insets: ReadonlyMap<TableRowFragmentRecord, ReadonlyMap<string, CellContentInsets>>
  ): ReadonlyMap<string, CellContentInsets> | undefined {
    if (!tableBordersCollapse(structure)) return undefined;
    const lastRow = rows[rowIndex.get(last.id)!]!;
    const cut = new Map(opening);
    for (const { cell } of group.heads) {
      const closing = lastRow.cells.find((other) => other.gridColumn === cell.gridColumn);
      if (!closing) continue;
      const own = insets.get(last)?.get(closing.id);
      const bottom =
        closing.id !== cell.id
          ? (own ?? sharedCellContentInsets(closing, true)).bottom
          : last.hasContinuation && own
            ? own.bottom
            : cellContentInsets({ ...cell, contentBottomIsOuter: false }, true).bottom;
      const before =
        opening?.get(cell.id) ??
        insets.get(first)?.get(cell.id) ??
        sharedCellContentInsets(cell, true);
      if (before.bottom !== bottom) cut.set(cell.id, { ...before, bottom });
    }
    return cut.size > 0 ? cut : undefined;
  }

  /** For each active merge, the indexes of its rows' records. A repeated header row is none. */
  function coveredRecords(records: readonly TableRowFragmentRecord[]): Map<Group, number[]> {
    const covered = new Map<Group, number[]>();
    for (const [index, record] of records.entries()) {
      const authored = rowIndex.get(record.id);
      if (record.isHeaderRepeat || authored === undefined) continue;
      for (const group of activeAt(authored)) {
        const indexes = covered.get(group);
        if (indexes) indexes.push(index);
        else covered.set(group, [index]);
      }
    }
    return covered;
  }

  /**
   * Place the share of the merged text of `group` that the records at `indexes` hold, and
   * publish it into the head row of their fragment (`table-vmerge-head-rows.ts`).
   */
  function publishGroup(
    group: Group,
    records: readonly TableRowFragmentRecord[],
    indexes: readonly number[],
    x: number,
    edits: HeadRowEdits,
    insets: ReadonlyMap<TableRowFragmentRecord, ReadonlyMap<string, CellContentInsets>>
  ): void {
    const firstIndex = indexes[0]!;
    const first = records[firstIndex]!;
    const last = records[indexes[indexes.length - 1]!]!;
    // Only the first fragment of the merge holds the authored head row.
    const holdsHeadRow = first.id === group.source.id;
    const atPageStart = opensPage(group, first.box.y);
    if (!group.headRecord) {
      if (!holdsHeadRow)
        throw new TablePaginationError(
          'table-row-split-unsupported',
          'Merged text has no placed head row'
        );
      group.headRecord = first;
    }
    const bottom = last.box.y + last.box.height;
    const endsInLastRow = rowIndex.get(last.id) === group.last;
    const final = endsInLastRow && !last.hasContinuation;
    // `w:vAlign` (`CT_VerticalJc`, ECMA-376 Part 1 §17.4.83): "This element specifies the
    // vertical alignment for text within the current table cell." The merged text keeps its
    // alignment in the fragment where its first line is placed: the fragment that holds the
    // head row, or a later one when no line fits beside the head row. This holds also when the
    // text goes on to the next page. A fragment that continues text placed on an earlier page
    // fills from the top. The specification does not define alignment for a cell that breaks
    // across pages, so this split is a layout rule.
    const startedBefore = new Set(
      group.heads.filter((head) => head.started).map((head) => head.cell.id)
    );
    const opening = openingInsets(group, rowIndex.get(first.id)!);
    const cellInsets = final ? opening : cutInsets(group, first, last, opening, insets);
    // The border at a page break can be thinner than the one that `adjustedLastRow` measured the
    // text with. When the last row itself breaks, place the text as measured. Otherwise a line
    // more can fit here, and the next page gets a row with no text left to place.
    const placementDeps = withOpening(deps, endsInLastRow ? opening : cellInsets, atPageStart);
    const placed = new Map(
      group.heads.map((head) => [
        head.cell.id,
        placeHead(group, head, first, bottom, x, final, placementDeps),
      ])
    );
    group.fragmentStart = undefined;
    // When the last row splits while the text goes on, that row ends at its lowest line,
    // not at the page bottom. Text that starts here is aligned against that line instead.
    const splitTail =
      last.hasContinuation === true && group.heads.some((head) => !head.complete)
        ? group.heads.filter((head) => !startedBefore.has(head.cell.id))
        : [];
    if (splitTail.length > 0) alignAboveSplitRow(group, splitTail, last, placed);
    const topAligned = new Set([...startedBefore, ...splitTail.map((head) => head.cell.id)]);

    const kind: HeadRowKind = holdsHeadRow ? 'placed' : 'carried';
    const previous = edits.current(kind, firstIndex, group.source.id);
    const base =
      previous?.record ?? (holdsHeadRow ? first : carriedHeadRow(group.headRecord, first, x));
    const source = previous?.source ?? group.source;
    edits.publish(
      kind,
      firstIndex,
      {
        record: withCells(base, placed),
        source: topAligned.size > 0 ? withTopAlignedCells(source, topAligned) : source,
      },
      previous,
      cellInsets
    );

    if (
      final &&
      rows[group.last]!.height.rule !== 'exact' &&
      group.heads.some((head) => !head.complete)
    ) {
      throw new TablePaginationError(
        'table-row-split-unsupported',
        'Merged text remains after its authored row span'
      );
    }
  }

  return {
    rowAt(index, row, top, bottom) {
      const here = atRow.get(index);
      if (!here) return row;
      for (const group of here) {
        // A family decides once, through its first member, when the first head row is placed.
        if (
          index === group.first &&
          index !== nested?.continuedRow &&
          !group.active &&
          leadsFamily(group)
        )
          activate(group, top, bottom);
      }
      return here.some((group) => group.active) ? emptied(index, row) : row;
    },
    optionsAt(index, top, bottom) {
      const active = activeAt(index);
      if (active.length === 0) return undefined;
      // The last row's floor includes the remaining merged text, so a
      // nonbreaking tail moves whole to the next page. A tail taller than a
      // page starts on a fresh page and adjustPlacement splits it there.
      let floor = 0;
      for (const group of active) {
        growForRemainingText(group, index, top, bottom);
        floor = Math.max(floor, group.heights[index - group.first]!);
      }
      return { heightFloorPt: floor };
    },
    continuedAt(index, top) {
      for (const group of activeAt(index)) {
        if (!group.fragmentStart) group.fragmentStart = { index, top, pending: true };
      }
    },
    carriedTextFitsAt(index, top, bottom) {
      const ending = activeAt(index).filter((group) => index === group.last);
      const pending = ending.flatMap((group) =>
        group.heads.filter((head) => !head.complete).map((head) => ({ group, head }))
      );
      if (pending.length === 0) return undefined;
      const probeDeps = probeDepsFor('probe-vmerge-carried-start');
      return pending.some(({ group, head }) => {
        return placeRest(group, head, top, bottom, left(), probeDeps).fitted;
      });
    },
    adjustPlacement(index, placed, bottom) {
      if (rows[index]!.height.rule === 'exact') return placed;
      let adjusted = placed;
      for (const group of activeAt(index)) {
        if (index === group.last) adjusted = adjustedLastRow(group, adjusted, bottom);
      }
      return adjusted;
    },
    finish(records) {
      if (!groups.some((group) => group.active)) return records;
      return records.map((row) =>
        isCarriedHeadRow(row) ? { ...row, cells: row.cells.map(withoutZeroHeightBottomEdge) } : row
      );
    },
    save(nextIndex) {
      const state = new Map<string, SavedGroup>();
      for (const group of groups) {
        // A merge that moves with all its rows is decided again on its page.
        const started = (group.family ?? [group]).some((member) => member.headRecord);
        if (!group.active || !started || group.last < nextIndex) continue;
        const { heads, physicalHeights, heights, headRecord, clipsTail } = group;
        state.set(`${group.first}:${group.last}`, {
          physicalHeights,
          heights: [...heights],
          heads: heads.map((head) => ({ ...head })),
          ...(headRecord ? { headRecord } : {}),
          ...(clipsTail ? { clipsTail } : {}),
        });
      }
      return state.size > 0 ? state : undefined;
    },
    publish(records, sources, insets, x) {
      if (!groups.some((group) => group.active)) return { rows: records, sources };
      const edits = createHeadRowEdits(records, insets);
      const covered = coveredRecords(records);
      for (const group of groups) {
        const indexes = covered.get(group);
        if (group.active && indexes) publishGroup(group, records, indexes, x, edits, insets);
      }
      return edits.assemble(sources);
    },
  };
}
