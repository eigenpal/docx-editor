// Two tables that become one table when the paragraph between them goes (`joinIntoTable`).
//
// Each table keeps its column positions. A table's left edge is its indent (`tblInd`, ECMA-376
// Part 1 §17.4.50), and its column edges come from its grid (`tblGrid`, §17.4.48; `gridCol`,
// §17.4.16). Every edge that a row of either table uses (a row start, a cell edge, a row end)
// becomes a boundary of one new grid. Each cell then spans the new grid columns between its own
// edges (`gridSpan`, §17.4.17), and each row fills the columns before its first cell and after
// its last cell with `gridBefore` / `wBefore` (§17.4.15, §17.4.86) and `gridAfter` / `wAfter`
// (§17.4.14, §17.4.85). Cell widths (`tcW`, §17.4.71) stay as authored.
//
// The merged table keeps the first table's properties (`tblPr`, §17.4.59). A row of the second
// table states each of its own table properties that differ as a row exception (`tblPrEx`,
// §17.4.60): alignment (§17.4.26, also the row alignment of §17.4.27), cell spacing (§17.4.44),
// borders (§17.4.39), shading (§17.4.30), layout (§17.4.53), and cell margins (§17.4.41). Its
// indent and width become grid columns instead.
//
// The tables stay apart when they differ in a table property that has no row exception form
// (the table style, `tblStyle`, §17.4.62; floating position; visual direction; caption), when
// either table has no readable grid, when a revision records earlier table properties, or when
// the second table leaves a property to its style that a row exception cannot restate.

import type { OoxmlAttribute, OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { tableContentChildren } from '../package/content-control-nodes.ts';
import { ooxmlTreesEqual } from '../package/ooxml-serialize.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { WmlFreshNamespaceContext } from '../package/wml-namespace.ts';
import { readTwipsMeasure } from '../units.ts';
import { MAX_INSERT_TABLE_COLUMNS } from './table-constraints.ts';
import { cloneWithNewIds } from './tree-op-nodes.ts';
import { withRecordedProperties } from './tree-op-table-recorded-properties.ts';
import {
  isWmlElement,
  isWmlGridCol,
  wmlAttributeValue,
  wmlChildNamed,
} from './tree-op-table-shared.ts';
import {
  CT_TCPR_SEQUENCE,
  CT_TRPR_SEQUENCE,
  patchPropertyChild,
} from './tree-op-table-properties.ts';
import { CT_TBLPREX_SEQUENCE } from '../package/ooxml-property-order.ts';
import { freshWmlElement } from './tree-op-tables.ts';

/** Table properties that a row of the second table restates as a row exception when they differ. */
const EXCEPTION_PROPERTIES = [
  'jc',
  'tblCellSpacing',
  'tblBorders',
  'shd',
  'tblLayout',
  'tblCellMar',
];

/** Table properties that the merged grid expresses, or that only hint at style options. */
const GRID_OR_HINT_PROPERTIES = new Set(['tblW', 'tblInd', 'tblLook']);

const BORDER_SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];

/** A grid this wide or wider is not built by a merge. */
const MAX_MERGED_COLUMNS = MAX_INSERT_TABLE_COLUMNS;

interface RowShape {
  readonly row: OoxmlElement;
  /** The row's grid start in twips: the table's left edge. */
  readonly start: number;
  /** The left edge of the first cell, then each cell's right edge, in twips. */
  readonly cellEdges: readonly number[];
  /** The row end in twips, after the columns of `gridAfter`. */
  readonly end: number;
}

interface TableShape {
  readonly hasWrappedCells: boolean;
  readonly properties: OoxmlElement | undefined;
  readonly rows: readonly RowShape[];
}

const isElement = (node: OoxmlNode | undefined): node is OoxmlElement =>
  node !== undefined && node.kind !== 'textValue';

function wholeCount(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (!/^\d{1,4}$/.test(raw)) return null;
  return Number(raw);
}

function valOf(container: OoxmlElement | undefined, localName: string): string | undefined {
  const leaf = container && wmlChildNamed(container, localName);
  return leaf && wmlAttributeValue(leaf, 'val');
}

/** The table's left edge in twips: its `dxa` indent, else zero. */
function indentOf(properties: OoxmlElement | undefined): number | null {
  const indent = properties && wmlChildNamed(properties, 'tblInd');
  if (!indent) return 0;
  const type = wmlAttributeValue(indent, 'type');
  if (type !== undefined && type !== 'dxa') return null;
  return Math.round(readTwipsMeasure(wmlAttributeValue(indent, 'w')) ?? 0);
}

/** Row children that hold cells: a cell can sit only in a row or in one of these wrappers. */
const CELL_WRAPPERS = new Set(['sdt', 'customXml']);

/** The rows and grid positions of a table, or null when its grid cannot place them. */
function readShape(table: OoxmlElement, pasteRows: boolean): TableShape | null {
  let hasWrappedCells = false;
  const properties = wmlChildNamed(table, 'tblPr');
  const grid = wmlChildNamed(table, 'tblGrid');
  if (!grid) return null;
  const left = indentOf(properties);
  if (left === null) return null;
  const positions = [left];
  for (const column of grid.children) {
    if (!isWmlGridCol(column)) continue;
    const width = readTwipsMeasure(wmlAttributeValue(column, 'w'));
    if (width === null || width <= 0) return null;
    // `ST_TwipsMeasure` is whole twips: a universal measure rounds to one.
    positions.push(positions.at(-1)! + Math.max(1, Math.round(width)));
  }
  const rows: RowShape[] = [];
  for (const node of table.children) {
    if (!isElement(node)) continue;
    const row: OoxmlElement = node;
    const wmlName = row.namespaceUri === WML_NAMESPACE_URI ? row.localName : '';
    if (wmlName === 'tblPr' || wmlName === 'tblGrid') continue;
    // A row inside a wrapper (a content control, custom XML) or a foreign child: no merge.
    if (wmlName !== 'tr') return null;
    // A row with its own indent sits apart from its table's left edge.
    const exception = wmlChildNamed(row, 'tblPrEx');
    if (exception && wmlChildNamed(exception, 'tblInd')) return null;
    const trPr = wmlChildNamed(row, 'trPr');
    const before = wholeCount(valOf(trPr, 'gridBefore'), 0);
    const after = wholeCount(valOf(trPr, 'gridAfter'), 0);
    if (before === null || after === null) return null;
    let column = before;
    const cellEdges: (number | undefined)[] = [positions[before]];
    const children = pasteRows ? tableContentChildren(row.children) : row.children;
    hasWrappedCells ||= children !== row.children;
    for (const child of children) {
      if (!isElement(child)) continue;
      if (child.namespaceUri !== WML_NAMESPACE_URI || CELL_WRAPPERS.has(child.localName))
        return null;
      if (!isWmlElement(child, 'tc')) continue; // Row properties and range markup stay as they are.
      const span = wholeCount(valOf(wmlChildNamed(child, 'tcPr'), 'gridSpan'), 1);
      if (span === null || span < 1) return null;
      column += span;
      cellEdges.push(positions[column]);
    }
    const end = positions[column + after];
    if (cellEdges.length < 2 || end === undefined || cellEdges.includes(undefined)) return null;
    rows.push({ row, start: left, cellEdges: cellEdges as number[], end });
  }
  return rows.length === 0 ? null : { properties, rows, hasWrappedCells };
}

/** WML children of a property container by local name; a repeated name keeps its last. */
function propertyMap(container: OoxmlElement | undefined): Map<string, OoxmlElement> {
  const map = new Map<string, OoxmlElement>();
  for (const child of container?.children ?? []) {
    if (isElement(child) && child.namespaceUri === WML_NAMESPACE_URI)
      map.set(child.localName, child);
  }
  return map;
}

function wmlAttribute(
  localName: string,
  value: string,
  wml: WmlFreshNamespaceContext
): OoxmlAttribute {
  return {
    kind: localName === 'val' ? 'wmlVal' : 'genericExtension',
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    prefix: wml.attributePrefix,
    value,
  } as OoxmlAttribute;
}

function leaf(
  localName: string,
  values: readonly (readonly [string, string])[],
  nextId: () => string,
  wml: WmlFreshNamespaceContext,
  children: readonly OoxmlNode[] = []
): OoxmlElement {
  const attributes = values.map(([name, value]) => wmlAttribute(name, value, wml));
  return freshWmlElement(localName, nextId, wml, attributes, children);
}

/** `existing` when it already holds exactly `values`, else a fresh leaf with them. */
function leafKeeping(
  existing: OoxmlElement | undefined,
  localName: string,
  values: readonly (readonly [string, string])[],
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlElement {
  if (
    existing &&
    existing.children.length === 0 &&
    existing.attributes.length === values.length &&
    values.every(([name, value]) => wmlAttributeValue(existing, name) === value)
  ) {
    return existing;
  }
  return leaf(localName, values, nextId, wml);
}

/**
 * The value a table property has when the table states none, written out so a row exception can
 * restate it. Null when the default comes from somewhere a row exception cannot see.
 */
function statedDefault(
  localName: string,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlElement | null {
  switch (localName) {
    case 'jc':
      return leaf('jc', [['val', 'left']], nextId, wml);
    case 'tblCellSpacing':
      return leaf(
        'tblCellSpacing',
        [
          ['w', '0'],
          ['type', 'dxa'],
        ],
        nextId,
        wml
      );
    case 'shd':
      return leaf(
        'shd',
        [
          ['val', 'clear'],
          ['color', 'auto'],
          ['fill', 'auto'],
        ],
        nextId,
        wml
      );
    case 'tblLayout':
      return leaf('tblLayout', [['type', 'autofit']], nextId, wml);
    case 'tblBorders':
      return leaf(
        'tblBorders',
        [],
        nextId,
        wml,
        BORDER_SIDES.map((side) =>
          leaf(
            side,
            [
              ['val', 'none'],
              ['sz', '0'],
              ['space', '0'],
              ['color', 'auto'],
            ],
            nextId,
            wml
          )
        )
      );
    default:
      return null;
  }
}

/** Whether the tables differ in a property that only the whole table can state. */
function tableOnlyPropertiesDiffer(first: TableShape, second: TableShape): boolean {
  const left = propertyMap(first.properties);
  const right = propertyMap(second.properties);
  if (left.has('tblPrChange') || right.has('tblPrChange')) return true;
  for (const name of new Set([...left.keys(), ...right.keys()])) {
    if (GRID_OR_HINT_PROPERTIES.has(name) || EXCEPTION_PROPERTIES.includes(name)) continue;
    const a = left.get(name);
    const b = right.get(name);
    if (!a || !b || !ooxmlTreesEqual(a, b)) return true;
  }
  // Unknown or foreign children of either `tblPr` must match too.
  const foreign = (shape: TableShape) =>
    (shape.properties?.children ?? []).filter(
      (child) => isElement(child) && child.namespaceUri !== WML_NAMESPACE_URI
    );
  const fa = foreign(first);
  const fb = foreign(second);
  return fa.length !== fb.length || fa.some((node, index) => !ooxmlTreesEqual(node, fb[index]!));
}

interface Builder {
  readonly nextId: () => string;
  readonly wml: WmlFreshNamespaceContext;
  readonly boundaries: readonly number[];
  readonly indexOf: ReadonlyMap<number, number>;
}

function setChild(
  container: OoxmlElement,
  order: readonly string[],
  name: string,
  node: OoxmlElement | null
): OoxmlElement {
  const result = patchPropertyChild(container, node, order, name);
  return result.ok ? result.container : container;
}

/** `trPr` with `count` grid columns of `width` twips under `name` and `widthName`, or neither. */
function withSkip(
  trPr: OoxmlElement,
  name: string,
  widthName: string,
  count: number,
  width: number,
  builder: Builder
): OoxmlElement {
  const { nextId, wml } = builder;
  const columns =
    count > 0
      ? leafKeeping(wmlChildNamed(trPr, name), name, [['val', String(count)]], nextId, wml)
      : null;
  const widthLeaf =
    count > 0
      ? leafKeeping(
          wmlChildNamed(trPr, widthName),
          widthName,
          [
            ['w', String(width)],
            ['type', 'dxa'],
          ],
          nextId,
          wml
        )
      : null;
  return setChild(
    setChild(trPr, CT_TRPR_SEQUENCE, name, columns),
    CT_TRPR_SEQUENCE,
    widthName,
    widthLeaf
  );
}

/** `cell` spanning `span` grid columns. */
function withSpan(cell: OoxmlElement, span: number, builder: Builder): OoxmlElement {
  const tcPr = wmlChildNamed(cell, 'tcPr');
  if (!tcPr && span === 1) return cell;
  const base = tcPr ?? leaf('tcPr', [], builder.nextId, builder.wml);
  const spanLeaf =
    span > 1
      ? leafKeeping(
          wmlChildNamed(base, 'gridSpan'),
          'gridSpan',
          [['val', String(span)]],
          builder.nextId,
          builder.wml
        )
      : null;
  const next = withRecordedProperties(
    base,
    setChild(base, CT_TCPR_SEQUENCE, 'gridSpan', spanLeaf),
    builder.nextId
  );
  if (next === tcPr) return cell;
  const rest = cell.children.filter((node) => !isWmlElement(node, 'tcPr'));
  return Object.freeze({ ...cell, children: [next, ...rest] }) as OoxmlElement;
}

/** The row with its grid columns, spans, and (for the second table) row exceptions rewritten. */
function rebuiltRow(
  shape: RowShape,
  exceptions: readonly OoxmlElement[],
  builder: Builder
): OoxmlElement {
  const { nextId, wml, boundaries, indexOf } = builder;
  const { row, cellEdges } = shape;
  const at = (position: number) => indexOf.get(position)!;
  const first = cellEdges[0]!;
  const last = cellEdges.at(-1)!;
  const ownTrPr = wmlChildNamed(row, 'trPr');
  let trPr = ownTrPr ?? leaf('trPr', [], nextId, wml);
  trPr = withSkip(trPr, 'gridBefore', 'wBefore', at(first), first - boundaries[0]!, builder);
  trPr = withSkip(
    trPr,
    'gridAfter',
    'wAfter',
    boundaries.length - 1 - at(last),
    boundaries.at(-1)! - last,
    builder
  );
  // Row alignment follows the alignment exception, so the row sits where its table sat.
  const jc = exceptions.find((node) => node.localName === 'jc');
  if (jc)
    trPr = setChild(trPr, CT_TRPR_SEQUENCE, 'jc', cloneWithNewIds(jc, nextId) as OoxmlElement);
  const ownException = wmlChildNamed(row, 'tblPrEx');
  let tblPrEx = ownException;
  for (const node of exceptions) {
    tblPrEx = setChild(
      tblPrEx ?? leaf('tblPrEx', [], nextId, wml),
      CT_TBLPREX_SEQUENCE,
      node.localName,
      node
    );
  }
  const children: OoxmlNode[] = [];
  if (tblPrEx) children.push(tblPrEx);
  if (ownTrPr || trPr.children.length > 0) children.push(trPr);
  let cellIndex = 0;
  for (const child of row.children) {
    if (child === ownTrPr || child === ownException) continue;
    if (!isWmlElement(child, 'tc')) {
      children.push(child);
      continue;
    }
    const span = at(cellEdges[cellIndex + 1]!) - at(cellEdges[cellIndex]!);
    cellIndex += 1;
    children.push(withSpan(child, span, builder));
  }
  const same =
    children.length === row.children.length &&
    children.every((node, index) => node === row.children[index]);
  return same ? row : (Object.freeze({ ...row, children }) as OoxmlElement);
}

/** The row exceptions a row of the second table needs, or null when one cannot be stated. */
function exceptionsFor(
  first: TableShape,
  second: TableShape,
  row: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlElement[] | null {
  const own = wmlChildNamed(row, 'tblPrEx');
  if (own && wmlChildNamed(own, 'tblPrExChange')) return null;
  const target = propertyMap(first.properties);
  const source = propertyMap(second.properties);
  const ownMap = propertyMap(own);
  for (const [name, node] of ownMap) source.set(name, node);
  const styled = target.has('tblStyle');
  const result: OoxmlElement[] = [];
  for (const name of EXCEPTION_PROPERTIES) {
    const a = target.get(name);
    const b = source.get(name);
    if (b) {
      if (a && ooxmlTreesEqual(a, b)) continue;
      // The row's own exception already states it; a table property moves to each row.
      result.push(ownMap.get(name) === b ? b : (cloneWithNewIds(b, nextId) as OoxmlElement));
      continue;
    }
    if (!a) continue;
    // The second table leaves this property to its style: a named style can supply any value.
    if (styled) return null;
    const stated = statedDefault(name, nextId, wml);
    if (!stated) return null;
    result.push(stated);
  }
  return result;
}

/** The merged table's rows, grid, and dirty row ids. */
export interface UnionGridMerge {
  readonly table: OoxmlElement;
  readonly created: readonly string[];
  readonly dirty: readonly string[];
}

/**
 * `first` with the rows of `second` after its own, on one grid that keeps every column position
 * of both, or null when the tables must stay apart.
 */
export function mergeOnUnionGrid(
  first: OoxmlElement,
  second: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext,
  mode: 'join' | 'pasteRows' = 'join'
): UnionGridMerge | null {
  const a = readShape(first, mode === 'pasteRows');
  const b = readShape(second, mode === 'pasteRows');
  if (!a || !b || tableOnlyPropertiesDiffer(a, b)) return null;
  if (a.hasWrappedCells || b.hasWrappedCells) {
    // Paste complete rows unchanged only when w:tblGrid (CT_TblGrid, §17.4.48)
    // and w:tblPr (CT_TblPr, §17.4.59) agree. Rebuilding direct cells would
    // skip the ones inside w:customXml or w:sdt and shift later columns.
    const shell = (table: OoxmlElement) =>
      ({
        ...table,
        children: table.children.filter((child) => !isWmlElement(child, 'tr')),
      }) as OoxmlElement;
    if (!ooxmlTreesEqual(shell(first), shell(second))) return null;
    const table = Object.freeze({
      ...first,
      children: [...first.children, ...b.rows.map(({ row }) => row)],
    }) as OoxmlElement;
    return { table, dirty: [], created: [] };
  }
  const positions = new Set<number>();
  for (const shape of [...a.rows, ...b.rows]) {
    positions.add(shape.start);
    for (const edge of shape.cellEdges) positions.add(edge);
    positions.add(shape.end);
  }
  const boundaries = [...positions].sort((x, y) => x - y);
  const columns = boundaries.length - 1;
  if (
    columns < 1 ||
    columns > Math.max(MAX_MERGED_COLUMNS, countGridColumns(first), countGridColumns(second))
  ) {
    return null;
  }
  const exceptions = b.rows.map((shape) => exceptionsFor(a, b, shape.row, nextId, wml));
  if (exceptions.some((entry) => entry === null)) return null;
  const builder: Builder = {
    nextId,
    wml,
    boundaries,
    indexOf: new Map(boundaries.map((position, index) => [position, index])),
  };
  const rows = [
    ...a.rows.map((shape) => rebuiltRow(shape, [], builder)),
    ...b.rows.map((shape, index) => rebuiltRow(shape, exceptions[index]!, builder)),
  ];
  const created: string[] = [];
  const grid = wmlChildNamed(first, 'tblGrid')!;
  const oldColumns = grid.children.filter(isWmlGridCol) as OoxmlElement[];
  const gridChildren: OoxmlNode[] = grid.children.filter((child) => !isWmlGridCol(child));
  for (let index = 0; index < columns; index += 1) {
    const width = String(boundaries[index + 1]! - boundaries[index]!);
    const old = oldColumns[index];
    if (old && wmlAttributeValue(old, 'w') === width) gridChildren.push(old);
    else {
      const fresh = leaf('gridCol', [['w', width]], nextId, wml);
      const kept = old ? (Object.freeze({ ...fresh, id: old.id }) as OoxmlElement) : fresh;
      if (!old) created.push(fresh.id);
      gridChildren.push(kept);
    }
  }
  const newGrid = Object.freeze({ ...grid, children: gridChildren }) as OoxmlElement;
  const children = first.children
    .filter((child) => !isWmlElement(child, 'tr'))
    .map((child) => (child === grid ? newGrid : child));
  const table = Object.freeze({ ...first, children: [...children, ...rows] }) as OoxmlElement;
  const sources = [...a.rows, ...b.rows];
  const dirty = rows.filter((row, index) => row !== sources[index]!.row).map((row) => row.id);
  return { table, created, dirty };
}

function countGridColumns(table: OoxmlElement): number {
  const grid = wmlChildNamed(table, 'tblGrid');
  return grid ? grid.children.filter(isWmlGridCol).length : 0;
}
