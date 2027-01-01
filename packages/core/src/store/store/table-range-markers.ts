// A table edit can change a range even when document protection is off.
// Keep the original marker nodes and their w:id. Do not infer access from
// the current user or turn a range that lost one end into an open grant.

import { bookmarkColumns } from '../package/bookmark-columns.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import { readOmitsElements } from '../package/ooxml-read-metadata.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  DESCENDANT_ID,
  knownToOmit,
  paragraphContentFlags,
} from '../package/paragraph-content-flags.ts';
import { MAX_XML_DEPTH } from '../package/xml-reader.ts';
import type { PlacedCell } from './tree-op-table-cell-properties.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { tableAncestorOf, wmlAttributeValue as attr } from './tree-op-table-shared.ts';
const MARKERS = ['bookmarkStart', 'bookmarkEnd', 'permStart', 'permEnd'];

// Walk only the affected content. Share the reader's negative test and
// the paragraph facts used by the bookmark and permission readers.
function someMarker(
  roots: readonly OoxmlNode[],
  check: (node: OoxmlElement) => boolean,
  skipTables = false
): boolean {
  function visit(node: OoxmlNode, depth: number): boolean {
    if (node.kind === 'textValue' || (skipTables && node.kind === 'table')) return false;
    if (depth > MAX_XML_DEPTH) return true;
    if (node.kind === 'paragraph' && !(paragraphContentFlags(node) & DESCENDANT_ID)) return false;
    if (node.namespaceUri === WML_NAMESPACE_URI && MARKERS.includes(node.localName))
      return check(node);
    if (knownToOmit(node, DESCENDANT_ID)) return false;
    for (const child of node.children) if (visit(child, depth + 1)) return true;
    return false;
  }
  return roots.some((root) => visit(root, 0));
}

// w:bookmarkStart / w:bookmarkEnd (CT_Bookmark, CT_MarkupRange, §§17.13.6.2,
// 17.13.6.1) and w:permStart / w:permEnd (CT_PermStart, CT_Perm, §§17.13.7.2,
// 17.13.7.1) each require a matching end. A complete pair leaves with its
// content. Null denotes an ambiguous or malformed set of markers.
export function crossingEdges(
  part: OoxmlPart,
  removed: readonly OoxmlNode[],
  keepColumnsOf?: string
): readonly OoxmlElement[] | null {
  if (readOmitsElements(part.root, MARKERS)) return [];
  const edges = new Map<string, OoxmlElement>();
  const ambiguous = someMarker(removed, (node) => {
    const id = attr(node, 'id');
    if (!id) return true;
    // The marker cells need not be the bookmarked or permitted cells.
    // Even losing both markers can erase a surviving column range.
    if (
      keepColumnsOf &&
      hasColumnLimits(node) &&
      tableAncestorOf(part, node.id)?.id === keepColumnsOf
    )
      return true;
    const key = (node.localName.startsWith('perm') ? 'p' : 'b') + id;
    const previous = edges.get(key);
    if (!previous) edges.set(key, node);
    else if (previous.localName.endsWith('Start') && node.localName.endsWith('End'))
      edges.delete(key);
    else return true;
    return false;
  });
  return ambiguous ? null : [...edges.values()];
}

export function mayHaveTableMarkers(part: OoxmlPart, root: OoxmlElement) {
  return !knownToOmit(root, DESCENDANT_ID) && !readOmitsElements(part.root, MARKERS);
}

/** A range boundary between siblings stays in place when those siblings move. */
export function fixedTableMarker(part: OoxmlPart, siblings: readonly OoxmlNode[]): boolean {
  return !readOmitsElements(part.root, MARKERS) && someMarker(siblings, () => true);
}

export function cutsTableRange(part: OoxmlPart, removed: readonly OoxmlNode[]): boolean {
  return crossingEdges(part, removed)?.length !== 0;
}

// A column or a cell selection can have gaps in document order. Even if
// both markers move or disappear, intervening text can stay in place.
// A plain range enclosed by a single cell travels with its content.
export function affectsCellRanges(
  part: OoxmlPart,
  tableId: string,
  cells: readonly OoxmlNode[]
): boolean {
  if (readOmitsElements(part.root, MARKERS)) return false;
  return cells.some(
    (cell) =>
      !knownToOmit(cell, DESCENDANT_ID) && crossingEdges(part, [cell], tableId)?.length !== 0
  );
}

// Only complete pairs within either contiguous group can travel safely.
// Include markers directly between rows or cells (CT_Tbl, §17.4.37,
// CT_Row, §17.4.78). They stay put while their siblings move.
export function reordersTableRange(
  part: OoxmlPart,
  parent: OoxmlElement,
  left: readonly OoxmlNode[],
  right: readonly OoxmlNode[]
): boolean {
  if (!mayHaveTableMarkers(part, parent)) return false;
  const first = left[0],
    last = right.at(-1);
  if (!first || !last) return true;
  if (cutsTableRange(part, left) || cutsTableRange(part, right)) return true;
  const from = parent.children.findIndex((child) => child.id === first.id);
  const to = parent.children.findIndex((child) => child.id === last.id);
  return (
    from < 0 ||
    to < from ||
    fixedTableMarker(
      part,
      parent.children.slice(from + 1, to).filter((child) => child.kind !== first.kind)
    )
  );
}

// A vertical move crosses the content between successive cells of the
// rectangle. A complete pair inside one gap stays with its original
// content. A single edge there would admit or exclude the moved text.
export function crossesCellGaps(
  part: OoxmlPart,
  topology: EditableTableTopology,
  moving: readonly PlacedCell[],
  firstOmitted = moving.length
): boolean {
  if (moving.length < 2 || !mayHaveTableMarkers(part, topology.table)) return false;
  const { table, rows } = topology;
  const first = rows[moving[0]!.rowIndex]!.row;
  const from = table.children.findIndex((child) => child.id === first.id);
  if (from < 0) return true;
  let next = 0;
  const gap: OoxmlNode[] = [];
  for (let i = from; i < table.children.length; i++) {
    const child = table.children[i]!;
    if (child.kind !== 'tableRow') {
      gap.push(child);
      continue;
    }
    for (const node of child.children) {
      if (node.id !== moving[next]!.cell.id) {
        if (next > 0) gap.push(node);
        continue;
      }
      if (gap.length) {
        const edges = crossingEdges(part, gap);
        // Only a plain bookmark can stay between omitted blank cells.
        // Cell boundaries still matter for permissions and column limits.
        if (
          !edges ||
          edges.some(
            (edge) =>
              next < firstOmitted ||
              (edge.kind !== 'bookmarkStart' && edge.kind !== 'bookmarkEnd') ||
              hasColumnLimits(edge)
          )
        )
          return true;
      }
      gap.length = 0;
      if (++next === moving.length) return false;
    }
  }
  return true;
}

function hasColumnLimits(node: OoxmlElement) {
  return attr(node, 'colFirst') !== undefined || attr(node, 'colLast') !== undefined;
}

// w:colFirst and w:colLast (ST_DecimalNumber, §17.18.10) count w:gridCol
// elements (CT_TblGridCol, §17.4.16), including for a named or inactive
// permission. A column edit must not transfer the grant to a different cell.
export function affectsPermissionColumns(
  part: OoxmlPart,
  topology: EditableTableTopology,
  from: number,
  to = Infinity,
  region?: { firstRow: number; lastRow: number }
): boolean {
  if (readOmitsElements(part.root, ['permStart'])) return false;
  // A cell shift affects only some rows. Discard a range that closes
  // before the first affected row or starts after the last one.
  let rowNumbers: Map<string, number> | undefined;
  const open = new Set<string>();
  function rowOf(node: OoxmlElement) {
    let owner = parentNodeOf(part, node.id);
    while (owner && owner !== topology.table && owner.kind !== 'tableRow')
      owner = parentNodeOf(part, owner.id);
    if (!owner || owner.kind !== 'tableRow') return undefined;
    rowNumbers ??= new Map(topology.rows.map(({ row }, i) => [row.id, i]));
    return rowNumbers.get(owner.id);
  }
  const affects = someMarker(
    topology.table.children,
    (node) => {
      if (region && node.localName === 'permEnd' && open.size) {
        const row = rowOf(node);
        if (row !== undefined && row < region.firstRow) open.delete(attr(node, 'id') ?? '');
        return false;
      }
      if (node.localName !== 'permStart' || !hasColumnLimits(node)) return false;
      const columns = bookmarkColumns(node);
      if (columns && (from > columns.last || to < columns.first)) return false;
      if (!region) return true;
      const row = rowOf(node);
      if (row === undefined) return true;
      if (row >= region.firstRow) return row <= region.lastRow;
      const id = attr(node, 'id');
      if (!id || open.has(id)) return true;
      open.add(id);
      return false;
    },
    true
  );
  return affects || open.size > 0;
}
