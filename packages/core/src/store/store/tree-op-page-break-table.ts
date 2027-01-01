// A page break typed in a table cell (`insertPageBreak` with `ownParagraph`).
//
// The command does not put a page break in a table cell. It splits the table instead. The rows
// before the caret row stay in the table, and the caret row and the rows after it move to a new
// table (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37) with a copy of the table properties (`w:tblPr`,
// §17.4.59) and grid (`w:tblGrid`, §17.4.48). The break paragraph goes between the two tables. In
// the first row nothing splits: the break paragraph goes before the table.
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
import { isTableWrapper, replaceTableChildren, tableChildren } from './revision-table-children.ts';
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

// A w:customXml (CT_CustomXmlRow, §17.5.1.5) or w:sdt (CT_SdtRow, §17.5.2.30)
// can hold several w:tr (CT_Row, §17.4.78). Only its first row starts a movable group.
function firstRowIn(node: OoxmlNode): OoxmlElement | undefined {
  if (node.kind === 'tableRow') return node;
  return isTableWrapper(node) ? tableChildren(node, 'tableRow')[0] : undefined;
}

function tableOf(part: OoxmlPart, paragraphId: string) {
  let child: OoxmlNode | null = findNode(part, paragraphId);
  let row: OoxmlElement | undefined;
  while (child) {
    if (child.kind === 'tableRow') row = child;
    const parent = parentOf(part, child.id);
    if (!parent) return null;
    if (parent.kind === 'table') return { table: parent, group: child, row };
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
  const { table, group, row } = found;
  if (!row || group.kind === 'textValue' || firstRowIn(group) !== row) {
    return { ok: false, reason: 'unsupported' };
  }
  const parent = parentOf(part, table.id);
  if (!parent || !BLOCK_CONTAINERS.has(parent.localName))
    return { ok: false, reason: 'not-a-block' };
  if (isBoundAt(part, table.id)) return { ok: false, reason: 'bound' };
  if (effectiveContentLockAt(part, table.id).content) return { ok: false, reason: 'locked' };
  const rowIndex = table.children.findIndex((node) => node === group);
  const firstRow = table.children.findIndex((node) => firstRowIn(node) !== undefined);
  if (rowIndex < 0 || firstRow < 0) return { ok: false, reason: 'unsupported' };
  // In the first row the table stays whole.
  if (rowIndex === firstRow) return { ok: true, part, before: table.id };
  // A split table has no tracked form (§17.13.5): refuse rather than write it untracked.
  if (tracked) return { ok: false, reason: 'unsupported' };

  // A restart changes a cell even when the caret is in its unlocked neighbor.
  const changedCells = new Set<string>();
  const head = withVMergeRestarts(row, changedCells);
  for (const id of changedCells) {
    if (isBoundAt(part, id)) return { ok: false, reason: 'bound' };
    if (effectiveContentLockAt(part, id).content) return { ok: false, reason: 'locked' };
  }
  const nextId = createNodeIdAllocator(part);
  // Only w:tblPr (CT_TblPr) and w:tblGrid (CT_TblGrid) repeat. Keep range markers once.
  const properties = table.children
    .slice(0, firstRow)
    .filter((node) => node.kind === 'tableProperties' || node.kind === 'tableGrid');
  const kept = table.children.slice(0, rowIndex);
  const rest = table.children.slice(rowIndex + 1);
  const restarted = group === row ? head : replaceTableChildren(group, new Map([[row.id, head]]));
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
  for (const child of found.table.children) {
    const row = firstRowIn(child);
    if (row) return row !== found.row;
  }
  return false;
}
