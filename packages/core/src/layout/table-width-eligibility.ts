// The tables whose rows the width update can place again (`table-width-update.ts`).
//
// The frame of a table (w:tblPr, CT_TblPr, ECMA-376 Part 1 §17.4.60) and the shape of its
// cells (w:tc, CT_Tc, §17.4.65) are cheap to check, so they are checked for the whole table
// before any work. The text of a row is a longer read. It is checked row by row, so an update
// that refuses on its first pages does not read the text of hundreds of others.

import { rowFacts, noteRowFactRead } from './table-row-facts.ts';
import { editableTableParagraph } from './table-ordinary-paragraph.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';

type ListItems = NonNullable<TableFlowDeps['listItems']>;

/**
 * Answers memoized per immutable structure. A text edit gives the table a new structure that
 * shares every unchanged row object, so the row answers are kept per row as well, in the
 * record its side-rule copies share (`table-row-facts.ts`).
 */
const plainFrames = new WeakMap<SemanticTableStructure, boolean>();
const eligibleStructures = new WeakMap<SemanticTableStructure, boolean>();
const listFreeStructures = new WeakMap<SemanticTableStructure, number>();
const listIdentities = new WeakMap<ListItems, number>();
let nextListIdentity = 1;

function listIdentity(items: ListItems): number {
  let identity = listIdentities.get(items);
  if (identity === undefined) listIdentities.set(items, (identity = nextListIdentity++));
  return identity;
}

/** The cell fields that refuse a row, read without its text. */
function plainCells(row: SemanticTableRow): boolean {
  return row.cells.every(
    (cell) =>
      cell.logicalGridColumn === undefined &&
      cell.textDirection === 'horizontal' &&
      // A merge is planned only inside the leading header group.
      (!cell.vMergeContinue || row.isHeader) &&
      cell.blocks.every((block) => block.kind === 'paragraph')
  );
}

/** Whether the frame and the cells of a table allow the update. Its text is not read. */
export function plainTableFrame(structure: SemanticTableStructure): boolean {
  let known = plainFrames.get(structure);
  if (known === undefined) {
    known =
      !structure.float &&
      !structure.bidiVisual &&
      tableBordersCollapse(structure) &&
      structure.rows.every(plainCells);
    plainFrames.set(structure, known);
  }
  return known;
}

function editableRow(row: SemanticTableRow): boolean {
  const facts = rowFacts(row);
  if (facts.eligible === undefined) {
    noteRowFactRead('eligible');
    facts.eligible = row.cells.every((cell) =>
      cell.blocks.every((block) => block.kind === 'paragraph' && editableTableParagraph(block))
    );
  }
  return facts.eligible;
}

/** List markers depend on the body counter stream, which the update does not walk. */
function listFreeRow(row: SemanticTableRow, listItems: ListItems, identity: number): boolean {
  const facts = rowFacts(row);
  if (facts.listFree === identity) return true;
  noteRowFactRead('listFree');
  const listFree = row.cells.every((cell) =>
    cell.blocks.every((block) => !listItems.has(block.id))
  );
  if (listFree) facts.listFree = identity;
  return listFree;
}

/** Whether the text of one row allows the update. */
export function eligibleTableRow(row: SemanticTableRow, deps: TableFlowDeps): boolean {
  const listItems = deps.listItems;
  return (
    editableRow(row) && (!listItems?.size || listFreeRow(row, listItems, listIdentity(listItems)))
  );
}

/** Whether the text of every row allows the update. */
export function eligibleTableRows(structure: SemanticTableStructure, deps: TableFlowDeps): boolean {
  let known = eligibleStructures.get(structure);
  if (known === undefined) {
    known = structure.rows.every(editableRow);
    eligibleStructures.set(structure, known);
  }
  const listItems = deps.listItems;
  if (!known || !listItems?.size) return known;
  const identity = listIdentity(listItems);
  if (listFreeStructures.get(structure) === identity) return true;
  const listFree = structure.rows.every((row) => listFreeRow(row, listItems, identity));
  if (listFree) listFreeStructures.set(structure, identity);
  return listFree;
}
