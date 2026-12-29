// `w:keepNext` on a body table row: the row stays on the page where the next row starts.
//
// A row keeps with the next when the FIRST paragraph of its FIRST cell resolves `w:keepNext`
// (§17.3.1.15) through the cascade: document defaults, table style, paragraph style chain,
// then direct formatting, last value winning. The property on a later paragraph of that
// cell, or in another cell, does nothing. Consecutive kept rows form one group.
//
// The group moves whole: a kept row never splits to leave part of itself behind. It needs
// beside it the opening of what follows: the whole next row when that row cannot split
// (`w:cantSplit`, an exact height), otherwise the first lines of every cell under the cell
// paragraphs' own widow and `w:keepLines` rules; after the last row, the opening of the
// next body paragraph. A `w:cantSplit` row taller than a page opens only on a fresh page,
// so it is priced whole. When the group and that opening do not fit below the content already
// on the page, the group moves to the next page. Legacy layout releases a group that cannot
// fit a fresh page; modern layout moves it once before releasing that impossible keep.
// Before compatibility mode 15, a row that starts a new page (`w:pageBreakBefore`) ends the group
// and needs no room beside it, as a page break ends a paragraph keep chain. From mode 15
// on, a row after a kept row does not start a new page (`rowStartsPage`): it is the group's
// next row, and the group moves only when it does not fit. Before mode 15, header rows do
// not keep with the body rows.
//
// Header rows keep with the first body row in the same way, and a `w:keepNext` paragraph
// before a table keeps with the header rows and that opening (`tableKeepOpening`). When
// every body row keeps, the paragraph keeps through them with what follows the table.
//
// Limits, each placed by the ordinary row rules instead:
// - The lookahead stops after `MAX_TABLE_KEEP_ROWS` kept rows. A longer group moves only
//   when those rows and the whole next kept row do not fit.
// - A vertical merge that enters or leaves the measured group.
// - A keep chain reads through the kept rows of one table only (`followingKeepOpening`).
// - A first cell that opens with a nested table.
// - Nested tables and positioned (`w:tblpPr`) tables never keep their rows.

import { autofitContextOf } from './table-autofit-widths.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  readTableStructure,
  type SemanticTableRow,
  type SemanticTableStructure,
} from './semantic-table.ts';
import {
  DEFAULT_REVISION_DISPLAY_MODE,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from './revision-projection.ts';
import { firstRowContentDeps } from './table-fragment-content-insets.ts';
import { propertiesOf } from './paragraph-flow.ts';
import { paragraphKeeps, type TableKeepOpening } from './pagination-keeps.ts';
import { cascadeParagraphFormatting, type StyleCascadeTable } from './style-cascade.ts';
import { findParagraphProperties } from './style-definition-reader.ts';
import {
  initialCellCursors,
  measureRowHeight,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import { probeRowFragmentProgress } from './table-row-progress-probe.ts';
import { rowMinimumOpeningPt, type RowBreak } from './table-row-minimum-fit.ts';
import { rowBreaksPageBefore } from './table-row-page-break.ts';
import { planHeaderGroup } from './table-header-vmerge.ts';
import { measureKeptMergeRows } from './table-kept-merge-measure.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { noteRowFactRead, rowFacts } from './table-row-facts.ts';
import type { TableRowFragmentRecord } from './semantic-records.ts';
import type { ReadHorizon } from './table-read-horizon.ts';

/** Maximum rows measured for one table keep decision; paragraph lookahead is independent. */
const MAX_TABLE_KEEP_ROWS = 256;

// Rows come from `readTableStructure`, which is memoized per style cascade, so one row
// object, and each side-rule copy of it (`table-row-facts.ts`), resolves against one cascade.

/** {@link rowBreaksPageBefore}, memoized per row as {@link rowKeepsWithNext} is. */
function rowBreaksPage(row: SemanticTableRow, styleCascade: StyleCascadeTable | undefined) {
  const facts = rowFacts(row);
  if (facts.breaksPageBefore === undefined) {
    noteRowFactRead('breaksPageBefore');
    facts.breaksPageBefore = rowBreaksPageBefore(row, styleCascade);
  }
  return facts.breaksPageBefore;
}

/**
 * Whether row `index` of `structure` starts a new page (`w:pageBreakBefore`,
 * `table-row-page-break.ts`). From compatibility mode 15 on, a row does not start a page when
 * the row before it keeps with it: it stays that row's next row, placed by the ordinary fit rules.
 */
export function rowStartsPage(
  structure: SemanticTableStructure,
  index: number,
  styleCascade: StyleCascadeTable | undefined,
  compatibilityMode: number | undefined
): boolean {
  const row = structure.rows[index];
  if (!row || !rowBreaksPage(row, styleCascade)) return false;
  const previous = index > 0 ? structure.rows[index - 1] : undefined;
  return !(
    previous &&
    hasCompatibilityRule(compatibilityMode, 'rowPageBreakYieldsToKeep') &&
    rowKeepsWithNext(previous, styleCascade)
  );
}

/** Whether `row` keeps with the row or paragraph after it. */
export function rowKeepsWithNext(
  row: SemanticTableRow,
  styleCascade: StyleCascadeTable | undefined
): boolean {
  const facts = rowFacts(row);
  if (facts.keepsWithNext === undefined) {
    noteRowFactRead('keepsWithNext');
    facts.keepsWithNext = resolveRowKeep(row, styleCascade);
  }
  return facts.keepsWithNext;
}

/**
 * The last row a keep chain can read when it ends at this table (`tableKeepOpening`), or null
 * when a vertical merge carries row heights into that opening.
 *
 * A `w:keepNext` (CT_OnOff, ECMA-376 Part 1 §17.3.1.15) chain that ends at a table prices the
 * table's opening: its `w:tblHeader` rows (§17.4.49), the body rows that keep with the next
 * row, and the row after them. This bound covers every reading of that price: a header group
 * priced as body rows, a group truncated at the row limit, and the row it continues with. A
 * `w:vMerge` (§17.4.84) span prices its rows together, so a merge in the opening has no bound.
 */
export function keptOpeningLastRow(
  rows: readonly SemanticTableRow[],
  styleCascade: StyleCascadeTable | undefined
): number | null {
  let index = 0;
  while (
    index < rows.length &&
    (rows[index]!.isHeader || rowKeepsWithNext(rows[index]!, styleCascade))
  )
    index += 1;
  const last = Math.min(index, rows.length - 1);
  for (let at = 0; at <= last; at += 1)
    if (rows[at]!.cells.some((cell) => cell.vMergeContinue || cell.headsVerticalMerge)) return null;
  return last;
}

function resolveRowKeep(row: SemanticTableRow, styleCascade: StyleCascadeTable | undefined) {
  const cell = row.cells[0];
  if (!cell) return false;
  const first = cell.blocks[0];
  if (first?.kind !== 'paragraph') return false;
  const pPr = findParagraphProperties(first);
  const props = styleCascade
    ? cascadeParagraphFormatting(styleCascade, pPr, cell.styleFormatting).paragraphProperties
    : propertiesOf(pPr);
  return paragraphKeeps(props).keepNext;
}

/** Row measurements a kept group is priced with. Indices are into the body rows. */
export interface KeptRowSource {
  readonly rows: readonly SemanticTableRow[];
  readonly keepsAt: (index: number) => boolean;
  /** The row starts a new page ({@link rowStartsPage}). */
  readonly breaksAt: (index: number) => boolean;
  /** The row's whole height where the group would stand. */
  readonly heightOf: (index: number) => number;
  /** Price a closed merge group, including its successor row. */
  readonly mergedHeights?: (start: number, end: number) => readonly number[] | null;
  /** Whether the row must place whole: `w:cantSplit`, an exact height, bottom-to-top text. */
  readonly placesWhole: (index: number) => boolean;
  /**
   * Whether the row moves to a fresh page from below other content and then splits there:
   * a `w:cantSplit` row without an exact height that is taller than a page.
   */
  readonly movesToFreshPage?: (index: number) => boolean;
  /** Smallest height that starts every cell of a row that may split. */
  readonly openingOf: (index: number) => number;
  /** Whether `height` starts every cell of a row that may split: one probe, no search. */
  readonly opensWithin: (index: number, height: number) => boolean;
  /**
   * Opening of the body content after the table, when the group reaches the last row, with
   * `room` left beside it. `undefined` when nothing follows; `null` when it cannot be priced.
   * `fresh` prices it on a fresh page, not above the note area of the page being filled.
   */
  readonly following: (room: number, fresh?: boolean) => number | null | undefined;
}

/** A priced kept group. */
export interface KeptRowGroup {
  /** Last kept row priced. */
  readonly end: number;
  /** Height of the kept rows, placed whole. */
  readonly kept: number;
  /** Height the group needs beside it: the opening of what follows the kept rows. */
  readonly successor: number;
  /**
   * The group runs past {@link MAX_TABLE_KEEP_ROWS} rows. Only that many are priced, and the
   * next kept row whole as the successor, so the height is a lower bound on what it needs.
   */
  readonly truncated?: true;
  /** The next row moves to a fresh page and splits there ({@link KeptRowSource.movesToFreshPage}). */
  readonly successorStartsFreshPage?: true;
}

/**
 * The kept group that starts at `start`, or null when the rule does not apply there.
 *
 * `start` must open the group: it keeps, and the row before it does not keep or it starts a
 * new page. Null for a group with an unmeasured crossing merge, a kept
 * last row with nothing after the table, and following content that cannot be priced.
 * A successor row that starts a new page ends the group with no successor height.
 *
 * `room` is the height left where the group would start. A successor row is then priced
 * only as exactly as the fit against what the kept rows leave of `room` needs: whole when it
 * fits whole there, that space when one probe starts every cell in it, otherwise whole.
 * Without `room`, the successor is priced at its smallest opening, found by a search.
 * The content after the table is priced for what the kept rows leave of `room`. `fresh` states
 * that `room` is the room of a fresh page ({@link KeptRowSource.following}).
 */
export function keptRowGroup(
  source: KeptRowSource,
  start: number,
  room = Number.NEGATIVE_INFINITY,
  fresh = false
): KeptRowGroup | null {
  const { rows } = source;
  if (!source.keepsAt(start)) return null;
  if (start > 0 && source.keepsAt(start - 1) && !source.breaksAt(start)) return null;
  let end = start;
  let truncated = false;
  while (end + 1 < rows.length && source.keepsAt(end + 1) && !source.breaksAt(end + 1)) {
    if (end + 1 - start >= MAX_TABLE_KEEP_ROWS) {
      truncated = true;
      break;
    }
    end += 1;
  }
  const next = truncated ? end : end + 1;
  const last = Math.min(next, rows.length - 1);
  let crossesMerge = false;
  for (let index = start; index <= last; index += 1) {
    if (rows[index]!.cells.some((cell) => cell.vMergeContinue)) crossesMerge = true;
  }
  const merged = crossesMerge ? source.mergedHeights?.(start, last) : undefined;
  if (crossesMerge && !merged) return null;
  const heightOf = (index: number) => merged?.[index - start] ?? source.heightOf(index);
  let kept = 0;
  for (let index = start; index <= end; index += 1) kept += heightOf(index);
  // A kept row places whole, so the next kept row counts whole in the lower bound.
  if (truncated) return { end, kept, successor: source.heightOf(end + 1), truncated: true };
  let successor: number | null | undefined;
  if (next < rows.length) {
    successor = source.breaksAt(next)
      ? 0
      : merged && rows[next]!.cells.some((cell) => cell.vMergeContinue)
        ? heightOf(next)
        : rowOpening(source, next, room - kept);
  } else {
    successor = source.following(room - kept, fresh);
    if (successor === undefined) return null;
  }
  if (successor === null) return null;
  return next < rows.length && !source.breaksAt(next) && source.movesToFreshPage?.(next)
    ? { end, kept, successor, successorStartsFreshPage: true }
    : { end, kept, successor };
}

/** Whether a kept group moves out of the current column. */
export function keptRowGroupMoves(
  source: KeptRowSource,
  start: number,
  room: number,
  freshRoom: number,
  compatibilityMode: number | undefined,
  belowAuthoredHeaders = false
): boolean {
  const group = keptRowGroup(source, start, room);
  if (!group || group.kept + group.successor <= room + 0.001) return false;
  // The next row leaves this page in every mode, so the kept rows go with it.
  if (group.successorStartsFreshPage) return true;
  // Authored headers keep their own page before the body group retries below a repeat.
  if (
    belowAuthoredHeaders ||
    !hasCompatibilityRule(compatibilityMode, 'oversizedRowKeepGroupReleases')
  )
    return true;
  // A successor may open with fewer lines on a fresh page. Price that destination before
  // releasing the keep; the current-room price can include the successor's whole height.
  const fresh = keptRowGroup(source, start, freshRoom, true);
  return !!fresh && fresh.kept + fresh.successor <= freshRoom + 0.001;
}

/**
 * Where a kept group that opens at `start` moves: past every column left on this page when it
 * does not fit `columnRoom`, which is less than `pageRoom` where the columns open below the
 * page top (`RowBreak`).
 */
export function keptRowGroupBreak(
  source: KeptRowSource,
  start: number,
  room: number,
  columnRoom: number,
  pageRoom: number,
  compatibilityMode: number | undefined,
  belowAuthoredHeaders: boolean
): RowBreak {
  if (!keptRowGroupMoves(source, start, room, pageRoom, compatibilityMode, belowAuthoredHeaders))
    return 'none';
  if (columnRoom >= pageRoom - 0.001) return 'column';
  const group = keptRowGroup(source, start, columnRoom);
  return group && group.kept + group.successor > columnRoom + 0.001 ? 'page' : 'column';
}

/**
 * Height the row at `index` needs where it starts, as {@link keptRowGroup} prices a successor:
 * exact without `room`, and with `room` exact only in whether it fits there.
 */
function rowOpening(source: KeptRowSource, index: number, room: number): number {
  const whole = source.heightOf(index);
  if (source.placesWhole(index) || whole <= room + 0.001) return whole;
  if (room === Number.NEGATIVE_INFINITY) return source.openingOf(index);
  return room > 0.001 && source.opensWithin(index, room + 0.001) ? room : whole;
}

/**
 * Height the rows from `index` need where they start: their kept group with its successor's
 * opening, or the row's own opening when it does not keep. Undefined past the last row, and
 * 0 for a row that starts a new page. `room` and `fresh` mean what they do for {@link keptRowGroup}.
 */
export function rowsOpening(
  source: KeptRowSource,
  index: number,
  room = Number.NEGATIVE_INFINITY,
  fresh = false
): number | undefined {
  if (index >= source.rows.length) return undefined;
  if (source.breaksAt(index)) return 0;
  const group = keptRowGroup(source, index, room, fresh);
  return group ? group.kept + group.successor : rowOpening(source, index, room);
}

/**
 * Whether header rows that keep with the body rows' opening move to the next page: that
 * opening does not fit `room` below them here, but fits `freshRoom` on a page of their own, or
 * the first body row, or the row after a kept group that opens the body, moves to a fresh page
 * anyway ({@link KeptRowSource.movesToFreshPage}).
 *
 * When every row is a `w:tblHeader` row (CT_OnOff, ECMA-376 Part 1 §17.4.49), no body row opens
 * below the group. The group then moves when it does not fit here itself (`room` below 0).
 */
export function headerGroupMoves(body: KeptRowSource, room: number, freshRoom: number): boolean {
  if (body.rows.length === 0) return room < -0.001;
  const opens = (space: number, fresh = false) =>
    (rowsOpening(body, 0, space, fresh) ?? 0) <= space + 0.001;
  if (opens(room)) return false;
  return (
    opens(freshRoom, true) ||
    body.movesToFreshPage?.(0) === true ||
    keptRowGroup(body, 0, room)?.successorStartsFreshPage === true
  );
}

/**
 * Smallest height in `[0, whole]` for which `opens` holds, to within 1/65536 of `whole`.
 *
 * `opens` must be monotone: a row that starts every cell in some height starts them in any
 * greater height. Returns `whole` when even that does not open the row.
 */
export function smallestOpening(whole: number, opens: (height: number) => boolean): number {
  if (!(whole > 0) || !opens(whole)) return Math.max(0, whole);
  // w:keepNext (CT_OnOff, ECMA-376 Part 1, 17.3.1.15) often reaches
  // a row whose first line fills its entire height. Predict the two search
  // endpoints with the line-fit tolerance. Probe both before using them.
  // Monotonicity proves that every skipped midpoint makes the same decision.
  // Use the same additions as the full search, including their rounding.
  const steps = 16;
  let low = 0;
  let high = whole;
  for (let step = 0; step < steps; step += 1) {
    const middle = (low + high) / 2;
    if (middle + 0.001 >= whole) high = middle;
    else low = middle;
  }
  if (low > 0 && !opens(low) && (high === whole || opens(high))) return high;
  low = 0;
  high = whole;
  for (let step = 0; step < steps; step += 1) {
    const middle = (low + high) / 2;
    if (opens(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** What {@link tableKeptRowSource} measures with. */
export interface KeptRowMeasure {
  readonly structure: SemanticTableStructure;
  /** The body rows: the table's rows after its repeated header group. */
  readonly rows: readonly SemanticTableRow[];
  readonly left: number;
  readonly deps: TableFlowDeps;
  /** Band of a fresh page that the rows are priced against. */
  readonly pageHeight: number;
  /**
   * Height a `w:cantSplit` row must exceed to move to a fresh page and split there
   * ({@link KeptRowSource.movesToFreshPage}): the whole band of a fresh page. Defaults to
   * {@link pageHeight}.
   */
  readonly fullPageHeight?: number;
  readonly heightOf: (index: number) => number;
  readonly following: KeptRowSource['following'];
  /** Where the paginator records the rows a pricing reads (`table-read-horizon.ts`). */
  readonly horizon?: ReadHorizon;
}

/**
 * The {@link KeptRowSource} of one table's body rows.
 *
 * A row that may split opens with the smallest height that starts every cell, found with
 * the same side-effect-free probe the repeated-header admission uses. Page wrap zones are
 * left out, so the opening does not depend on where the probe stands.
 */
export function tableKeptRowSource(measure: KeptRowMeasure): KeptRowSource {
  const { structure, rows, left, deps, heightOf } = measure;
  const keepsAt = (index: number): boolean => {
    const row = rows[index];
    return row !== undefined && rowKeepsWithNext(row, deps.styleCascade);
  };
  const probeDeps: TableFlowDeps = {
    ...deps,
    pageExclusionZones: undefined,
    rowAtPageStart: false,
    keepLinesOpening: true,
  };
  const opensWithin = (index: number, height: number): boolean => {
    const row = rows[index]!;
    // An `atLeast` minimum must fit before the row starts (`table-row-minimum-fit.ts`).
    const minimum = rowMinimumOpeningPt(row, deps, structure.cellSpacingPt, measure.pageHeight);
    if (minimum !== undefined && minimum > height + 0.001) return false;
    return probeRowFragmentProgress(
      row,
      structure.columnWidthsPt,
      left,
      0,
      height,
      false,
      0,
      probeDeps,
      initialCellCursors(row),
      structure.cellSpacingPt,
      { requireEveryCell: true }
    );
  };
  const source: KeptRowSource = {
    rows,
    keepsAt,
    // `rows` is a suffix of the table's rows: the body rows, or all rows.
    breaksAt: (index) =>
      rowStartsPage(
        structure,
        structure.rows.length - rows.length + index,
        deps.styleCascade,
        deps.compatibilityMode
      ),
    heightOf,
    mergedHeights: (start, end) =>
      measureKeptMergeRows(structure, rows, start, end, left, deps, heightOf),
    // A `w:cantSplit` row taller than a page still starts only on a fresh page, so a keep
    // beside it needs its whole height and cannot fit: the kept content moves once.
    placesWhole: (index) => rows[index]!.height.rule === 'exact' || rows[index]!.cantSplit,
    movesToFreshPage: (index) => {
      const row = rows[index]!;
      return (
        row.height.rule !== 'exact' &&
        row.cantSplit &&
        heightOf(index) > (measure.fullPageHeight ?? measure.pageHeight) + 0.001
      );
    },
    openingOf: (index) => smallestOpening(heightOf(index), (height) => opensWithin(index, height)),
    opensWithin,
    following: measure.following,
  };
  return measure.horizon?.track(source, structure.rows.length - rows.length) ?? source;
}

/** How a body flow reads its tables, for {@link tableEndsKept} and {@link tableKeepOpening}. */
export interface TableKeepFlow {
  readonly width: number;
  readonly styleCascade: StyleCascadeTable | undefined;
  readonly displayMode: RevisionDisplayMode;
  readonly authorFilter: RevisionAuthorFilter | undefined;
  readonly compatibilityMode: number | undefined;
}

/** A body flow block: a table is priced, anything else is not. */
type FlowBlock = { readonly kind: string; readonly table?: OoxmlElement } | undefined;

const structureOf = (table: OoxmlElement, at: TableKeepFlow, deps?: TableFlowDeps) =>
  readTableStructure(
    table,
    at.width,
    0,
    at.styleCascade,
    at.displayMode,
    at.authorFilter,
    at.compatibilityMode,
    // Priced at the widths placement lays it out at: the same autofit inputs.
    deps ? autofitContextOf(deps) : undefined
  );

/** Whether a body table's last row keeps with the body content after the table. */
export function tableEndsKept(block: FlowBlock, at: TableKeepFlow): boolean {
  if (block?.kind !== 'table' || !block.table) return false;
  const structure = structureOf(block.table, at);
  const last = structure?.rows.at(-1);
  return !!last && !structure!.float && rowKeepsWithNext(last, at.styleCascade);
}

interface OpeningMemo {
  readonly at: TableKeepFlow;
  readonly pageHeight: number;
  readonly value: TableKeepOpening | null;
}
// A body pass owns its measurement inputs. A table node can survive numbering, field,
// and drawing changes, so table identity alone cannot preserve an opening across passes.
const openingsByPass = new WeakMap<TableFlowDeps, WeakMap<OoxmlElement, OpeningMemo>>();

/**
 * What a `w:keepNext` paragraph before `table` needs beside it: the header rows, planned as
 * placement plans them (`planHeaderGroup`), then the opening of the body rows
 * ({@link rowsOpening}). Null for a positioned table. A header group taller than a page is
 * priced as body rows, as placement lays it out.
 *
 * When the kept rows run from the first body row to the table's end, `throughHeight` is the
 * header and those rows: the chain goes on with the content after the table. A first row that
 * starts a new page ends the chain before the table (`breaksPage`). Before mode 15 the
 * chain ends at the header rows of a table that has them.
 */
export function tableKeepOpening(
  block: FlowBlock,
  at: TableKeepFlow,
  pageHeight: number,
  deps: TableFlowDeps
): TableKeepOpening | null {
  const table = block?.kind === 'table' ? block.table : undefined;
  if (!table) return null;
  // These callbacks can change their geometry during one pass as the cursor advances.
  const stable = !deps.pageExclusionZones && !deps.inlineDrawingLayout && !deps.hostedStory;
  let openings = stable ? openingsByPass.get(deps) : undefined;
  const memo = openings?.get(table);
  if (
    memo &&
    memo.pageHeight === pageHeight &&
    memo.at.width === at.width &&
    memo.at.styleCascade === at.styleCascade &&
    memo.at.displayMode === at.displayMode &&
    memo.at.authorFilter === at.authorFilter &&
    memo.at.compatibilityMode === at.compatibilityMode
  ) {
    return memo.value;
  }
  const value = measureTableKeepOpening(table, at, pageHeight, deps);
  if (stable) {
    if (!openings) {
      openings = new WeakMap();
      openingsByPass.set(deps, openings);
    }
    openings.set(table, { at, pageHeight, value });
  }
  return value;
}

function measureTableKeepOpening(
  table: OoxmlElement,
  at: TableKeepFlow,
  pageHeight: number,
  deps: TableFlowDeps
): TableKeepOpening | null {
  const structure = structureOf(table, at, deps);
  if (!structure || structure.float || structure.rows.length === 0) return null;
  if (rowBreaksPage(structure.rows[0]!, at.styleCascade)) return { breaksPage: true, height: 0 };
  const measure = (row: SemanticTableRow, rowDeps: TableFlowDeps): number =>
    measureRowHeight(row, structure.columnWidthsPt, 0, 0, rowDeps, structure.cellSpacingPt);
  const headerRows: SemanticTableRow[] = [];
  for (const row of structure.rows) {
    if (!row.isHeader) break;
    headerRows.push(row);
  }
  let header = planHeaderGroup(
    structure,
    headerRows,
    () => 0,
    0,
    deps,
    (row, _top, rowDeps) => measure(row, rowDeps)
  ).heightPt;
  // A header group taller than a page places as ordinary rows, so it is priced as body rows.
  if (header > pageHeight + 0.001) {
    headerRows.length = 0;
    header = 0;
  }
  // Before compatibility mode 15, header rows do not keep with the body rows, so the chain ends
  // there.
  const laterLayout = hasCompatibilityRule(at.compatibilityMode, 'headerRowsKeepWithBody');
  if (headerRows.length > 0 && !laterLayout) return { height: header };
  const rows = structure.rows.slice(headerRows.length);
  const heights = new Map<number, number>();
  const heightOf = (index: number): number => {
    let height = heights.get(index);
    if (height === undefined) {
      const first = headerRows.length === 0 && index === 0;
      height = measure(rows[index]!, first ? firstRowContentDeps(structure, rows[0]!, deps) : deps);
      heights.set(index, height);
    }
    return height;
  };
  let reachesEnd = false;
  const source = tableKeptRowSource({
    structure,
    rows,
    left: 0,
    deps,
    pageHeight,
    heightOf,
    // Priced without what follows the table; a group that reaches it reports `throughHeight`.
    following: () => {
      reachesEnd = true;
      return null;
    },
  });
  const height = header + (rowsOpening(source, 0) ?? 0);
  if (!reachesEnd) return { height };
  // `following` is read only when the first group reaches the end, so this group is priced.
  const group = keptRowGroup({ ...source, following: () => 0 }, 0);
  return group ? { height, throughHeight: header + group.kept } : { height };
}

/** A body flow's table keep answers, bound to its revision view and compatibility mode. */
export interface TableKeepDecisions {
  /** {@link tableEndsKept} at the flow's first column width. */
  endsKept(block: FlowBlock): boolean;
  /** {@link tableKeepOpening} at the width of the column being filled. */
  opening(
    block: FlowBlock,
    width: number,
    pageHeight: number,
    deps: TableFlowDeps
  ): TableKeepOpening | null;
}

/** Bind {@link tableEndsKept} and {@link tableKeepOpening} to one body flow. */
export function tableKeepFlow(
  options: {
    readonly displayMode?: RevisionDisplayMode;
    readonly revisionAuthorFilter?: RevisionAuthorFilter;
    readonly compatibilityMode?: number;
  },
  width: number,
  styleCascade: StyleCascadeTable | undefined
): TableKeepDecisions {
  const flow: TableKeepFlow = {
    width,
    styleCascade,
    displayMode: options.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
    authorFilter: options.revisionAuthorFilter,
    compatibilityMode: options.compatibilityMode,
  };
  return {
    endsKept: (block) => tableEndsKept(block, flow),
    opening: (block, columnWidth, pageHeight, deps) =>
      tableKeepOpening(block, { ...flow, width: columnWidth }, pageHeight, deps),
  };
}

/**
 * Whether a fragment holds only repeated header rows. A keep-together row that splits anyway
 * gains no room by leaving them, because the next page repeats them as well.
 */
export function onlyRepeatedHeaderRows(rows: readonly TableRowFragmentRecord[]): boolean {
  return rows.length > 0 && rows.every((placed) => placed.isHeaderRepeat);
}
