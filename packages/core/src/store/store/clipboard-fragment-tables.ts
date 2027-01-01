import {
  WML_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
} from '../package/ooxml-tree.ts';
import { attributeValueOf } from './tree-op-nodes.ts';
import {
  completeClipboardSteps,
  spendWalkBudget,
  walkNodesSteps,
  type WalkBudget,
} from './clipboard-fragment-walk.ts';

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

function* findTableSteps(
  root: OoxmlElement,
  id: string,
  budget: WalkBudget
): Generator<void, OoxmlElement | null> {
  let found: OoxmlElement | null = null;
  yield* walkNodesSteps(
    [root],
    (node) => {
      if (node.kind === 'paragraph') return 'skip';
      if (node.kind !== 'table' || node.id !== id) return;
      found = node;
      return 'stop';
    },
    budget
  );
  return found;
}

/** Restart continuations in the first extracted row, including wrapped cells. */
export function withVMergeRestarts(row: OoxmlElement, changedCells?: Set<string>): OoxmlElement {
  const restarted = (node: OoxmlNode, cellId?: string): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    if (cellId !== undefined && isWmlElement(node, 'vMerge')) {
      if (attributeValueOf(node, 'val') === 'restart') return node;
      // Include previous w:tcPr (CT_TcPrInner, §17.4.70) under w:tcPrChange
      // (CT_TcPrChange, §17.13.5.36). A page break checks every changed cell.
      changedCells?.add(cellId);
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
    const nextCellId = isWmlElement(node, 'tc') ? node.id : cellId;
    return withChildren(
      node,
      node.children.map((child) => restarted(child, nextCellId))
    );
  };
  return withChildren(
    row,
    row.children.map((child) => restarted(child))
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

/** {@link partialTableBlocksSteps} in one call. */
export function partialTableBlocks(
  table: OoxmlElement,
  coverage: FragmentTableCoverage,
  out: OoxmlNode[]
): void {
  completeClipboardSteps(partialTableBlocksSteps(table, coverage, out, { visited: 0 }));
}

/**
 * Add what a partly covered `w:tbl` (CT_Tbl, ECMA-376 Part 1 §17.4.37) contributes: its covered
 * rows as a table, or its selected paragraphs. Reads the table once, and yields inside it.
 */
export function* partialTableBlocksSteps(
  table: OoxmlElement,
  coverage: FragmentTableCoverage,
  out: OoxmlNode[],
  budget: WalkBudget
): Generator<void, void> {
  // Keep the selected w:p nodes (CT_P, ECMA-376 Part 1 §17.3.1.22)
  // in source order. A selection that ends in a w:tc (CT_Tc, §17.4.65)
  // must not search the whole w:tbl (CT_Tbl, §17.4.37) for every paragraph.
  const touched: OoxmlElement[] = [];
  const coveredRows = new Set<OoxmlElement>();
  const coveredRowParagraphs = new Set<string>();
  // The outermost w:tr (CT_Row, §17.4.78) being read. A row control (w:sdt, CT_SdtRow,
  // §17.5.2.30) can hold it, and a cell can hold a table with rows of its own.
  let row: OoxmlElement | null = null;
  let rowDepth = Infinity;
  let rowParagraphs: string[] = [];
  let rowCovered = true;
  // Outside any row, a nested table owns no rows of this one.
  let tableDepth = Infinity;
  const closeRow = (): void => {
    if (row && rowCovered && rowParagraphs.length > 0) {
      coveredRows.add(row);
      for (const id of rowParagraphs) coveredRowParagraphs.add(id);
    }
    row = null;
    rowDepth = Infinity;
  };
  yield* walkNodesSteps(
    table.children,
    (node, depth) => {
      if (node.kind === 'textValue') return;
      if (depth <= rowDepth && row) closeRow();
      if (depth <= tableDepth) tableDepth = Infinity;
      if (!row && tableDepth === Infinity) {
        if (node.kind === 'table') tableDepth = depth;
        else if (isWmlElement(node, 'tr')) {
          row = node;
          rowDepth = depth;
          rowParagraphs = [];
          rowCovered = true;
        }
      }
      if (node.kind !== 'paragraph') return;
      if (coverage.inRange.has(node.id)) touched.push(node);
      if (!row) return;
      rowParagraphs.push(node.id);
      rowCovered &&= coverage.covered.has(node.id);
    },
    budget
  );
  closeRow();
  if (!touched.length) return;
  const rowAligned =
    coveredRows.size > 0 &&
    touched.length === coveredRowParagraphs.size &&
    touched.every((p) => coveredRowParagraphs.has(p.id));
  if (rowAligned) {
    const first = { value: true };
    const kept: OoxmlNode[] = [];
    for (const child of table.children) {
      const filtered = withCoveredTableRows(child, coveredRows, first);
      if (filtered.node !== null) kept.push(filtered.node);
    }
    out.push(withChildren(table, kept));
    return;
  }
  // A partial row remains plain paragraphs because a fragment cannot ship half a cell.
  for (const paragraph of touched) out.push(paragraph);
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

/**
 * Trim w:tc elements, not their enclosing w:customXml or w:sdtContent.
 * CT_CustomXmlCell (§17.5.1.4) and CT_SdtContentCell (§17.5.2.33) can
 * contain repeated cells in the schema. Keep properties with the selected
 * cells and count preceding spans even inside a partially selected wrapper.
 */
function cropCells(row: OoxmlElement, selected: ReadonlySet<string>) {
  let column = gridValue(wmlChild(row, 'trPr'), 'gridBefore', 0);
  let start = Infinity;
  let end = 0;
  let visited = 0;
  let kept = 0;
  function crop(node: OoxmlNode): OoxmlNode | null {
    if (node.kind === 'textValue' || node.kind === 'paragraph' || node.kind === 'table')
      return node;
    if (isWmlElement(node, 'tc')) {
      visited += 1;
      const left = column;
      column += Math.max(1, gridValue(wmlChild(node, 'tcPr'), 'gridSpan', 1));
      if (!selected.has(node.id)) return null;
      kept += 1;
      start = Math.min(start, left);
      end = column;
      return node;
    }
    const before = visited;
    const retained = kept;
    const children: OoxmlNode[] = [];
    for (const child of node.children) {
      const result = crop(child);
      if (result !== null) children.push(result);
    }
    if (visited === before) return node;
    return kept === retained ? null : withChildren(node, children);
  }
  const contents = crop(row);
  return {
    row: contents && contents.kind !== 'textValue' && kept > 0 ? contents : null,
    start,
    end,
    visited,
  };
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
 * first row. Null when no cell of the table is selected. Yields between groups of rows.
 */
export function* cellBlockTableSteps(
  container: OoxmlElement,
  block: { readonly tableId: string; readonly cellIds: readonly string[] },
  budget: WalkBudget
): Generator<void, OoxmlElement | null> {
  const table = yield* findTableSteps(container, block.tableId, budget);
  if (!table) return null;
  const cellIds = new Set(block.cellIds);
  const rows: OoxmlElement[] = [];
  for (const child of table.children) tableRowsUnder(child, rows);
  let from = Infinity;
  let to = 0;
  const spans = new Map<OoxmlElement, { row: OoxmlElement; start: number; end: number }>();
  for (const row of rows) {
    const span = cropCells(row, cellIds);
    for (let read = 0; read <= span.visited; read += 1) yield* spendWalkBudget(budget);
    if (!span.row) continue;
    spans.set(row, { row: span.row, start: span.start, end: span.end });
    from = Math.min(from, span.start);
    to = Math.max(to, span.end);
  }
  if (from === Infinity) return null;
  const cropped = new Map<OoxmlElement, OoxmlElement>();
  for (const [source, span] of spans) {
    cropped.set(source, withRowGrid(span.row, span.start - from, to - span.end));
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
