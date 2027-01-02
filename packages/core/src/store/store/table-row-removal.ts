// Row deletion uses one plan for column bookmarks and vertical merges.
import { bookmarkColumnRange, listBookmarkPairs } from '../package/bookmark-list.ts';
import {
  applyEdits,
  findNode,
  moveNodeTo,
  parentNodeOf,
  removeNode,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart, OoxmlTableRowNode } from '../package/ooxml-tree.ts';
import { MAX_CONTENT_CONTROL_NESTING } from '../package/content-control-nodes.ts';
import { isTableWrapper } from './revision-table-children.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { rowHasVerticalMerge, subtreeHolds } from './tree-op-table-vmerge.ts';
import { DEFAULT_TABLE_TOPOLOGY_TRAVERSAL_BUDGET } from './table-constraints.ts';
import { crossingEdges } from './table-range-markers.ts';
import { cellHasRevision } from './tree-op-table-cell-shape.ts';
import { isWmlElement, wmlAttributeValue as attr } from './tree-op-table-shared.ts';
import {
  planVerticalMergeHeadRepairs,
  rowRemovalEdits,
  verticalMergeHeadRepairDirtyIds,
} from './tree-op-table-vmerge-removal.ts';
import type { TreeOpRejection } from './tree-op-types.ts';

// Check the source, including siblings of w:sdtContent. Filtering a
// control down to its known content first can hide a compatibility branch
// with an extra row. Stop at each row so nested tables keep their own grid.
function sameRowOrder(table: OoxmlElement, rows: EditableTableTopology['rows']): boolean {
  let index = 0;
  function visit(parent: OoxmlElement, depth: number): boolean {
    // Each control can add two levels, w:sdt and w:sdtContent.
    if (depth > 2 * MAX_CONTENT_CONTROL_NESTING) return false;
    for (const child of parent.children) {
      if (child.kind === 'tableRow') {
        if (rows[index++]?.row.id !== child.id) return false;
      } else if (isTableWrapper(child)) {
        if (!visit(child, depth + 1)) return false;
      } else if (subtreeHolds(child, 'row')) return false;
    }
    return true;
  }
  return visit(table, 0) && index === rows.length;
}

// w:customXml (CT_CustomXmlRow, §17.5.1.5) and w:sdt (CT_SdtRow,
// §17.5.2.30) contribute rows to the visible order. Only delete direct
// w:tr children by id (CT_Row, §17.4.78). A different wrapper can hide
// another row, making even the visible row indexes ambiguous.
export function canDeleteDirectRows(
  part: OoxmlPart,
  visible: EditableTableTopology,
  rowIds: readonly string[]
): boolean {
  const table = findNode(part, visible.table.id);
  if (!rowIds.length || table?.kind !== 'table') return false;
  const { rows } = visible;
  const start = rows.findIndex(({ row }) => row.id === rowIds[0]);
  if (start < 0 || !sameRowOrder(table, rows)) return false;
  // A rectangle can skip a short row with no cell in the selected column.
  // Never infer that its two visible neighbors form one direct interval.
  for (let i = 0; i < rowIds.length; i++) {
    const entry = rows[start + i];
    if (!entry || entry.row.id !== rowIds[i] || parentNodeOf(part, entry.row.id) !== table)
      return false;
    // A restart can move into another selected row. Its later removal
    // would need a second merge repair that cannot be checked in isolation.
    if (rowIds.length > 1 && visible.hasMerge && rowHasVerticalMerge(entry.row, 'restart'))
      return false;
  }
  return true;
}

interface MarkerMove {
  readonly id: string;
  readonly paragraphId: string;
  readonly at: number;
}

// Moving an edge out of a control, revision, or XML element would also
// change its ownership. Only direct row, cell, and paragraph edges move.
function plainEdge(part: OoxmlPart, edge: OoxmlElement, row: OoxmlTableRowNode) {
  if (attr(edge, 'displacedByCustomXml') !== undefined) return false;
  let parent = parentNodeOf(part, edge.id);
  if (parent?.kind === 'paragraph') parent = parentNodeOf(part, parent.id);
  if (parent?.kind === 'tableCell') parent = parentNodeOf(part, parent.id);
  return parent === row;
}

// A column bookmark describes cells in a row interval. When an outer
// w:tr (CT_Row, §17.4.78) leaves, clamp the interval to the first or last
// remaining w:tc (CT_Tc, §17.4.65). Never move a permission or guess the
// text position of an ordinary bookmark.
function survivingEdges(
  part: OoxmlPart,
  row: OoxmlTableRowNode,
  edges: readonly OoxmlElement[]
): readonly MarkerMove[] | 'resource-limit' | null {
  if (!edges.length) return [];
  // Each journaled move copies the two child lists. Bound the total
  // work, including the growth of the destination, before moving anything.
  let budget = DEFAULT_TABLE_TOPOLOGY_TRAVERSAL_BUDGET - edges.length * edges.length;
  if (budget < 0) return 'resource-limit';
  const pending = new Map(edges.map((edge) => [edge.id, edge]));
  const moves = new Map<string, MarkerMove>();
  for (const pair of listBookmarkPairs(part)) {
    const start = pending.has(pair.startNodeId);
    const id = start ? pair.startNodeId : pair.endNodeId;
    const edge = pending.get(id);
    if (!edge) continue;
    if (!plainEdge(part, edge, row)) return null;
    const range = bookmarkColumnRange(part, pair);
    if (!range || range.firstRow === range.lastRow || range.table.topology.hasMerge) return null;
    const { rows } = range.table.topology;
    const source = start ? range.firstRow : range.lastRow;
    if (rows[source]?.row !== row) return null;
    const target = rows[source + (start ? 1 : -1)];
    if (!target) return null;
    const cell = start ? target.cells[0] : target.cells.at(-1);
    if (!cell || parentNodeOf(part, cell.id) !== target.row) return null;
    // A later review can remove rows (w:ins, w:del, §§17.13.5.17,
    // 17.13.5.12) or cells (w:cellIns, w:cellDel, §§17.13.5.2,
    // 17.13.5.1). All four use CT_TrackChange.
    const placed = range.table.index.byId.get(cell.id);
    if (!placed || cellHasRevision(range.table, placed)) return null;
    const paragraph = start
      ? cell.children.find((child) => !isWmlElement(child, 'tcPr'))
      : cell.children.at(-1);
    if (paragraph?.kind !== 'paragraph') return null;
    budget -= parentNodeOf(part, edge.id)!.children.length + paragraph.children.length;
    if (budget < 0) return 'resource-limit';
    // Keep w:pPr (CT_PPr, §17.3.1.26) first and all runs inside the range.
    const at = start
      ? Number(paragraph.children[0]?.kind === 'paragraphProperties')
      : paragraph.children.length;
    moves.set(id, { id, paragraphId: paragraph.id, at });
  }
  if (moves.size !== edges.length) return null;
  // Insert at fixed offsets in reverse source order to preserve nested pairs.
  return edges.map((edge) => moves.get(edge.id)!).reverse();
}

type RowRemoval =
  | { readonly ok: false; readonly reason: TreeOpRejection }
  | {
      readonly ok: true;
      readonly dirty: readonly string[];
      apply(options?: EditOptions): OoxmlEditResult;
    };

/** Direct row deletion and block removal use one atomic plan. */
export function planTableRowRemoval(part: OoxmlPart, row: OoxmlTableRowNode): RowRemoval {
  const repairs = planVerticalMergeHeadRepairs(part, row.id);
  if (!repairs.ok) return repairs;
  const edges = crossingEdges(part, [row]);
  const moves = edges && survivingEdges(part, row, edges);
  if (moves === 'resource-limit') return { ok: false, reason: moves };
  if (!moves) return { ok: false, reason: 'unsupported' };
  const dirty = new Set(verticalMergeHeadRepairDirtyIds(repairs.repairs));
  for (const { paragraphId } of moves) dirty.add(paragraphId);
  return {
    ok: true,
    dirty: [...dirty],
    apply(options) {
      if (!moves.length && !repairs.repairs.length) return removeNode(part, row.id, options);
      const step = { ...options, deferValidation: true };
      const edits = moves.map(
        ({ id, paragraphId, at }) =>
          (current: OoxmlPart) =>
            moveNodeTo(current, id, paragraphId, at, step)
      );
      return applyEdits(
        part,
        [...edits, ...rowRemovalEdits(repairs.repairs, row.id, options)],
        options
      );
    },
  };
}
