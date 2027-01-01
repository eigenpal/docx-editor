// Row insertion and deletion as suggestions.
//
// A suggested row is one tracked change: the `w:ins` or `w:del` in its `w:trPr` (`CT_TrPr`,
// ECMA-376 Part 1 §17.4.81; §17.13.5.17, §17.13.5.12). Its cells hold no mark of their own,
// because `w:cellIns` and `w:cellDel` (§17.13.5.2, §17.13.5.1) would each be a change to decide
// beside the row. Files with marks on the cells as well are still read as one row change.
//
// Two rows take no plain deletion mark. A row that is only the author's own pending insertion
// goes at once, because deleting it takes the suggestion back. A row that another author inserted
// keeps that insertion and takes the deletion beside it, so each is decided on its own.

import {
  createNodeIdAllocator,
  insertChildren,
  parentNodeOf,
  replaceNode,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
  OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import {
  wmlFreshNamespaceContextAt,
  type WmlFreshNamespaceContext,
} from '../package/wml-namespace.ts';
import { fromEdit, TEXT_DEPS } from './tree-op-nodes.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import {
  hasOwnCellMark,
  isRowPendingDeletion,
  pendingColumnMarks,
} from './tree-op-table-column-marks.ts';
import { hasForeignRevision, isOwnPendingRow } from './tree-op-table-pending-insertion.ts';
import { patchTrPrChild } from './tree-op-table-properties.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { freshWmlElement, trackedRevisionAttributes } from './tree-op-tables.ts';
import { revisionKey } from './tree-op-tracked-adjacency.ts';
import type { RevisionAttributionInput, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

export type TrackedRowDeletion =
  /** The row takes the deletion mark and stays until the deletion is accepted. */
  | { readonly kind: 'mark' }
  /** The row is the author's own proposal, so it goes. */
  | { readonly kind: 'remove' }
  | { readonly kind: 'refuse'; readonly reason: TreeOpRejection };

/** What suggesting the deletion of `rows[rowIndex]` does. */
export function planTrackedRowDeletion(
  rows: EditableTableTopology['rows'],
  rowIndex: number,
  author: string,
  visible: EditableTableTopology['rows']
): TrackedRowDeletion {
  // Check authorship on the original subtree. Count w:cellIns and w:cellDel
  // (CT_TrackChange, §§17.13.5.2, 17.13.5.1) and w:cellMerge
  // (CT_CellMergeTrackChange, §17.13.5.3) at their positions in the full grid.
  const { row } = rows[rowIndex]!;
  if (isRowPendingDeletion(row)) return { kind: 'refuse', reason: 'unsupported-revision' };
  const at =
    visible[rowIndex]?.row.id === row.id
      ? rowIndex
      : visible.findIndex((entry) => entry.row.id === row.id);
  if (at < 0) return { kind: 'refuse', reason: 'row-hides-cell' };
  const { cells } = visible[at]!;
  const columnMarks = pendingColumnMarks(visible, at);
  // The only row takes the mark: a table keeps one row, and the whole table goes another way.
  if (rows.length > 1 && isOwnPendingRow(row, author)) {
    // A pending column of another author loses only the cell that this row added to it.
    const crossing = new Set([...columnMarks.values()].flat());
    if (!hasForeignRevision(row, author, crossing)) return { kind: 'remove' };
  }
  for (const cell of cells) {
    const tcPr = wmlChildNamed(cell, 'tcPr');
    const merging = tcPr !== undefined && wmlChildNamed(tcPr, 'cellMerge') !== undefined;
    if (merging || (hasOwnCellMark(row, cell) && !columnMarks.has(cell.id))) {
      return { kind: 'refuse', reason: 'unsupported-revision' };
    }
  }
  return { kind: 'mark' };
}

function rowMark(
  kind: 'ins' | 'del',
  revisionId: string,
  revision: RevisionAttributionInput,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlElement {
  return freshWmlElement(kind, nextId, wml, trackedRevisionAttributes(revisionId, revision, wml));
}

/** Where a new `w:trPr` goes: `CT_Row` (§17.4.78) puts only `w:tblPrEx` before it. */
function trPrIndex(row: OoxmlTableRowNode): number {
  const exceptions = wmlChildNamed(row, 'tblPrEx');
  return row.children.findIndex((child) => child === exceptions) + 1;
}

/** `row` with `trPr` as its properties. */
function withTrPr(row: OoxmlTableRowNode, trPr: OoxmlElement): OoxmlTableRowNode {
  const own = wmlChildNamed(row, 'trPr');
  const at = trPrIndex(row);
  const children: OoxmlNode[] = own
    ? row.children.map((child) => (child === own ? trPr : child))
    : [...row.children.slice(0, at), trPr, ...row.children.slice(at)];
  return Object.freeze({ ...row, children }) as OoxmlTableRowNode;
}

/** `row` as `revision`'s pending insertion. */
export function rowPendingInsertion(
  row: OoxmlTableRowNode,
  revisionId: string,
  revision: RevisionAttributionInput,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlTableRowNode {
  const own = wmlChildNamed(row, 'trPr');
  const patched = patchTrPrChild(
    own ?? freshWmlElement('trPr', nextId, wml, []),
    rowMark('ins', revisionId, revision, nextId, wml)
  );
  return patched.ok ? withTrPr(row, patched.container) : row;
}

/**
 * `node` with every row of the tables inside it passed through `mark`, at any depth. A subtree
 * with no such row keeps its object, so the write names only what changed.
 */
function withNestedRowsMarked(
  node: OoxmlElement,
  mark: (row: OoxmlTableRowNode) => OoxmlTableRowNode | null
): OoxmlElement | null {
  let children: OoxmlNode[] | undefined;
  for (const [index, child] of node.children.entries()) {
    if (child.kind === 'textValue') continue;
    const inner = withNestedRowsMarked(child, mark);
    const next = inner && inner.kind === 'tableRow' ? mark(inner) : inner;
    if (!next) return null;
    if (next === child) continue;
    children ??= node.children.slice();
    children[index] = next;
  }
  return children ? (Object.freeze({ ...node, children }) as OoxmlElement) : node;
}

/**
 * The id of a deletion that this transaction wrote on one of `beside`, the rows over and under the
 * row to mark, in a table inside a cell. Review reads the row marks of an inner table one by one,
 * so one command writes one revision for the rows it deletes there.
 */
function continuedDeletionId(
  part: OoxmlPart,
  table: OoxmlElement,
  beside: readonly OoxmlTableRowNode[],
  revision: RevisionAttributionInput,
  options?: EditOptions
): string | undefined {
  const written = beside.flatMap((row) => {
    const trPr = wmlChildNamed(row, 'trPr');
    const mark = trPr && wmlChildNamed(trPr, 'del');
    const id = mark && wmlAttributeValue(mark, 'id');
    return id && options?.trackedRevisionIds?.wroteUnder(deletionKey(id, revision)) ? [id] : [];
  });
  if (written.length === 0) return undefined;
  for (let node = parentNodeOf(part, table.id); node; node = parentNodeOf(part, node.id)) {
    if (node.kind === 'tableCell') return written[0];
  }
  return undefined;
}

const deletionKey = (id: string, { author, date }: RevisionAttributionInput): string =>
  revisionKey(id, author, date);

/**
 * Mark a row as `revision`'s pending deletion. The write names only the properties of the marked
 * rows, so a collaborator typing in the row keeps the text.
 *
 * The rows of a table inside the row take the same revision. Accepting a deletion keeps a row for
 * an inner table that nobody deleted (`retainsNestedTable`), and here the inner table goes too.
 * They are marked in one write, because one write for each row costs the size of the table again.
 */
export function markRowDeleted(
  part: OoxmlPart,
  table: OoxmlElement,
  row: OoxmlTableRowNode,
  beside: readonly OoxmlTableRowNode[],
  revision: RevisionAttributionInput,
  caretParagraphId: string,
  options?: EditOptions
): TreeOpResult {
  const wml = wmlFreshNamespaceContextAt(part, table);
  const nextId = createNodeIdAllocator(part);
  const revisionId =
    continuedDeletionId(part, table, beside, revision, options) ??
    options?.trackedRevisionIds?.mint() ??
    nextRevisionId(part)();
  options?.trackedRevisionIds?.wrote(deletionKey(revisionId, revision));
  const properties = (marked: OoxmlTableRowNode): OoxmlElement | null => {
    const mark = rowMark('del', revisionId, revision, nextId, wml);
    const patched = patchTrPrChild(
      wmlChildNamed(marked, 'trPr') ?? freshWmlElement('trPr', nextId, wml, []),
      // Attributes need a prefix, which a file with `w` as its default namespace does not declare.
      wml.rowBinding ? { ...mark, namespaceBindings: [wml.rowBinding] } : mark
    );
    return patched.ok ? patched.container : null;
  };
  const dirty = [table.id, row.id];
  const nested = withNestedRowsMarked(row, (inner) => {
    if (isRowPendingDeletion(inner)) return inner;
    const trPr = properties(inner);
    if (trPr) dirty.push(inner.id);
    return trPr && withTrPr(inner, trPr);
  });
  const trPr = properties(row);
  if (!nested || !trPr) return { ok: false, reason: 'tree-invariant' };
  const own = wmlChildNamed(row, 'trPr');
  let edited: OoxmlEditResult;
  if (nested !== row) {
    edited = replaceNode(part, row.id, withTrPr(nested as OoxmlTableRowNode, trPr), options);
  } else if (own) {
    edited = replaceNode(part, own.id, trPr, options);
  } else {
    edited = insertChildren(part, row.id, trPrIndex(row), [trPr], options);
  }
  return fromEdit(edited, {
    dirty,
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
    caret: { paragraphId: caretParagraphId },
  });
}
