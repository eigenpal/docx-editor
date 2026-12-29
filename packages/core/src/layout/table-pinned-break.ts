// A table positioned against the page or margin that does not fit above the bottom margin.
//
// A `w:tblpPr` table with `w:vertAnchor="page"` or `"margin"` normally keeps its sheet
// position and stays out of the text flow. When its authored box would reach below the
// bottom margin, it breaks across pages in the body flow instead:
//
// - Its leading part is what fits between the body cursor and the bottom margin: the whole
//   rows that fit and the lines of the next row that fit below them. The next row adds no
//   lines when its `w:trHeight` minimum (`hRule="atLeast"`) does not fit there, or when it has
//   `w:cantSplit` (`CT_OnOff`, 17.4.6) and a fresh page holds it (`nextRowStarts`). Since
//   mode 15, `w:tblpYSpec="bottom"` (`ST_YAlign`, 22.9.2.20) against the margin aligns a part
//   that counts the lines of such a `w:cantSplit` row; its minimum height must still fit.
// - It starts at the higher of two tops: the authored position of a box as tall as the
//   leading part, and the top that puts the leading part's bottom at the bottom page edge.
//   A box that ends above the page edge therefore keeps its `w:tblpY`, and bottom alignment
//   is the page-edge top itself.
// - Its first fragment is no taller than the room the body had below its cursor. Since mode 15
//   it also ends at the bottom margin (`positionedTableBreaksAtMargin`); earlier modes run it
//   to the page edge.
// - Later fragments open at the top of the next page. Rows split at line boundaries,
//   `w:cantSplit` rows included. A row with an exact height (`w:trHeight`, 17.4.80, with
//   `w:hRule="exact"`, `ST_HeightRule`, 17.18.37) moves whole to the next page. On a page band
//   that cannot hold it, it fills the band and is cut at the bottom margin. The body flow resumes
//   on the last page as after a breaking text-anchored table (`resumeAfterBreak` in `table-text-float-break.ts`): below the last row
//   and `w:bottomFromText`, or beside a last part that leaves a passage for text.
// - When the start lies above the body cursor, the table would cover text already on the
//   page. Before mode 15 the covered lines move below the leading part, and the first fragment
//   keeps the rows that the moved lines leave room for (`table-covered-lines.ts`). It never
//   reaches below the leading part, so no later row covers the moved lines. Where the lines
//   cannot move, and since mode 15, the table opens the next page and starts there by the same
//   rule.
//
// - Earlier modes break only a table that reaches below the page edge.
// - A table positioned by the text frame its cell paragraphs share (`w:framePr`, `CT_FramePr`,
//   17.3.1.11), with no `w:tblpPr` of its own, follows the earlier modes in every mode: it breaks
//   only below the page edge, and its first fragment can reach that edge.
// - A vertical merge (`w:vMerge`, `CT_VMerge`, 17.4.84) shares its text among its rows. When the
//   rows fit at the authored place with that text shared, the table does not break
//   (`mergedRowsFit`).
//
// Limits, each keeping the sheet-pinned placement:
// - A table entirely outside the text column.
// - A table with a line, a minimum row height, or a nested row taller than the page band.
// - A table whose authored top is already in the bottom margin.
// - Multi-column sections, and `w:doNotBreakWrappedTables`.
// - A table that the page band holds, below an anchor that keeps whole-table placement.
// A merged table that does break still takes its leading part from rows that hold the whole
// merged text in the first row of the merge. So does one whose merged height is not known here:
// beside a wrapping picture or frame, or with a merge that crosses the end of the header rows.
// A next row that belongs to a vertical merge, or that is a header row, always adds its lines.
// Page-anchored bottom alignment, and bottom alignment in earlier modes, leave out a next row
// with `w:cantSplit`, as numeric offsets do.
// Paragraphs that share a text frame with a table do not count toward the height judged here.
// Further differences: `inside`/`outside` alignment resolve as top/bottom, and a nested table row
// moves whole, as it does in every table, instead of splitting at line boundaries.
// A table of one exact-height row that the room holds, but not at its authored top, opens the
// next page at the top of the body instead of at its authored top.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { TableRowFragmentRecord } from './semantic-records.ts';
import { measureTableForPagination, tallestRowPiece } from './table-pagination-measure.ts';
import { measureKeptMergeRows } from './table-kept-merge-measure.ts';
import { measureRowHeight } from './table-row-probes.ts';
import { rowMinimumFits } from './table-row-minimum-fit.ts';
import { closingCellSpacingPt, closingReservePt } from './table-cell-spacing.ts';
import {
  closingRowDeps,
  exactTerminalBorderPt,
  tableTerminalDeps,
} from './table-exact-terminal-border.ts';
import { floatingTableCellDeps } from './floating-table-squares.ts';
import { tableRefusesOverlap } from './table-float-overlap.ts';
import {
  createTableBorderOwnershipBudget,
  createTableVMergeResolveBudget,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import type { SemanticTableStructure, TableAnchorFrames } from './semantic-table.ts';
import { tableFloatOriginY, type TableVerticalAnchorFrames } from './table-float-position.ts';
import { positionedTableOriginX } from './table-origin.ts';
import { tableTextFrame } from './framed-table-float.ts';
import type { TableFlowCursor } from './table-flow-cursor.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { fragmentCitesFootnote } from './note-area-fit.ts';
import { leavesNoPassage } from './table-wrap-zone.ts';
import type { CoveredBand } from './table-covered-lines.ts';

const EPSILON = 0.001;

/** Where the body stands when it reaches a positioned table, in page-content points. */
export interface PinnedTableFlow {
  /** The body cursor. */
  readonly top: number;
  /** Bottom of the page content box. */
  readonly bottom: number;
  readonly frames: TableAnchorFrames;
  readonly verticalFrames: TableVerticalAnchorFrames;
  /** The width the table structure was read against. */
  readonly width: number;
}

/**
 * Which positioned tables may break: their anchor paragraph does not keep whole-table
 * placement (a page or column break or space before it, or an anchor shared with another
 * table). A table taller than the page band breaks whatever its anchor. Carried on the table
 * deps, which every probe and placement copies.
 */
export interface PinnedBreakDeps {
  readonly pinnedBreakAllowed?: (tableId: string) => boolean;
}

/** The positioned-table facts a body pass gives its table deps. */
export function positionedTableDeps(
  anchors: readonly { readonly table: OoxmlElement }[],
  policy: ReadonlyMap<string, boolean>
): { readonly floatRefusesOverlap?: (tableId: string) => boolean } & PinnedBreakDeps {
  const refusing = new Set(
    anchors.filter(({ table }) => tableRefusesOverlap(table)).map(({ table }) => table.id)
  );
  return {
    floatRefusesOverlap: (tableId) => refusing.has(tableId),
    pinnedBreakAllowed: (tableId) => policy.get(tableId) !== false,
  };
}

/** Where a breaking positioned table's first fragment opens and how far it may reach. */
export interface PinnedTableBreak {
  readonly top: number;
  /** Bottom of the band the first fragment may fill, in page-content points. */
  readonly firstBottom: number;
  /** Set where the lines that the leading part covers can move below it. */
  readonly covers?: LeadingPartCover;
}

/** What a leading part that starts above the body cursor covers, in page-content points. */
interface LeadingPartCover {
  /** The leading part with its closing room, and its text distances above and below. */
  readonly band: CoveredBand;
  /** Bottom of the leading part with its closing room, without its text distance. */
  readonly bottom: number;
  /** Bottom of the least part that stays on the page: the header rows and the first body row. */
  readonly leastBottom: number;
}

type TableBreakMeasure = ReturnType<typeof measureTableForPagination>;

interface TableProbe {
  readonly frame: string;
  readonly width: number;
  readonly structure: SemanticTableStructure;
  readonly fragment: TableBreakMeasure;
  readonly room: number | undefined;
}

const probes = new WeakMap<TableFlowDeps, WeakMap<OoxmlElement, TableProbe>>();

/**
 * ECMA-376 Part 1, w:tblpPr (CT_TblPPr, §17.4.57), wp:anchor (CT_Anchor, §20.4.2.3).
 * Both the float decision and row pagination measure the whole table at (0, 0)
 * without page exclusion zones. Share that measurement within one body pass.
 * Drawings also read the current page and column. Keep only the latest frame.
 */
export function probeTable(
  table: OoxmlElement,
  structure: SemanticTableStructure,
  width: number,
  deps: TableFlowDeps,
  opening?: number | { readonly room: number }
): TableBreakMeasure {
  const firstBodyRow = typeof opening === 'number' ? opening : undefined;
  const room = typeof opening === 'object' ? opening.room : undefined;
  // The opening needs w:tblHeader rows (CT_OnOff, ECMA-376 Part 1 §17.4.49)
  // and one body row. If w:vMerge (CT_VMerge, §17.4.84) crosses that boundary,
  // w:vAlign (CT_VerticalJc, §17.4.83) can move the first line. Keep the full probe.
  const count =
    firstBodyRow !== undefined &&
    !structure.rows[firstBodyRow + 1]?.cells.some((cell) => cell.vMergeContinue)
      ? firstBodyRow + 1
      : structure.rows.length;
  const frame = deps.inlineDrawingLayout ? deps.tableProbeFrame?.() : '';
  let tables = probes.get(deps);
  if (frame !== undefined) {
    const known = tables?.get(table);
    if (
      known &&
      known.frame === frame &&
      known.width === width &&
      known.structure === structure &&
      (known.fragment.rows.length >= count ||
        (known.room !== undefined && room !== undefined && room <= known.room))
    )
      return known.fragment;
    if (!tables) probes.set(deps, (tables = new WeakMap()));
  }
  const measured =
    count < structure.rows.length
      ? { ...structure, rows: structure.rows.slice(0, count) }
      : structure;
  const fragment = measureTableForPagination(measured, deps, room);
  if (frame !== undefined) tables!.set(table, { frame, width, structure, fragment, room });
  return fragment;
}

/**
 * Bottoms of the pieces a row can break between, in probe coordinates: each line, and each
 * nested table row as a whole, since the paginator never splits a nested row.
 */
function lineBottoms(row: TableRowFragmentRecord, out: number[]): number[] {
  for (const cell of row.cells) {
    for (const block of cell.blocks) {
      if (block.kind === 'table') {
        for (const nested of block.rows) out.push(nested.box.y + nested.box.height);
        continue;
      }
      for (const line of block.lines) out.push(line.box.y + line.box.height);
    }
  }
  return out;
}

/**
 * Height the first fragment needs to open: the header rows, which move as one group, and the
 * first line of the first body row.
 */
export function openingHeight(fragment: TableBreakMeasure): number {
  let bottom = 0;
  let index = 0;
  for (; index < fragment.rows.length && fragment.rows[index]!.isHeaderRow; index++) {
    const header = fragment.rows[index]!;
    bottom = header.box.y + header.box.height;
  }
  const row = fragment.rows[index];
  if (!row) return bottom;
  const rowBottom = row.box.y + row.box.height;
  // Every cell must place its first line, so the opening is the lowest of those first lines.
  let opening = row.box.y;
  let last = row.box.y;
  for (const cell of row.cells) {
    const bottoms = lineBottoms({ ...row, cells: [cell] }, []);
    if (bottoms.length === 0) continue;
    opening = Math.max(
      opening,
      bottoms.reduce((min, value) => Math.min(min, value), Infinity)
    );
    last = Math.max(
      last,
      bottoms.reduce((max, value) => Math.max(max, value), row.box.y)
    );
  }
  if (opening <= row.box.y) return rowBottom;
  return Math.min(rowBottom, opening + Math.max(0, rowBottom - last));
}

/**
 * Whether every piece the paginator cannot split fits a page band of `band` points: each line,
 * each row's authored minimum height, and each nested table row, which keeps its whole height.
 */
function paginates(
  structure: SemanticTableStructure,
  fragment: TableBreakMeasure,
  band: number
): boolean {
  if (structure.rows.some((row) => row.height.rule === 'atLeast' && row.height.valuePt > band))
    return false;
  return (
    fragment.tallest <= band + EPSILON &&
    fragment.rows.every((row) => tallestRowPiece(row) <= band + EPSILON)
  );
}

/**
 * Whether the row at `index`, which does not fit `room` whole, starts below the whole rows
 * above it. ECMA-376 Part 1: its `w:trHeight` minimum (CT_Height, §17.4.80, with
 * `w:hRule="atLeast"`, ST_HeightRule, §17.18.37) must fit there, and a `w:cantSplit` row
 * (CT_OnOff, §17.4.6) starts on a fresh page of `band` points that holds it. A taller row
 * still starts here, so the table makes progress. With `countsKeptRow`, `w:cantSplit` does not
 * hold the row back, but its minimum still does.
 */
function nextRowStarts(
  structure: SemanticTableStructure,
  probe: TableBreakMeasure,
  deps: TableFlowDeps,
  band: number,
  room: number,
  index: number,
  countsKeptRow: boolean
): boolean {
  const { rows, cellSpacingPt } = structure;
  const row = rows[index]!;
  // The probe holds the whole text of a merge (w:vMerge, CT_VMerge, §17.4.84) in its first row,
  // and header rows move as one group (`openingHeight`), so neither is judged alone.
  const merged = [row, rows[index + 1]].some((at) => at?.cells.some((cell) => cell.vMergeContinue));
  if (row.isHeader || merged) return true;
  // The first body row starts where the header rows end, and those repeat above it.
  const fresh = band - (probe.rows.find((at) => !at.isHeaderRow)?.box.y ?? 0);
  const { y, height } = probe.rows[index]!.box;
  if (!countsKeptRow && row.cantSplit && height <= fresh + EPSILON) return false;
  return rowMinimumFits(row, deps, cellSpacingPt, fresh, room - y);
}

/**
 * Height of the leading part of a probed table that fits `room`: the whole rows that fit, and
 * the lines of the next row that fit below them where `starts` lets that row start. A split row
 * keeps the space its cells leave below their last line. Every box of the probe shares one
 * frame, with the table top at 0.
 */
export function leadingPartHeight(
  fragment: TableBreakMeasure,
  room: number,
  starts: (index: number) => boolean = () => true
): number {
  let whole = 0;
  let next: TableRowFragmentRecord | undefined;
  for (const [index, row] of fragment.rows.entries()) {
    const bottom = row.box.y + row.box.height;
    if (bottom > room + EPSILON) {
      if (whole > 0 && !starts(index)) return whole;
      next = row;
      break;
    }
    whole = bottom;
  }
  const split = whole > 0 ? next : fragment.rows[0];
  if (!split) return whole;
  const bottoms = lineBottoms(split, []);
  const lastLine = bottoms.reduce((max, bottom) => Math.max(max, bottom), split.box.y);
  const below = split.box.y + split.box.height - lastLine;
  let fit = whole;
  for (const bottom of bottoms) {
    if (bottom + below <= room + EPSILON) fit = Math.max(fit, bottom + below);
  }
  return fit;
}

/**
 * `height` of a probed table with the room its last row keeps free below it where the fragment
 * ends there: the gap and frame of a spaced table (`w:tblCellSpacing`, ECMA-376 Part 1 §17.4.45),
 * or the closing rule of a row with an exact `w:trHeight` (CT_Height, §17.4.80), which sits
 * below the authored height. Without this room the paginator would not keep that row.
 */
function withClosingRoom(
  structure: SemanticTableStructure,
  probe: TableBreakMeasure,
  deps: TableFlowDeps,
  pageBand: number,
  height: number
): number {
  let last = 0;
  for (const [index, { box }] of probe.rows.entries()) if (box.y < height - EPSILON) last = index;
  const row = structure.rows[last]!;
  const closing = closingRowDeps(structure, row, tableTerminalDeps(structure, deps));
  return (
    height +
    closingReservePt(structure.cellSpacingPt, row, pageBand) +
    exactTerminalBorderPt(row, closing)
  );
}

/**
 * Whether the rows fit once each vertical merge (`w:vMerge`, `CT_VMerge`, ECMA-376 Part 1
 * §17.4.84) shares its text among its rows, as placement lays them out. `probe` holds that text
 * in the first row of the merge, so its height is only an upper bound. `fits` judges a height
 * and never accepts a taller one after refusing a shorter one.
 *
 * The probe answers first: rows that start no merge keep at least their probed height. Only a
 * table those rows leave room for is measured, and only until its rows stop fitting.
 */
function mergedRowsFit(
  table: OoxmlElement,
  structure: SemanticTableStructure,
  probe: TableBreakMeasure,
  source: TableFlowDeps,
  fits: (height: number) => boolean
): boolean {
  const { rows } = structure;
  let probed = 0;
  let headRows = 0;
  for (const [index, { box }] of probe.rows.entries()) {
    probed = box.y + box.height;
    const startsMerge = rows[index + 1]?.cells.some(
      (below) =>
        below.vMergeContinue &&
        rows[index]!.cells.some(
          (cell) => cell.gridColumn === below.gridColumn && !cell.vMergeContinue
        )
    );
    if (startsMerge) headRows += box.height;
  }
  if (!fits(probed - headRows)) return false;
  const mergesBelow = rows
    .slice(probe.rows.length)
    .some((row) => row.cells.some((cell) => cell.vMergeContinue));
  if (!mergesBelow && (headRows === 0 || !fits(probe.box.height - headRows))) return false;
  // Placement plans the header rows and the body rows apart, so neither plan holds this merge.
  const body = rows.findIndex((row) => !row.isHeader);
  if (body > 0 && rows[body]!.cells.some((cell) => cell.vMergeContinue)) return false;
  const deps: TableFlowDeps = {
    // Measured as placed: the cells skip the zones that placement skips.
    ...floatingTableCellDeps(table, source),
    onCellBreakKey: undefined,
    borderOwnershipBudget: createTableBorderOwnershipBudget(),
    vMergeResolveBudget: createTableVMergeResolveBudget(),
  };
  const closing = closingCellSpacingPt(structure);
  const heightOf = (index: number) =>
    probe.rows[index]?.box.height ??
    measureRowHeight(rows[index]!, structure.columnWidthsPt, 0, 0, deps, structure.cellSpacingPt);
  return (
    measureKeptMergeRows(structure, rows, 0, rows.length - 1, 0, deps, heightOf, (bottom) =>
      fits(bottom + closing)
    ) !== null
  );
}

/**
 * Where a page- or margin-positioned table that breaks across pages opens, or `undefined`
 * when the table keeps its sheet position. See the module comment.
 */
export function pinnedTableBreak(
  table: OoxmlElement,
  structure: SemanticTableStructure,
  deps: TableFlowDeps,
  flow: PinnedTableFlow
): PinnedTableBreak | undefined {
  const float = structure.float;
  if (
    !float ||
    float.vertAnchor === 'text' ||
    float.ySpec === 'inline' ||
    // One column spans the margins; a narrower text frame is one of several columns.
    flow.frames.text.width < flow.frames.margin.width - 0.5 ||
    deps.styleCascade?.doNotBreakWrappedTables ||
    structure.rows.length === 0
  )
    return undefined;
  const distances = float.distances ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const left = positionedTableOriginX(structure, flow.frames, deps.compatibilityMode);
  const width = structure.columnWidthsPt.reduce((sum, column) => sum + column, 0);
  const column = flow.frames.text;
  if (
    left + width + distances.right <= column.left + EPSILON ||
    left - distances.left >= column.left + column.width - EPSILON
  )
    return undefined;
  const probe = probeTable(table, structure, flow.width, deps, { room: flow.bottom - flow.top });
  const height = probe.box.height;
  // An anchor that keeps whole-table placement keeps only a table that a page band holds.
  // A taller table breaks whatever its anchor, so none of its rows is cut off.
  const keepsWhole = (deps as TableFlowDeps & PinnedBreakDeps).pinnedBreakAllowed?.(table.id);
  if (keepsWhole === false && height <= flow.bottom + EPSILON) return undefined;
  const authored = tableFloatOriginY(float, height, flow.verticalFrames);
  // Reaching below the bottom margin is judged against the margin line, so a footnote reserve
  // that shortens this page's band neither starts a break nor flips it between passes.
  const margin = flow.verticalFrames.margin;
  const marginBottom = Math.max(flow.bottom, margin.top + margin.height);
  const pageEdge = flow.verticalFrames.page.top + flow.verticalFrames.page.height;
  // The margin rule belongs to a table's own w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57).
  // A text frame (w:framePr, CT_FramePr, §17.3.1.11) can fill the bottom margin in every mode.
  const atMargin =
    !tableTextFrame(table) &&
    hasCompatibilityRule(deps.compatibilityMode, 'positionedTableBreaksAtMargin');
  // Earlier modes and text frames break only a table that reaches below the page edge itself.
  const breakLine = atMargin ? marginBottom : Math.max(marginBottom, pageEdge);
  if (
    authored >= marginBottom - EPSILON ||
    authored + height <= breakLine + EPSILON ||
    !paginates(structure, probe, flow.bottom) ||
    mergedRowsFit(
      table,
      structure,
      probe,
      deps,
      (merged) =>
        tableFloatOriginY(float, merged, flow.verticalFrames) + merged <= breakLine + EPSILON
    )
  )
    return undefined;
  const room = flow.bottom - flow.top;
  // w:tblpYSpec="bottom" (ST_YAlign, ECMA-376 Part 1 §22.9.2.20) with w:vertAnchor="margin"
  // (ST_VAnchor, §17.18.100) aligns the part that fills the room, lines of a w:cantSplit row
  // included. This height only places the table; the paginator decides where that row goes.
  const countsKeptRow = atMargin && float.ySpec === 'bottom' && float.vertAnchor === 'margin';
  const leading = leadingPartHeight(probe, room, (index) =>
    nextRowStarts(structure, probe, deps, marginBottom, room, index, countsKeptRow)
  );
  // The band below the start must still hold the header rows and the first body line, unless
  // that opening is taller than the band itself, where the paginator degrades the group.
  const opening = openingHeight(probe);
  // A note reserve that shortens the band also stops a run to the page edge.
  const limit = atMargin || flow.bottom < marginBottom ? flow.bottom : pageEdge;
  const top = Math.min(
    tableFloatOriginY(float, leading, flow.verticalFrames),
    pageEdge - leading,
    opening <= flow.bottom ? limit - opening : Infinity
  );
  const firstBottom = Math.min(limit, top + flow.bottom - flow.top);
  if (
    top >= flow.top - EPSILON ||
    leading < opening - EPSILON ||
    !hasCompatibilityRule(deps.compatibilityMode, 'positionedTableMovesCoveredLines') ||
    tableTextFrame(table) ||
    !leavesNoPassage(
      left - distances.left,
      left + width + distances.right,
      column.left,
      column.width
    ) ||
    // A citation in the leading part would open a footnote area, which shortens this page.
    probe.rows.some((row) => row.cells.some((cell) => cell.blocks.some(fragmentCitesFootnote)))
  )
    return { top, firstBottom };
  const firstRow = probe.rows.find((row) => !row.isHeaderRow)?.box;
  const least = Math.min(leading, firstRow ? firstRow.y + firstRow.height : opening);
  const bottomOf = (part: number) =>
    top + withClosingRoom(structure, probe, deps, flow.bottom, part);
  const bottom = bottomOf(leading);
  return {
    top,
    firstBottom,
    covers: {
      band: { top: top - distances.top, bottom: bottom + distances.bottom },
      bottom,
      leastBottom: bottomOf(least),
    },
  };
}

/**
 * {@link pinnedTableBreak} for the paginator's cursor. A start that would cover body content
 * already above the cursor moves that content below the leading part, or else moves the table
 * to the next page.
 */
export function pinnedBreakAtCursor(
  table: OoxmlElement,
  structure: SemanticTableStructure,
  flow: TableFlowCursor
): PinnedTableBreak | undefined {
  const at = (): PinnedTableFlow => ({
    top: flow.cursorY,
    bottom: flow.contentHeight(),
    frames: flow.anchorFrames(),
    verticalFrames: flow.verticalAnchorFrames(),
    width: flow.columnWidth(),
  });
  const placed = pinnedTableBreak(table, structure, flow.deps, at());
  if (!placed || placed.top >= flow.cursorY - EPSILON || !flow.pageHoldsContent(flow.cursorY))
    return placed;
  const { covers, top, firstBottom } = placed;
  const dy = covers && flow.moveCoveredLines?.(covers.band);
  if (covers && dy !== undefined) {
    const room = flow.contentHeight() - (flow.cursorY + dy);
    // The moved lines start below the leading part. A next row that the leading part leaves out,
    // such as a w:cantSplit row (CT_OnOff, ECMA-376 Part 1 §17.4.6), must not start above them.
    const kept = Math.min(covers.bottom, Math.max(covers.leastBottom, top + room));
    return { top, firstBottom: Math.min(firstBottom, kept) };
  }
  flow.advancePage();
  return pinnedTableBreak(table, structure, flow.deps, at()) ?? placed;
}

const splittable = new WeakMap<SemanticTableStructure, SemanticTableStructure>();

/**
 * The structure a breaking positioned table paginates with: its rows may all split. Memoized,
 * so identity-keyed row and structure caches keep hitting across passes.
 */
export function withSplittableRows(structure: SemanticTableStructure): SemanticTableStructure {
  if (!structure.rows.some((row) => row.cantSplit)) return structure;
  let result = splittable.get(structure);
  if (!result) {
    result = {
      ...structure,
      rows: structure.rows.map((row) => (row.cantSplit ? { ...row, cantSplit: false } : row)),
    };
    splittable.set(structure, result);
  }
  return result;
}
