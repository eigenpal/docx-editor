// A page break typed in a table cell (`insertPageBreak` with `ownParagraph`).
//
// A page break in a table cell does not break the page in other DOCX applications: the
// command splits the table instead. The rows before the caret row stay in the table, and the
// caret row and the rows after it move to a new table (`w:tbl`, CT_Tbl, ECMA-376 Part 1
// §17.4.37) with a copy of the table properties (`w:tblPr`, §17.4.59) and grid (`w:tblGrid`,
// §17.4.48). The break paragraph goes between the two tables. In the first row nothing
// splits: the break paragraph goes before the table.
//
// A continued vertical merge (`w:vMerge`, §17.4.84) in the first moved row becomes a
// restart, because the cell above it is now in the other table.

import {
  applyEdits,
  createNodeIdAllocator,
  findNode,
  insertChildren,
  replaceChildren,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { withFreshIds } from '../package/hf-lifecycle-shell.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { withVMergeRestarts } from './clipboard-fragment-tables.ts';
import { BLOCK_CONTAINERS } from './tree-op-insert-table.ts';
import {
  effectiveContentLockAt,
  fromEdit,
  isBoundAt,
  parentOf,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import type { TreeOpEffect, TreeOpRejection } from './tree-op-types.ts';

/** Where the break paragraph goes for a page break in a table cell. */
export type TableBreakPlace =
  | {
      readonly ok: true;
      readonly part: OoxmlPart;
      readonly before: string;
      readonly effect?: TreeOpEffect;
    }
  | { readonly ok: false; readonly reason: TreeOpRejection };

const isRowLike = (node: OoxmlNode): boolean =>
  node.kind === 'tableRow' || (node.kind !== 'textValue' && node.localName === 'sdt');

/** The nearest table that holds the paragraph, and its child (a row) that holds it. */
function tableOf(
  part: OoxmlPart,
  paragraphId: string
): { readonly table: OoxmlElement; readonly row: OoxmlNode } | null {
  let child: OoxmlNode | null = findNode(part, paragraphId);
  while (child) {
    const parent = parentOf(part, child.id);
    if (!parent) return null;
    if (parent.kind === 'table') return { table: parent, row: child };
    child = parent;
  }
  return null;
}

/**
 * For a paragraph in a table cell, split the table before the caret row and answer the
 * block the break paragraph goes before. Answers null for a paragraph outside a table.
 */
export function placeBreakInTable(
  part: OoxmlPart,
  paragraphId: string,
  tracked: boolean,
  options: EditOptions | undefined
): TableBreakPlace | null {
  const found = tableOf(part, paragraphId);
  if (!found) return null;
  const { table, row } = found;
  const parent = parentOf(part, table.id);
  if (!parent || !BLOCK_CONTAINERS.has(parent.localName))
    return { ok: false, reason: 'not-a-block' };
  if (isBoundAt(part, table.id)) return { ok: false, reason: 'bound' };
  if (effectiveContentLockAt(part, table.id).content) return { ok: false, reason: 'locked' };
  const rowIndex = table.children.indexOf(row as never);
  const firstRow = table.children.findIndex(isRowLike);
  if (!isRowLike(row) || rowIndex < 0 || firstRow < 0) return { ok: false, reason: 'unsupported' };
  // In the first row the table stays whole.
  if (rowIndex === firstRow) return { ok: true, part, before: table.id };
  // A split table has no tracked form (§17.13.5): refuse rather than write it untracked.
  if (tracked) return { ok: false, reason: 'unsupported' };

  const nextId = createNodeIdAllocator(part);
  const properties = table.children.slice(0, firstRow);
  const kept = table.children.slice(0, rowIndex);
  const moved = table.children.slice(rowIndex);
  const [first, ...rest] = moved;
  const restarted = first!.kind === 'tableRow' ? withVMergeRestarts(first as OoxmlElement) : first!;
  const second = {
    ...table,
    id: nextId(),
    children: [...properties.map((node) => withFreshIds(node, nextId)), restarted, ...rest],
  } as OoxmlNode;
  const index = parent.children.findIndex((child) => child.id === table.id);
  const result = fromEdit(
    applyEdits(
      part,
      [
        (current) => replaceChildren(current, table.id, kept, options),
        (current) => insertChildren(current, parent.id, index + 1, [second], options),
      ],
      options
    ),
    {
      dirty: [parent.id, table.id],
      created: [second.id],
      deleted: [],
      dependencyKeys: TEXT_DEPS,
      impact: 'flow-structural',
    }
  );
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, part: result.part, before: second.id, effect: result.effect };
}

/** Whether a page break at this paragraph splits its table: a cell below the first row. */
export function pageBreakSplitsTable(part: OoxmlPart, paragraphId: string): boolean {
  const found = tableOf(part, paragraphId);
  if (!found) return false;
  return (
    found.table.children.findIndex(isRowLike) !== found.table.children.indexOf(found.row as never)
  );
}
