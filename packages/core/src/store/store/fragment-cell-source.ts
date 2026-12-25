// What each selected cell takes when rich content is pasted over a cell rectangle (`w:tc`,
// CT_Tc, ECMA-376 Part 1 §17.4.65).
//
// Paragraphs (`w:p`, §17.3.1.22) fill the rectangle row by row: paragraph `row` of the
// fragment goes into every cell of that rectangle row. A paragraph with tab characters
// (`w:tab`, §17.3.3.32) fills that row column by column instead, one part between tabs per
// cell, as tab-separated plain text does (`fragment-paragraph-columns.ts`). The columns
// repeat when the rectangle is wider than the widest paragraph; a cell past the end of a
// shorter paragraph is left empty. A final empty paragraph ends the last row and adds none.
// A table (`w:tbl`, CT_Tbl, §17.4.37) fills it cell by cell: the cell at rectangle row `r`, column `c` takes the paragraphs of
// source cell (`r` mod rows, `c` mod columns), so a smaller table repeats and a larger one is
// cut off at the rectangle. The target cell keeps its own cell properties and the mark of its
// last paragraph; only the content moves.
//
// A table fills cells only when its grid is plain: every row (`w:tr`, CT_Row, §17.4.78) has
// the same number of cells, no row skips grid columns (`w:gridBefore` §17.4.15, `w:gridAfter`
// §17.4.14), no cell spans columns (`w:gridSpan` §17.4.17) or rows (`w:vMerge` §17.4.84), and
// every cell holds only paragraphs. Empty paragraphs after the table are ignored. Any other
// fragment returns null, and the paste keeps its text lane.

import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { createNodeIdAllocator } from '../package/ooxml-edit.ts';
import { CHART_RELATIONSHIP_TYPE } from '../package/chart-edit/data.ts';
import { CHARTEX_RELATIONSHIP_TYPE } from '../package/chartex-parts.ts';
import type { RelationshipRecord } from '../package/relationships.ts';
import { commentMarkerId, fragmentCommentsPart } from './clipboard-fragment-comments.ts';
import { relationshipIdsIn, R_NS } from './clipboard-fragment-closure.ts';
import { withRewrittenAttribute } from './clipboard-fragment-identifiers.ts';
import { completeClipboardSteps, rewriteBlocksSteps } from './clipboard-fragment-walk.ts';
import { withFreshIds } from '../package/hf-lifecycle-shell.ts';
import { emptyColumnOf, paragraphColumns } from './fragment-paragraph-columns.ts';

/** The blocks that the cell at a rectangle row and column takes. */
export type FragmentCellSource = (row: number, column: number) => readonly OoxmlNode[];

/** How a fragment fills a rectangle: row by row (paragraphs) or cell by cell (a table). */
export interface FragmentCellFill {
  readonly shape: 'paragraphs' | 'table';
  /** The widest row, in columns: parts between tabs, or source table cells. */
  readonly columns: number;
  readonly source: FragmentCellSource;
}

function elementChildren(node: OoxmlNode, localName: string): OoxmlNode[] {
  if (node.kind === 'textValue') return [];
  return node.children.filter(
    (child) => child.kind !== 'textValue' && child.localName === localName
  );
}

function valueOf(node: OoxmlNode): string | undefined {
  if (node.kind === 'textValue') return undefined;
  return node.attributes.find((entry) => entry.localName === 'val')?.value;
}

/** Whether a row skips grid columns before or after its cells. */
function rowSkipsColumns(row: OoxmlNode): boolean {
  for (const trPr of elementChildren(row, 'trPr')) {
    if (elementChildren(trPr, 'gridBefore').some((node) => Number(valueOf(node) ?? 0) > 0)) {
      return true;
    }
    if (elementChildren(trPr, 'gridAfter').some((node) => Number(valueOf(node) ?? 0) > 0)) {
      return true;
    }
  }
  return false;
}

/** Whether a cell spans columns or takes part in a vertical merge. */
function cellMerges(cell: OoxmlNode): boolean {
  for (const tcPr of elementChildren(cell, 'tcPr')) {
    if (elementChildren(tcPr, 'gridSpan').some((node) => Number(valueOf(node) ?? 1) > 1)) {
      return true;
    }
    // A `w:vMerge` without a value continues a merge; with `restart` it starts one.
    if (elementChildren(tcPr, 'vMerge').length > 0) return true;
  }
  return false;
}

/** The paragraphs of a cell, or null when it holds a table or another block. */
function cellParagraphs(cell: OoxmlNode): OoxmlNode[] | null {
  if (cell.kind === 'textValue') return null;
  const paragraphs: OoxmlNode[] = [];
  for (const child of cell.children) {
    if (child.kind === 'paragraph') paragraphs.push(child);
    else if (child.kind === 'textValue' || child.localName !== 'tcPr') return null;
  }
  return paragraphs.length > 0 ? paragraphs : null;
}

function tableCellGrid(table: OoxmlNode): OoxmlNode[][][] | null {
  if (table.kind === 'textValue') return null;
  const grid: OoxmlNode[][][] = [];
  for (const child of table.children) {
    if (child.kind === 'tableRow') {
      if (rowSkipsColumns(child)) return null;
      const row: OoxmlNode[][] = [];
      for (const cell of child.children) {
        if (cell.kind === 'tableCell') {
          if (cellMerges(cell)) return null;
          const paragraphs = cellParagraphs(cell);
          if (!paragraphs) return null;
          row.push(paragraphs);
        } else if (cell.localName !== 'trPr') return null;
      }
      grid.push(row);
    } else if (
      child.kind === 'textValue' ||
      (child.localName !== 'tblPr' && child.localName !== 'tblGrid')
    ) {
      return null;
    }
  }
  if (grid.length === 0 || grid[0]!.length === 0) return null;
  const columns = grid[0]!.length;
  return grid.every((row) => row.length === columns) ? grid : null;
}

/** A paragraph with no content: at most its properties. */
function isEmptyParagraph(node: OoxmlNode): boolean {
  return node.kind === 'paragraph' && node.children.every((child) => child.localName === 'pPr');
}

/**
 * How a fragment's top-level blocks fill a cell rectangle, or null when they cannot: blocks
 * that mix paragraphs with other content, several tables, or a table whose grid is not plain.
 */
export function fragmentCellFill(blocks: readonly OoxmlNode[]): FragmentCellFill | null {
  if (blocks.length === 0) return null;
  if (blocks.every((block) => block.kind === 'paragraph')) {
    // A final empty paragraph is the paragraph break that ends the last row, as one final
    // line break is in plain text: a copy that ends at the start of the next paragraph holds it.
    const lines =
      blocks.length > 1 && isEmptyParagraph(blocks[blocks.length - 1]!)
        ? blocks.slice(0, -1)
        : blocks;
    // Split once: the same parts serve the size count and the copies.
    const rows = lines.map(paragraphColumns);
    const width = rows.reduce((widest, columns) => Math.max(widest, columns.length), 1);
    return {
      shape: 'paragraphs',
      columns: width,
      source: (row, column) => {
        const index = row % rows.length;
        return [rows[index]![column % width] ?? emptyColumnOf(lines[index]!)];
      },
    };
  }
  // A body cannot end with a table, so a copied table carries an empty paragraph after it.
  const content = blocks.filter((block, index) => index === 0 || !isEmptyParagraph(block));
  if (content.length !== 1 || content[0]!.kind !== 'table') return null;
  const grid = tableCellGrid(content[0]!);
  if (!grid) return null;
  return {
    shape: 'table',
    columns: grid.reduce((widest, cells) => Math.max(widest, cells.length), 1),
    source: (row, column) => {
      const cells = grid[row % grid.length]!;
      return cells[column % cells.length]!;
    },
  };
}

/** A fragment with one copy of the source content per target cell, in target order. */
export interface CellExpandedFragment {
  readonly pkg: OoxmlPackage;
  /** How many top-level blocks of `pkg` each target cell takes, in target order. */
  readonly counts: readonly number[];
  /** Distinct chart copies to charge and merge for each target cell. */
  readonly chartCells: ReadonlyMap<RelationshipRecord, number>;
}

// c:chart/@r:id (CT_RelId, ECMA-376 Part 1 §21.2.2.26) names
// editable chart data. Reuse references within a cell, but give each
// additional cell its own relationship. Copy no parts before the budget check.
function cellResources(pkg: OoxmlPackage, body: readonly OoxmlNode[]) {
  const records = pkg.relationships.get(pkg.mainDocumentPart) ?? [];
  const charts = new Map(
    records
      .filter(
        (r) =>
          r.targetMode === 'Internal' &&
          (r.type === CHART_RELATIONSHIP_TYPE || r.type === CHARTEX_RELATIONSHIP_TYPE)
      )
      .map((r) => [r.id, r])
  );
  // Keep the original w:commentRangeStart, w:commentRangeEnd (CT_MarkupRange,
  // ECMA-376 Part 1 §§17.13.4.4, 17.13.4.3) and w:commentReference (CT_Markup,
  // §17.13.4.5) together once. Repetition reuses the same source nodes. Two
  // distinct markers with equal ids must still go through whole-range validation.
  const copiedMarks = fragmentCommentsPart(pkg) ? new WeakSet<OoxmlNode>() : null;
  const chartCells = new Map<RelationshipRecord, number>();
  const added: RelationshipRecord[] = [];
  let used: Set<string> | undefined;
  let hint = 1;
  function copy(source: readonly OoxmlNode[], cell: number) {
    if (!charts.size && !copiedMarks) return source;
    const aliases = new Map<string, string>();
    return completeClipboardSteps(
      rewriteBlocksSteps(source, (node) => {
        if (copiedMarks && commentMarkerId(node) !== null) {
          if (copiedMarks.has(node)) return null;
          copiedMarks.add(node);
        }
        if (node.localName !== 'chart') return node;
        const id = node.attributes.find(
          (a) => a.namespaceUri === R_NS && a.localName === 'id'
        )?.value;
        const record = id && charts.get(id);
        if (!record) return node;
        if (!chartCells.has(record)) chartCells.set(record, cell);
        if (chartCells.get(record) === cell) return node;
        let alias = aliases.get(record.id);
        if (!alias) {
          if (!used) {
            used = relationshipIdsIn(body);
            for (const item of records) used.add(item.id);
          }
          do alias = 'rId' + hint++;
          while (used.has(alias));
          aliases.set(record.id, alias);
          const copy = { ...record, id: alias, order: records.length + added.length };
          added.push(copy);
          chartCells.set(copy, cell);
        }
        return withRewrittenAttribute(node, R_NS, 'id', alias);
      })
    );
  }
  return {
    copy,
    chartCells,
    relationships: () =>
      added.length
        ? new Map(pkg.relationships).set(pkg.mainDocumentPart, [...records, ...added])
        : pkg.relationships,
  };
}

/**
 * The fragment with its body replaced by one copy of each target cell's source content, so
 * the merge renumbers every copy: each cell then holds its own revision, bookmark, and
 * drawing ids (`w:ins` `w:id`, §17.13.5.18; `wp:docPr/@id`), never a repeat. Null when the
 * fragment cannot fill cells; `over-budget` when the copies hold more than `maxNodes` nodes.
 */
export function expandedForCells(
  pkg: OoxmlPackage,
  cells: readonly { readonly row: number; readonly column?: number }[],
  maxNodes: number
): CellExpandedFragment | 'over-budget' | null {
  const part = pkg.parts.get(pkg.mainDocumentPart);
  const root = part?.root;
  if (!part || !root || root.kind !== 'document') return null;
  const body = root.children.find((child) => child.kind === 'body');
  if (!body || body.kind !== 'body') return null;
  const isSectPr = (node: OoxmlNode) => node.kind === 'generic' && node.localName === 'sectPr';
  const fill = fragmentCellFill(body.children.filter((child) => !isSectPr(child)));
  if (!fill) return null;
  // Count before copying: the copies must fit the insert budget, so a large rectangle cannot
  // multiply a large fragment into an allocation past it.
  const sizes = new Map<OoxmlNode, number>();
  let total = 0;
  for (const cell of cells) {
    for (const block of fill.source(cell.row, cell.column ?? 0)) {
      let size = sizes.get(block);
      if (size === undefined) sizes.set(block, (size = boundedNodeCount(block, maxNodes)));
      total += size;
      if (total > maxNodes) return 'over-budget';
    }
  }
  const nextId = createNodeIdAllocator(part, 'paste');
  const resources = cellResources(pkg, body.children);
  const copies: OoxmlNode[] = [];
  const counts: number[] = [];
  for (const cell of cells) {
    const source = fill.source(cell.row, cell.column ?? 0);
    for (const block of resources.copy(source, counts.length))
      copies.push(withFreshIds(block, nextId));
    counts.push(source.length);
  }
  const nextBody = { ...body, children: [...copies, ...body.children.filter(isSectPr)] };
  const nextRoot = {
    ...root,
    children: root.children.map((child) => (child === body ? nextBody : child)),
  } as OoxmlNode;
  const parts = new Map(pkg.parts);
  parts.set(pkg.mainDocumentPart, { ...part, root: nextRoot } as OoxmlPart);
  return {
    pkg: { ...pkg, parts, relationships: resources.relationships() },
    counts,
    chartCells: resources.chartCells,
  };
}

/** The nodes under and including `node`, stopping once past `limit`. */
function boundedNodeCount(node: OoxmlNode, limit: number): number {
  let count = 0;
  const pending: OoxmlNode[] = [node];
  while (pending.length > 0 && count <= limit) {
    const next = pending.pop()!;
    count += 1;
    if (next.kind !== 'textValue') for (const child of next.children) pending.push(child);
  }
  return count;
}
