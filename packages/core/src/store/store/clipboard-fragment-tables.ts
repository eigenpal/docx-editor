import {
  WML_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import { attributeValueOf } from './tree-op-nodes.ts';

export interface FragmentTableCoverage {
  readonly inRange: ReadonlySet<string>;
  readonly covered: ReadonlySet<string>;
}

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

function isWmlElement(node: OoxmlNode, localName: string): boolean {
  return (
    node.kind !== 'textValue' &&
    node.localName === localName &&
    node.namespaceUri === WML_NAMESPACE_URI
  );
}

function paragraphIdsUnder(node: OoxmlNode, out: string[] = []): string[] {
  if (node.kind === 'textValue') return out;
  if (node.kind === 'paragraph') out.push(node.id);
  for (const child of node.children) paragraphIdsUnder(child, out);
  return out;
}

function findParagraph(node: OoxmlNode, id: string): OoxmlElement | null {
  if (node.kind === 'textValue') return null;
  if (node.kind === 'paragraph' && node.id === id) return node;
  for (const child of node.children) {
    const found = findParagraph(child, id);
    if (found) return found;
  }
  return null;
}

function findTable(node: OoxmlNode, id: string): OoxmlElement | null {
  if (node.kind === 'textValue' || node.kind === 'paragraph') return null;
  if (node.kind === 'table' && node.id === id) return node;
  for (const child of node.children) {
    const found = findTable(child, id);
    if (found) return found;
  }
  return null;
}

/** Restart continuations in the first extracted row, including wrapped cells. */
export function withVMergeRestarts(row: OoxmlElement): OoxmlElement {
  const restarted = (node: OoxmlNode, insideCell: boolean): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    if (insideCell && isWmlElement(node, 'vMerge')) {
      if (attributeValueOf(node, 'val') === 'restart') return node;
      const attributes: OoxmlAttribute[] = [
        ...node.attributes.filter(
          (attribute) =>
            !(attribute.localName === 'val' && attribute.namespaceUri === WML_NAMESPACE_URI)
        ),
        {
          kind: 'wmlVal',
          namespaceUri: WML_NAMESPACE_URI,
          localName: 'val',
          prefix: 'w',
          value: 'restart',
        },
      ];
      return { ...node, attributes } as OoxmlNode;
    }
    // A generic customXml or SDT can wrap a cell. Nested tables have separate merges.
    if (node.kind === 'paragraph' || node.kind === 'table') return node;
    const nextInsideCell = insideCell || isWmlElement(node, 'tc');
    return withChildren(
      node,
      node.children.map((child) => restarted(child, nextInsideCell))
    );
  };
  return withChildren(
    row,
    row.children.map((child) => restarted(child, false))
  );
}

function tableRowsUnder(node: OoxmlNode, out: OoxmlElement[]): void {
  if (node.kind === 'textValue' || node.kind === 'table') return;
  if (isWmlElement(node, 'tr')) {
    out.push(node as OoxmlElement);
    return;
  }
  for (const child of node.children) tableRowsUnder(child, out);
}

function withCoveredTableRows(
  node: OoxmlNode,
  coveredRows: ReadonlySet<OoxmlElement>,
  first: { value: boolean },
  replacement?: ReadonlyMap<OoxmlElement, OoxmlElement>
): { readonly node: OoxmlNode | null; readonly hadRows: boolean; readonly keptRows: boolean } {
  if (node.kind === 'textValue' || node.kind === 'table') {
    return { node, hadRows: false, keptRows: false };
  }
  if (isWmlElement(node, 'tr')) {
    if (!coveredRows.has(node as OoxmlElement)) {
      return { node: null, hadRows: true, keptRows: false };
    }
    const row = replacement?.get(node as OoxmlElement) ?? (node as OoxmlElement);
    const kept = first.value ? withVMergeRestarts(row) : row;
    first.value = false;
    return { node: kept, hadRows: true, keptRows: true };
  }
  let hadRows = false;
  let keptRows = false;
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    const filtered = withCoveredTableRows(child, coveredRows, first, replacement);
    hadRows ||= filtered.hadRows;
    keptRows ||= filtered.keptRows;
    if (filtered.node !== null) children.push(filtered.node);
  }
  if (!hadRows) return { node, hadRows: false, keptRows: false };
  return {
    node: keptRows ? withChildren(node, children) : null,
    hadRows: true,
    keptRows,
  };
}

export function partialTableBlocks(
  table: OoxmlElement,
  coverage: FragmentTableCoverage,
  out: OoxmlNode[]
): void {
  const rows: OoxmlElement[] = [];
  for (const child of table.children) tableRowsUnder(child, rows);
  const touched = new Set(paragraphIdsUnder(table).filter((id) => coverage.inRange.has(id)));
  if (touched.size === 0) return;
  const coveredRows = rows.filter((row) => {
    const ids = paragraphIdsUnder(row);
    return ids.length > 0 && ids.every((id) => coverage.covered.has(id));
  });
  const coveredRowParagraphs = new Set(coveredRows.flatMap((row) => paragraphIdsUnder(row)));
  const rowAligned =
    coveredRows.length > 0 &&
    touched.size === coveredRowParagraphs.size &&
    [...touched].every((id) => coveredRowParagraphs.has(id));
  if (rowAligned) {
    const first = { value: true };
    const selectedRows = new Set(coveredRows);
    const kept: OoxmlNode[] = [];
    for (const child of table.children) {
      const filtered = withCoveredTableRows(child, selectedRows, first);
      if (filtered.node !== null) kept.push(filtered.node);
    }
    out.push(withChildren(table, kept));
    return;
  }
  // A partial row remains plain paragraphs because a fragment cannot ship half a cell.
  for (const id of paragraphIdsUnder(table)) {
    if (!coverage.inRange.has(id)) continue;
    const paragraph = findParagraph(table, id);
    if (paragraph) out.push(paragraph);
  }
}

/** The grid columns of each cell-level unit of a row: a `w:tc`, or a wrapper of cells. */
interface RowUnit {
  readonly node: OoxmlNode;
  readonly start: number;
  readonly end: number;
  readonly selected: boolean;
}

function wmlChild(node: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (const child of node.children)
    if (isWmlElement(child, localName)) return child as OoxmlElement;
  return undefined;
}

function gridValue(node: OoxmlElement | undefined, localName: string, fallback: number): number {
  const property = node && wmlChild(node, localName);
  const value = Number(property ? attributeValueOf(property, 'val') : undefined);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function cellsUnder(node: OoxmlNode, out: OoxmlElement[] = []): OoxmlElement[] {
  if (node.kind === 'textValue' || node.kind === 'paragraph' || node.kind === 'table') return out;
  if (isWmlElement(node, 'tc')) {
    out.push(node as OoxmlElement);
    return out;
  }
  for (const child of node.children) cellsUnder(child, out);
  return out;
}

function rowUnits(row: OoxmlElement, selected: ReadonlySet<string>): RowUnit[] {
  let column = gridValue(wmlChild(row, 'trPr'), 'gridBefore', 0);
  const units: RowUnit[] = [];
  for (const child of row.children) {
    const cells = cellsUnder(child);
    if (cells.length === 0) continue;
    const start = column;
    for (const cell of cells)
      column += Math.max(1, gridValue(wmlChild(cell, 'tcPr'), 'gridSpan', 1));
    units.push({
      node: child,
      start,
      end: column,
      selected: cells.some((c) => selected.has(c.id)),
    });
  }
  return units;
}

function wmlValElement(id: string, localName: string, value: number): OoxmlElement {
  return {
    id,
    kind: 'generic',
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    prefix: 'w',
    namespaceBindings: [],
    attributes: [
      {
        kind: 'wmlVal',
        namespaceUri: WML_NAMESPACE_URI,
        localName: 'val',
        prefix: 'w',
        value: String(value),
      },
    ],
    children: [],
  } as OoxmlElement;
}

/**
 * The row's skipped grid columns before and after its cells (`w:gridBefore`, `w:gridAfter`,
 * CT_TrPrBase; ECMA-376 Part 1, 17.4.15 and 17.4.14). Their widths (`w:wBefore`, `w:wAfter`) describe the
 * source columns, so they leave with any change.
 */
function withRowGrid(row: OoxmlElement, before: number, after: number): OoxmlElement {
  const wanted: Record<string, number> = { gridBefore: before, gridAfter: after };
  const trPr = wmlChild(row, 'trPr');
  const current = (name: string) => gridValue(trPr, name, 0);
  if (current('gridBefore') === before && current('gridAfter') === after) return row;
  const kept = (trPr?.children ?? []).filter(
    (child) =>
      !isWmlElement(child, 'gridBefore') &&
      !isWmlElement(child, 'gridAfter') &&
      !isWmlElement(child, 'wBefore') &&
      !isWmlElement(child, 'wAfter')
  );
  const added = Object.entries(wanted)
    .filter(([, value]) => value > 0)
    .map(([name, value]) => wmlValElement(`${row.id}:${name}`, name, value));
  const properties = withChildren(
    trPr ?? { ...wmlValElement(`${row.id}:trPr`, 'trPr', 0), attributes: [] },
    [...kept, ...added]
  );
  if (trPr)
    return withChildren(
      row,
      row.children.map((child) => (child === trPr ? properties : child))
    );
  // CT_Row: `w:tblPrEx` comes first, then `w:trPr`, then the cells.
  const at = row.children.findIndex((child) => isWmlElement(child, 'tblPrEx')) + 1;
  return withChildren(row, [...row.children.slice(0, at), properties, ...row.children.slice(at)]);
}

/**
 * The selected cell rectangle of a table as a table of its own: the table properties, the
 * grid columns the cells cover, and each row that holds a selected cell with its row
 * properties and the selected cells with their properties (`w:tbl` CT_Tbl, ECMA-376 Part 1,
 * 17.4.37; `w:tr` CT_Row, 17.4.78; `w:tc` CT_Tc, 17.4.65). A vertical merge that starts above the rectangle restarts in its
 * first row. Null when no cell of the table is selected.
 */
export function cellBlockTable(
  container: OoxmlElement,
  block: { readonly tableId: string; readonly cellIds: readonly string[] }
): OoxmlElement | null {
  const table = findTable(container, block.tableId);
  if (!table) return null;
  const cellIds = new Set(block.cellIds);
  const rows: OoxmlElement[] = [];
  for (const child of table.children) tableRowsUnder(child, rows);
  const unitsByRow = new Map(rows.map((row) => [row, rowUnits(row, cellIds)]));
  let from = Infinity;
  let to = -Infinity;
  for (const units of unitsByRow.values())
    for (const unit of units)
      if (unit.selected) {
        from = Math.min(from, unit.start);
        to = Math.max(to, unit.end);
      }
  if (from === Infinity) return null;
  const cropped = new Map<OoxmlElement, OoxmlElement>();
  for (const [row, units] of unitsByRow) {
    const selected = units.filter((unit) => unit.selected);
    if (selected.length === 0) continue;
    const keep = new Set(selected.map((unit) => unit.node));
    const children = row.children.filter(
      (child) => keep.has(child) || cellsUnder(child).length === 0
    );
    cropped.set(
      row,
      withRowGrid(
        withChildren(row, children),
        selected[0]!.start - from,
        to - selected[selected.length - 1]!.end
      )
    );
  }
  const first = { value: true };
  const croppedRows = new Set(cropped.keys());
  const kept: OoxmlNode[] = [];
  for (const child of table.children) {
    if (isWmlElement(child, 'tblGrid')) {
      const columns = (child as OoxmlElement).children.filter((col) =>
        isWmlElement(col, 'gridCol')
      );
      kept.push(withChildren(child as OoxmlElement, columns.slice(from, to)));
      continue;
    }
    const filtered = withCoveredTableRows(child, croppedRows, first, cropped);
    if (filtered.node !== null) kept.push(filtered.node);
  }
  return withChildren(table, kept);
}
