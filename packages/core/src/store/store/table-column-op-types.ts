// Ops that insert or delete one column of a table.

import type { OoxmlTableCellNode } from '../package/ooxml-tree.ts';
import type { WmlFreshNamespaceContext } from '../package/wml-namespace.ts';
import type { RevisionAttributionInput } from './tree-op-revision-attribution.ts';

/** What both forms of a column insertion state. */
export interface InsertTableColumnBase {
  readonly op: 'insertTableColumn';
  readonly tableId: string;
  readonly where: 'left' | 'right';
  /**
   * When present, author the column as a tracked insertion: each new cell is marked `w:cellIns`
   * (ECMA-376 Part 1, 17.13.5.2). Inside this author's own pending table, the column joins it.
   */
  readonly revision?: RevisionAttributionInput;
}

/** Insert one grid column left or right of a canonical `w:gridCol`. */
export interface InsertTableColumnAtGridOp extends InsertTableColumnBase {
  readonly gridColumnId: string;
}

/**
 * Insert one grid column beside a first-row reference cell when `w:tblGrid` is absent.
 * Synthesizes a canonical grid before mutation.
 */
export interface InsertTableColumnAtCellOp extends InsertTableColumnBase {
  readonly referenceCellId: string;
}

/** Delete one canonical grid column; refuses the final column. */
export interface DeleteTableColumnOp {
  readonly op: 'deleteTableColumn';
  readonly tableId: string;
  readonly gridColumnId: string;
  /**
   * When present, retain the column and author a tracked deletion: each of its cells is marked
   * `w:cellDel` (ECMA-376 Part 1, 17.13.5.1). A column that is only this author's own pending
   * insertion is removed instead.
   */
  readonly revision?: RevisionAttributionInput;
}

export type InsertTableColumnOp = InsertTableColumnAtGridOp | InsertTableColumnAtCellOp;
export type TableColumnDocOp = InsertTableColumnOp | DeleteTableColumnOp;

/** Finishes a cell of an inserted column, given the cell its formatting comes from. */
export type FinishColumnCell = (
  cell: OoxmlTableCellNode,
  source: OoxmlTableCellNode,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
) => OoxmlTableCellNode;
