/**
 * The table grid beside a suggested cell format: `w:tblGrid/w:tblGridChange`
 * (`CT_TblGridChange`, ECMA-376 Part 1 §17.13.5.33) holds the grid (`w:tblGrid`, §17.4.48)
 * from before a suggestion.
 *
 * A fill, a border or a vertical alignment changes no column, so its record repeats the grid
 * that the table has. A reader that rejects a `w:tcPrChange` (§17.13.5.36) in a table without
 * that record can lay the grid out again from the restored cells, and add columns and spans
 * that nobody proposed.
 *
 * The record says nothing that the table does not say, so the tree does not hold it. A save
 * writes it and a read takes it away, under the same condition. It therefore always names the
 * columns that the table has when it is saved, whoever changed them, and it is no suggestion
 * that a person can decide. A record of other columns is one, and stays as its writer left it.
 *
 * A record of a width, a span, or the properties of a row or the table can be about the grid
 * too. A table with one gets no record from a save, and a read keeps the one it has. That
 * includes a cell whose width one person changed while another suggested its format.
 */
import { repairedPropertyChildren } from './ooxml-property-order.ts';
import { cachedNamespaceSummary } from './ooxml-serialize-cache.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlTableRowNode,
} from './ooxml-tree.ts';

const isNamed = (node: OoxmlNode | undefined, name: string): node is OoxmlElement =>
  node !== undefined &&
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  node.localName === name;

const namedIn = (children: readonly OoxmlNode[], name: string): OoxmlElement | undefined => {
  for (const child of children) if (isNamed(child, name)) return child;
  return undefined;
};

/** More attributes than a column or a cell width can have. The file sets their number. */
const MAX_ATTRIBUTES = 16;
const isLeaf = (node: OoxmlElement): boolean =>
  node.children.length === 0 && node.attributes.length <= MAX_ATTRIBUTES;

/** Whether two elements without content state the same thing. */
function sameLeaf(left: OoxmlElement | undefined, right: OoxmlElement | undefined): boolean {
  if (!left || !right) return left === right;
  return (
    isLeaf(left) &&
    isLeaf(right) &&
    left.localName === right.localName &&
    left.namespaceUri === right.namespaceUri &&
    left.attributes.length === right.attributes.length &&
    left.attributes.every((attribute) =>
      right.attributes.some(
        (other) =>
          other.namespaceUri === attribute.namespaceUri &&
          other.localName === attribute.localName &&
          other.value === attribute.value
      )
    )
  );
}

/** The cell properties that lay out the grid (`CT_TcPrBase`, §17.4.69). */
const GEOMETRY = ['tcW', 'gridSpan', 'hMerge', 'vMerge'] as const;
/** What can hold the rows of a table and the cells of a row (§17.5.2.30, §17.5.2.32). */
const WRAPPERS: ReadonlySet<string> = new Set(['sdt', 'sdtContent', 'customXml']);

/** The children of an element as a save writes them. */
const repaired = (node: OoxmlElement): readonly OoxmlNode[] =>
  repairedPropertyChildren(node.namespaceUri, node.localName, node.children);

/** Formatting that can be about the grid too. */
const WIDER = 'wider';
/** What is suggested: the first record of a cell format, {@link WIDER}, or no formatting. */
type SuggestedFormat = OoxmlElement | typeof WIDER | undefined;

/** The format suggested in a cell. Collaborators can leave two `w:tcPr`, which a save merges. */
function formatOfCell(cell: OoxmlElement): SuggestedFormat {
  const container = namedIn(repaired(cell), 'tcPr');
  if (!container || !namedIn(container.children, 'tcPrChange')) return undefined;
  const properties = repaired(container);
  const record = namedIn(properties, 'tcPrChange')!;
  const former = namedIn(record.children, 'tcPr')?.children ?? [];
  return GEOMETRY.every((name) => sameLeaf(namedIn(properties, name), namedIn(former, name)))
    ? record
    : WIDER;
}

function formatIn(nodes: readonly OoxmlNode[]): SuggestedFormat {
  let first: OoxmlElement | undefined;
  for (const node of nodes) {
    if (node.kind === 'textValue' || node.namespaceUri !== WML_NAMESPACE_URI) continue;
    const { localName } = node;
    let found: SuggestedFormat;
    if (node.kind === 'tableRow') found = formatOfRow(node);
    else if (localName === 'tr' || WRAPPERS.has(localName)) found = formatIn(node.children);
    else if (localName === 'tc') found = formatOfCell(node);
    else if (localName === 'tblPrEx' || localName === 'trPr')
      found = namedIn(node.children, `${localName}Change`) && WIDER;
    if (found === WIDER) return WIDER;
    first ??= found;
  }
  return first;
}

const ROW_FORMATS: ReadonlySet<string> = new Set(['tcPrChange', 'trPrChange', 'tblPrExChange']);

/**
 * Whether `node` is a record that {@link formatIn} looks for in a row. The namespace walk that
 * starts a save asks this of each element, so that a save reads only the rows that have one.
 */
export const isRowFormatRecord = (node: OoxmlElement): boolean =>
  ROW_FORMATS.has(node.localName) && node.namespaceUri === WML_NAMESPACE_URI;

// A save comes back to every row of a table, and an edit keeps the rows it does not touch.
const rowFormats = new WeakMap<OoxmlTableRowNode, { readonly format: SuggestedFormat }>();

const hasNoFormat = (row: OoxmlTableRowNode): boolean =>
  cachedNamespaceSummary(row)?.hasRowFormat === false;

function formatOfRow(row: OoxmlTableRowNode): SuggestedFormat {
  if (hasNoFormat(row)) return undefined;
  let known = rowFormats.get(row);
  if (!known) rowFormats.set(row, (known = { format: formatIn(row.children) }));
  return known.format;
}

/** The most elements that {@link formatOfCell} reads the children of. */
const CELL_READS = 4 + 1 + 1 + 2 * GEOMETRY.length;

/**
 * Read what the grid record of a table needs from `row`, so that the table finds it later.
 * Returns the most elements that this read: none when the row suggests no format, or when an
 * earlier save read it.
 *
 * @internal For a save in steps, which cannot read all rows of a long table in one step.
 */
export function readRowForGridRecord(row: OoxmlTableRowNode): number {
  if (hasNoFormat(row) || rowFormats.has(row)) return 0;
  formatOfRow(row);
  return 1 + CELL_READS * row.children.length;
}

/**
 * The `w:id` of the first `w:tcPrChange` in the table with these children, when the formats of
 * cells are the only formatting suggested in it. A record of its properties, of a row's
 * properties or of a cell's width or span can be about the grid too, and gives `undefined`.
 */
function cellFormatId(children: readonly OoxmlNode[]): OoxmlAttribute | undefined {
  const format = formatIn(children);
  if (!format || format === WIDER) return undefined;
  for (const child of children)
    if (isNamed(child, 'tblPr') && namedIn(child.children, 'tblPrChange')) return undefined;
  return format.attributes.find(
    (attribute) => attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === 'id'
  );
}

/** The only `w:tblGrid` among the children of a table. */
function onlyGrid(children: readonly OoxmlNode[]): OoxmlElement | undefined {
  let grid: OoxmlElement | undefined;
  for (const child of children) {
    if (!isNamed(child, 'tblGrid')) continue;
    if (grid) return undefined;
    grid = child;
  }
  return grid;
}

/** These children of a grid when they are columns that a record can repeat, and nothing else. */
const columnsOnly = (children: readonly OoxmlNode[]): readonly OoxmlElement[] | undefined =>
  children.length > 0 &&
  children.every((child): child is OoxmlElement => isNamed(child, 'gridCol') && isLeaf(child))
    ? children
    : undefined;

const withGrid = (
  children: readonly OoxmlNode[],
  grid: OoxmlElement,
  content: readonly OoxmlNode[]
): readonly OoxmlNode[] =>
  children.map((child) =>
    child === grid ? ({ ...grid, children: content } as OoxmlElement) : child
  );

/**
 * The children of a WML `w:tbl` as a save writes them: a table with a suggested cell format
 * gets a record that repeats its grid. `children` itself when it needs none.
 *
 * The record takes the revision id of the first cell format, as the cells of one row share an
 * id. The markup of a table then depends on that table alone.
 */
function withRepeatedGridRecord(children: readonly OoxmlNode[]): readonly OoxmlNode[] {
  const id = cellFormatId(children);
  const grid = id && onlyGrid(children);
  const columns = grid && columnsOnly(grid.children);
  if (!columns) return children;
  const element = (localName: string, content: Partial<OoxmlElement>): OoxmlElement =>
    ({
      id: `${grid.id}.${localName}`,
      kind: 'generic',
      namespaceUri: WML_NAMESPACE_URI,
      localName,
      namespaceBindings: [],
      attributes: [],
      children: [],
      ...content,
    }) as OoxmlElement;
  const former = element('tblGrid', { children: columns });
  const record = element('tblGridChange', { attributes: [id], children: [former] });
  return withGrid(children, grid, [...columns, record]);
}

/**
 * `children` of `node` as a save writes them; see {@link repairedPropertyChildren} and
 * {@link withRepeatedGridRecord}.
 */
export function savedChildren(
  node: OoxmlElement,
  children: readonly OoxmlNode[]
): readonly OoxmlNode[] {
  const { namespaceUri, localName } = node;
  return localName === 'tbl' && namespaceUri === WML_NAMESPACE_URI
    ? withRepeatedGridRecord(children)
    : repairedPropertyChildren(namespaceUri, localName, children);
}

/**
 * The children of a WML `w:tbl` as a read gives them: without the record that
 * {@link withRepeatedGridRecord} writes, or `children` itself.
 */
export function withoutRepeatedGridRecord(children: readonly OoxmlNode[]): readonly OoxmlNode[] {
  const grid = onlyGrid(children);
  const record = grid && namedIn(grid.children, 'tblGridChange');
  if (!record) return children;
  const columns = columnsOnly(grid.children.filter((child) => child !== record));
  const [former, ...others] = record.children;
  if (!columns || !isNamed(former, 'tblGrid') || others.length > 0) return children;
  const repeated = columnsOnly(former.children);
  if (
    columns.length !== repeated?.length ||
    !columns.every((column, index) => sameLeaf(column, repeated[index])) ||
    !cellFormatId(children)
  )
    return children;
  return withGrid(children, grid, columns);
}
