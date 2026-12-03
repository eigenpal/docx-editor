// Up and Down through table cells.
//
// Document order lists a row's cells one after the other (ECMA-376 Part 1 §17.4.78, `w:tr`,
// `CT_Row`; §17.4.65, `w:tc`, `CT_Tc`), so the next paragraph in that order after the last line
// of a cell is the first line of the NEXT CELL IN THE SAME ROW. A reader expects Down to go to
// the cell below, in the same grid column (§17.4.17, `w:gridSpan`), and out of the table past
// its last row. The cell the caret enters, from another row or from outside the table, is the one
// whose box is under the caret, so a cell that spans columns leads to the column under the caret.

import { documentOrder, documentOrderIndex } from './document-order.ts';
import { logicalLineSegments } from './line-segments.ts';
import type {
  BlockFragmentRecord,
  SemanticLayout,
  TableCellFragmentRecord,
} from './semantic-records.ts';

interface CellEntry {
  readonly gridColumn: number;
  readonly gridSpan: number;
  /** The cell box's horizontal extent, in the layout's story coordinates. */
  readonly left: number;
  readonly right: number;
  /** Every paragraph in the cell, nested tables included, in reading order. */
  readonly paragraphs: string[];
  readonly holds: Set<string>;
}

interface TableEntry {
  readonly rows: CellEntry[][];
  /** Every paragraph in the table, in reading order. */
  readonly paragraphs: string[];
  readonly holds: Set<string>;
  /** The cell that holds this table, for a nested table. */
  readonly parent: Located | null;
}

interface Located {
  readonly table: TableEntry;
  readonly row: number;
  readonly cell: CellEntry;
}

interface TableIndex {
  /** The innermost cell of each paragraph in a table. */
  readonly cells: Map<string, Located>;
}

const indexes = new WeakMap<SemanticLayout, TableIndex>();

/**
 * One block list of a story, with the horizontal offset that puts its boxes in the caret
 * stops' coordinates (a note's blocks measure from the note's own box).
 */
export interface TableNavigationSource {
  readonly blocks: readonly BlockFragmentRecord[];
  readonly dx?: number;
}

function paragraphIdsOf(block: BlockFragmentRecord): string[] {
  if (block.kind !== 'paragraph') return [];
  const ids = [block.paragraphId];
  for (const line of block.lines) {
    for (const segment of logicalLineSegments(line)) {
      if (!ids.includes(segment.paragraphId)) ids.push(segment.paragraphId);
    }
  }
  return ids;
}

function push(list: string[], holds: Set<string>, id: string): void {
  if (holds.has(id)) return;
  list.push(id);
  holds.add(id);
}

function tableIndex(layout: SemanticLayout): TableIndex {
  const cached = indexes.get(layout);
  if (cached) return cached;
  const index = indexTables(layout.pages.map((page) => ({ blocks: page.fragments })));
  indexes.set(layout, index);
  return index;
}

function indexTables(sources: readonly TableNavigationSource[]): TableIndex {
  let dx = 0;
  const cells = new Map<string, Located>();
  const tables = new Map<string, TableEntry>();
  const rowOrdinals = new Map<string, Map<string, number>>();
  const cellEntries = new Map<string, CellEntry>();

  const walk = (blocks: readonly BlockFragmentRecord[], enclosing: readonly Located[]): void => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        // A paragraph outside every table needs no entry: reading order already answers it.
        if (enclosing.length === 0) continue;
        const ids = paragraphIdsOf(block);
        for (const id of ids) {
          for (const at of enclosing) {
            push(at.cell.paragraphs, at.cell.holds, id);
            push(at.table.paragraphs, at.table.holds, id);
          }
          const innermost = enclosing[enclosing.length - 1];
          if (innermost && !cells.has(id)) cells.set(id, innermost);
        }
        continue;
      }
      let table = tables.get(block.tableId);
      if (!table) {
        table = {
          rows: [],
          paragraphs: [],
          holds: new Set(),
          parent: enclosing[enclosing.length - 1] ?? null,
        };
        tables.set(block.tableId, table);
        rowOrdinals.set(block.tableId, new Map());
      }
      const ordinals = rowOrdinals.get(block.tableId)!;
      for (const row of block.rows) {
        // A header row repeated atop a continuation page is not a row of its own.
        if (row.isHeaderRepeat) continue;
        let ordinal = ordinals.get(row.id);
        if (ordinal === undefined) {
          ordinal = table.rows.length;
          ordinals.set(row.id, ordinal);
          table.rows.push([]);
        }
        for (const cell of row.cells as readonly TableCellFragmentRecord[]) {
          let entry = cellEntries.get(cell.id);
          if (!entry) {
            entry = {
              gridColumn: cell.gridColumn,
              gridSpan: cell.gridSpan,
              left: cell.box.x + dx,
              right: cell.box.x + cell.box.width + dx,
              paragraphs: [],
              holds: new Set(),
            };
            cellEntries.set(cell.id, entry);
            table.rows[ordinal]!.push(entry);
          }
          walk(cell.blocks, [...enclosing, { table, row: ordinal, cell: entry }]);
        }
      }
    }
  };
  for (const source of sources) {
    dx = source.dx ?? 0;
    walk(source.blocks, []);
  }
  return { cells };
}

/** Where Up or Down lands when it leaves a paragraph. */
export type TableVerticalTarget =
  | { readonly kind: 'paragraph'; readonly paragraphId: string }
  /** The edge paragraph of each cell in the row the caret enters; pick the one under it. */
  | { readonly kind: 'row'; readonly cells: readonly RowCellTarget[] };

/** One cell of a row the caret enters: its edge paragraph and its box's horizontal extent. */
interface RowCellTarget {
  readonly paragraphId: string;
  readonly left: number;
  readonly right: number;
}

function overlaps(cell: CellEntry, from: CellEntry): boolean {
  return (
    cell.gridColumn < from.gridColumn + from.gridSpan &&
    from.gridColumn < cell.gridColumn + cell.gridSpan
  );
}

/** The cell whose box holds `x`, else the one nearest to it, else null. */
function cellUnder<T extends { readonly left: number; readonly right: number }>(
  cells: readonly T[],
  x: number
): T | null {
  let best: T | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const cell of cells) {
    const distance = x < cell.left ? cell.left - x : x >= cell.right ? x - cell.right : 0;
    if (distance < bestDistance) {
      best = cell;
      bestDistance = distance;
    }
  }
  return best;
}

function edgeOf(paragraphs: readonly string[], direction: -1 | 1): string | undefined {
  return direction === 1 ? paragraphs[0] : paragraphs[paragraphs.length - 1];
}

/** The paragraph past a table in reading order, or the next cell out for a nested table. */
function leaveTable(
  table: TableEntry,
  direction: -1 | 1,
  targetX: number,
  order: readonly string[],
  orderIndex: ReadonlyMap<string, number>
): TableVerticalTarget | null {
  const edge = direction === 1 ? table.paragraphs.at(-1) : table.paragraphs[0];
  const parent = table.parent;
  if (edge !== undefined && parent) {
    const cellEdge = direction === 1 ? parent.cell.paragraphs.at(-1) : parent.cell.paragraphs[0];
    if (cellEdge === edge) return leaveCell(parent, direction, targetX, order, orderIndex);
  }
  const at = edge === undefined ? undefined : orderIndex.get(edge);
  const next = at === undefined ? undefined : order[at + direction];
  return next === undefined ? null : { kind: 'paragraph', paragraphId: next };
}

function leaveCell(
  from: Located,
  direction: -1 | 1,
  targetX: number,
  order: readonly string[],
  orderIndex: ReadonlyMap<string, number>
): TableVerticalTarget | null {
  const { table, cell } = from;
  for (let row = from.row + direction; row >= 0 && row < table.rows.length; row += direction) {
    const cells = table.rows[row]!;
    // The cell under the caret. A vertical-merge continuation (§17.4.84, `w:vMerge`) holds no
    // paragraphs: the merged cell spans this row too, so the caret goes on to the next row.
    const under = cellUnder(
      cells.filter((candidate) => overlaps(candidate, cell)),
      targetX
    );
    if (under && under.paragraphs.length === 0) continue;
    // A row that does not reach the caret's columns (`w:gridBefore`, `w:gridAfter`): the cell
    // nearest to the caret.
    const below =
      under ??
      cellUnder(
        cells.filter((candidate) => candidate.paragraphs.length > 0),
        targetX
      );
    const target = below ? edgeOf(below.paragraphs, direction) : undefined;
    if (target !== undefined) return { kind: 'paragraph', paragraphId: target };
  }
  return leaveTable(table, direction, targetX, order, orderIndex);
}

/**
 * Where Up (`-1`) or Down (`1`) goes when the caret leaves `paragraphId` through its first or
 * last line, or null when reading order already gives the answer (the caller's own order walk
 * then runs, with its merged-line rules).
 */
export function tableVerticalTarget(
  layout: SemanticLayout,
  paragraphId: string,
  direction: -1 | 1,
  targetX: number,
  order: readonly string[],
  orderIndex: ReadonlyMap<string, number>
): TableVerticalTarget | null {
  return verticalTargetIn(tableIndex(layout), paragraphId, direction, targetX, order, orderIndex);
}

function verticalTargetIn(
  index: TableIndex,
  paragraphId: string,
  direction: -1 | 1,
  targetX: number,
  order: readonly string[],
  orderIndex: ReadonlyMap<string, number>
): TableVerticalTarget | null {
  const located = index.cells.get(paragraphId);
  let target: TableVerticalTarget | null = null;
  if (located) {
    const cellEdge = direction === 1 ? located.cell.paragraphs.at(-1) : located.cell.paragraphs[0];
    if (cellEdge === paragraphId) {
      target = leaveCell(located, direction, targetX, order, orderIndex);
    }
  }
  if (target) return enterTable(index, paragraphId, target, direction);
  // Outside a cell edge, reading order stands unless it enters a table.
  const at = orderIndex.get(paragraphId);
  const next = at === undefined ? undefined : order[at + direction];
  if (next === undefined) return null;
  const entered = enterTable(
    index,
    paragraphId,
    { kind: 'paragraph', paragraphId: next },
    direction
  );
  return entered.kind === 'row' ? entered : null;
}

/** A target inside a table the caret was not in becomes the row it enters. */
function enterTable(
  index: TableIndex,
  from: string,
  target: TableVerticalTarget,
  direction: -1 | 1
): TableVerticalTarget {
  if (target.kind !== 'paragraph') return target;
  // The outermost table that holds the target but not the paragraph the caret leaves.
  let entered: TableEntry | null = null;
  for (let at = index.cells.get(target.paragraphId); at; at = at.table.parent ?? undefined) {
    if (at.table.holds.has(from)) break;
    entered = at.table;
  }
  if (!entered) return target;
  const row = direction === 1 ? entered.rows[0] : entered.rows[entered.rows.length - 1];
  const cells: RowCellTarget[] = [];
  for (const cell of row ?? []) {
    const paragraphId = edgeOf(cell.paragraphs, direction);
    if (paragraphId !== undefined) cells.push({ paragraphId, left: cell.left, right: cell.right });
  }
  return cells.length > 1 ? { kind: 'row', cells } : target;
}

function neighbourIn(
  index: TableIndex,
  order: readonly string[],
  orderIndex: ReadonlyMap<string, number>,
  paragraphId: string,
  direction: -1 | 1,
  targetX: number
): string | null {
  const target = verticalTargetIn(index, paragraphId, direction, targetX, order, orderIndex);
  if (!target) return null;
  if (target.kind === 'paragraph') return target.paragraphId;
  return cellUnder(target.cells, targetX)?.paragraphId ?? null;
}

/**
 * `moveVerticalCaret`'s neighbour for Up or Down through tables: the paragraph the caret enters
 * when it leaves `paragraphId` at `targetX`, or null when reading order is the answer.
 */
export function tableNeighbourOf(
  layout: SemanticLayout,
  direction: -1 | 1
): (paragraphId: string, targetX: number) => string | null {
  return (paragraphId, targetX) =>
    neighbourIn(
      tableIndex(layout),
      documentOrder(layout),
      documentOrderIndex(layout),
      paragraphId,
      direction,
      targetX
    );
}

/** Up or Down through the tables of a header, footer, or note story; see {@link tableNeighbourOf}. */
export type StoryTableNeighbour = (
  paragraphId: string,
  targetX: number,
  direction: -1 | 1
) => string | null;

/**
 * The table neighbour for a story laid out apart from the body. `order` is the story's
 * reading order, and `sources` its blocks in the coordinates of its caret stops.
 */
export function storyTableNeighbour(
  sources: readonly TableNavigationSource[],
  order: readonly string[]
): StoryTableNeighbour {
  let index: TableIndex | null = null;
  let orderIndex: Map<string, number> | null = null;
  return (paragraphId, targetX, direction) => {
    index ??= indexTables(sources);
    orderIndex ??= new Map(order.map((id, at) => [id, at]));
    return neighbourIn(index, order, orderIndex, paragraphId, direction, targetX);
  };
}

interface FlatStop {
  readonly position: { readonly paragraphId: string; readonly offset: number };
  readonly lineId: string;
  readonly x: number;
}

/**
 * The stop Up or Down lands on in a story's flat stop list when the caret leaves its
 * paragraph through the edge line and a table decides the next paragraph, else null. The caret
 * enters the first line (Down) or the last line (Up) of that paragraph, at the stop nearest
 * `targetX`.
 */
export function storyVerticalStop<T extends FlatStop>(
  stops: readonly T[],
  current: T,
  command: 'up' | 'down',
  targetX: number,
  neighbourOf: StoryTableNeighbour | undefined
): T | null {
  if (!neighbourOf) return null;
  const direction = command === 'up' ? -1 : 1;
  const paragraphId = current.position.paragraphId;
  let edgeLine: string | undefined;
  for (const stop of stops) {
    if (stop.position.paragraphId !== paragraphId) continue;
    if (direction === -1) {
      edgeLine = stop.lineId;
      break;
    }
    edgeLine = stop.lineId;
  }
  if (edgeLine !== current.lineId) return null;
  const target = neighbourOf(paragraphId, targetX, direction);
  if (target === null || target === paragraphId) return null;
  const into = stops.filter((stop) => stop.position.paragraphId === target);
  const line = direction === 1 ? into[0]?.lineId : into[into.length - 1]?.lineId;
  let best: T | null = null;
  for (const stop of into) {
    if (stop.lineId !== line) continue;
    if (!best || Math.abs(stop.x - targetX) < Math.abs(best.x - targetX)) best = stop;
  }
  return best;
}
