// A table pasted over selected rows (`pasteTableRows`).
//
// The rows of the pasted table (`tbl`, ECMA-376 Part 1 §17.4.37; `tr`, §17.4.78) go into the
// selected table, above the first selected row. The selected rows do not change. The two tables
// share one grid that keeps the column positions of both (`tblGrid`, §17.4.48), and the pasted
// table's properties (`tblPr`, §17.4.59) become the table's properties. Each row of the selected
// table states its own table properties that differ as a row exception (`tblPrEx`, §17.4.60).
// `tree-op-table-union-grid.ts` builds that grid.
//
// The pasted rows take the visual direction of the table they join (`bidiVisual`, `CT_OnOff`,
// §17.4.1). That property applies to the whole table and has no row exception form
// (`CT_TblPrExBase`, §17.4.60), so the pasted table states the selected table's value before
// the merge. A row copied from a left-to-right table then joins a right-to-left table.
//
// When the two tables cannot share one table, for example when they name different table styles
// (`tblStyle`, §17.4.62), the selected table splits above the row, and the pasted blocks go
// between the two parts. The editor sends the content of a pasted one-cell table as blocks, so it
// lands the same way. Above the first row, nothing splits: the blocks go before the table.
//
// In suggesting mode the caller proposes the pasted content first (`trackedFragment`), so each
// pasted row carries its inserted-row mark (`ins`, §17.13.5.17). The split and the new table
// properties are not tracked.

import {
  createNodeIdAllocator,
  findNode,
  replaceChildren,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { usedParaIds, w14PrefixInScopeAt, withFreshParaIds } from '../package/para-id.ts';
import { actorScopedSeed } from '../package/actor-scoped-ids.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import {
  cloneWithNewIds,
  effectiveContentLockAt,
  fromEdit,
  isBoundAt,
  parentOf,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import {
  fragmentShape,
  INSERTABLE_BLOCK_KINDS,
  MAX_FRAGMENT_INSERT_BLOCKS,
  withRequiredNamespaceBindings,
} from './tree-op-fragment.ts';
import { readEditableTableTopology } from './tree-op-table-topology.ts';
import { verticalMergeContinuationCells } from './tree-op-table-vmerge.ts';
import { mapTopologyRejection } from './tree-op-tables.ts';
import { mergeOnUnionGrid } from './tree-op-table-union-grid.ts';
import { isWmlElement, wmlChildNamed } from './tree-op-table-shared.ts';
import { CT_TBLPR_SEQUENCE, patchPropertyChild } from './tree-op-table-properties.ts';
import { ooxmlTreesEqual } from '../package/ooxml-serialize.ts';
import type { TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

/**
 * Insert pasted blocks above row `rowId` of table `tableId`. A single pasted table joins the
 * table as rows on one grid, and its table properties apply; other blocks, or a table that
 * cannot join, split the table above the row. Nodes receive fresh ids at apply.
 */
export interface PasteTableRowsOp {
  readonly op: 'pasteTableRows';
  readonly tableId: string;
  readonly rowId: string;
  readonly blocks: readonly OoxmlNode[];
}

const isTableProperty = (child: OoxmlNode): boolean =>
  isWmlElement(child, 'tblPr') || isWmlElement(child, 'tblGrid');

/** Why `pasteTableRows` cannot run, or null. */
export function validatePasteTableRows(
  part: OoxmlPart,
  op: PasteTableRowsOp
): TreeOpRejection | null {
  const topology = readEditableTableTopology(part.root, op.tableId);
  if (!topology.ok) return mapTopologyRejection(topology.reason);
  const { table, rows } = topology.topology;
  const rowIndex = rows.findIndex((entry) => entry.row.id === op.rowId);
  if (rowIndex === -1) return 'unknown-row';
  // Only rows that are direct children of the table: a row in a wrapper cannot split there.
  if (!table.children.some((child) => child.id === op.rowId)) return 'unknown-row';
  // A vertical merge that runs through the boundary would lose its continuation.
  if (verticalMergeContinuationCells(topology.topology, rowIndex, 'above').size > 0) {
    return 'table-has-merge';
  }
  if (isBoundAt(part, table.id)) return 'bound';
  if (effectiveContentLockAt(part, table.id).content) return 'locked';
  if (!parentOf(part, table.id)) return 'unknown-table';
  if (!Array.isArray(op.blocks) || op.blocks.length === 0) return 'fragment-invalid-block';
  if (op.blocks.length > MAX_FRAGMENT_INSERT_BLOCKS) return 'fragment-resource-budget';
  const budget = { nodes: 0 };
  for (const block of op.blocks) {
    if (block.kind === 'textValue' || !INSERTABLE_BLOCK_KINDS.has(block.kind)) {
      return 'fragment-invalid-block';
    }
    const refused = fragmentShape(block, 1, budget);
    if (refused) return refused;
  }
  return null;
}

/** The first paragraph of the row's first cell, where the caret goes after the paste. */
function firstParagraphOf(node: OoxmlNode): string | undefined {
  if (node.kind === 'paragraph') return node.id;
  if (node.kind === 'textValue') return undefined;
  for (const child of node.children) {
    const found = firstParagraphOf(child);
    if (found) return found;
  }
  return undefined;
}

/**
 * `pasted` with the visual direction of `target` (`bidiVisual`, §17.4.1): pasted rows follow
 * the table they join. Rows copied without table properties also take the selected table's direction.
 */
function withDirectionOf(
  pasted: OoxmlElement,
  target: OoxmlElement,
  nextId: () => string
): OoxmlElement {
  const pastedPr = wmlChildNamed(pasted, 'tblPr');
  const targetPr = wmlChildNamed(target, 'tblPr');
  const wanted = targetPr ? wmlChildNamed(targetPr, 'bidiVisual') : undefined;
  if (!pastedPr) {
    if (!targetPr || !wanted) return pasted;
    // Create only the table properties needed by these rows (w:tblPr, CT_TblPr, §17.4.59).
    const directionOnly = {
      ...targetPr,
      id: nextId(),
      attributes: [],
      children: [cloneWithNewIds(wanted, nextId)],
    };
    return Object.freeze({
      ...pasted,
      children: [directionOnly, ...pasted.children],
    }) as OoxmlElement;
  }
  const current = wmlChildNamed(pastedPr, 'bidiVisual');
  if (!wanted && !current) return pasted;
  if (wanted && current && ooxmlTreesEqual(wanted, current)) return pasted;
  const patched = patchPropertyChild(
    pastedPr,
    wanted ? (cloneWithNewIds(wanted, nextId) as OoxmlElement) : null,
    CT_TBLPR_SEQUENCE,
    'bidiVisual'
  );
  if (!patched.ok) return pasted;
  return Object.freeze({
    ...pasted,
    children: pasted.children.map((child) => (child === pastedPr ? patched.container : child)),
  }) as OoxmlElement;
}

/** Apply `pasteTableRows`. Validation has run. */
export function applyPasteTableRows(
  hostPart: OoxmlPart,
  op: PasteTableRowsOp,
  options?: EditOptions
): TreeOpResult {
  const target = findNode(hostPart, op.tableId);
  const parent = parentOf(hostPart, op.tableId);
  if (!target || target.kind === 'textValue' || !parent)
    return { ok: false, reason: 'unknown-table' };
  const rowAt = target.children.findIndex((child) => child.id === op.rowId);
  if (rowAt === -1) return { ok: false, reason: 'unknown-row' };

  // Fresh node ids and paragraph identities, as `insertFragment` gives its clones: the blocks
  // come from another document, and a second paste of the same payload must not collide.
  const nextId = createNodeIdAllocator(hostPart, 'paste');
  const paraIds = new Set(usedParaIds(hostPart.root as OoxmlElement));
  const counter = { value: 0 };
  const prefix = w14PrefixInScopeAt(hostPart, target);
  const blocks = op.blocks.map((block, index) =>
    withFreshParaIds(
      cloneWithNewIds(block, nextId),
      paraIds,
      actorScopedSeed(`${op.tableId}:${op.rowId}:${index}`),
      counter,
      prefix
    )
  );
  const part = withRequiredNamespaceBindings(hostPart, blocks);
  const caretId = firstParagraphOf(target.children[rowAt]!);
  const caret = caretId ? { caret: { paragraphId: caretId, offset: 0 } } : {};
  const tableAt = parent.children.findIndex((child) => child.id === target.id);

  const pasted = blocks.length === 1 && isWmlElement(blocks[0]!, 'tbl') ? blocks[0]! : null;
  const merge = pasted
    ? mergeOnUnionGrid(
        withDirectionOf(pasted as OoxmlElement, target as OoxmlElement, nextId),
        target as OoxmlElement,
        nextId,
        wmlFreshNamespaceContextAt(part, target),
        'pasteRows'
      )
    : null;
  if (merge) {
    // `mergeOnUnionGrid` puts the pasted rows first. The rows above the selection go back in
    // front of them, and the table keeps its own id, so the selection and peers still find it.
    const pastedRows = new Set(
      (pasted as OoxmlElement).children.filter((c) => !isTableProperty(c)).map((c) => c.id)
    );
    const props = merge.table.children.filter(isTableProperty);
    const rest = merge.table.children.filter((child) => !isTableProperty(child));
    const incoming = rest.filter((child) => pastedRows.has(child.id));
    const own = rest.filter((child) => !pastedRows.has(child.id));
    const split = own.findIndex((child) => child.id === op.rowId);
    const table = Object.freeze({
      ...merge.table,
      id: target.id,
      children: [...props, ...own.slice(0, split), ...incoming, ...own.slice(split)],
    }) as OoxmlNode;
    const siblings = parent.children.map((child) => (child.id === target.id ? table : child));
    return fromEdit(replaceChildren(part, parent.id, siblings, options), {
      dirty: [parent.id, target.id, ...merge.dirty],
      created: [...pastedRows, ...merge.created],
      deleted: target.children.filter(isTableProperty).map((child) => child.id),
      dependencyKeys: TEXT_DEPS,
      impact: 'flow-structural',
      ...caret,
    });
  }

  // The tables stay apart: the selected table splits above the row, and the blocks go between.
  const middle: OoxmlNode[] = [...blocks];
  let lower: OoxmlNode = target;
  const created = blocks.map((block) => block.id);
  let upper: OoxmlNode | null = null;
  const firstRow = target.children.findIndex((child) => !isTableProperty(child));
  if (rowAt > firstRow) {
    const props = target.children.filter(isTableProperty);
    const ownProps = props.map((child) => cloneWithNewIds(child, nextId));
    upper = Object.freeze({ ...target, children: target.children.slice(0, rowAt) }) as OoxmlNode;
    lower = Object.freeze({
      ...target,
      id: nextId(),
      children: [...ownProps, ...target.children.slice(rowAt)],
    }) as OoxmlNode;
    created.push(lower.id, ...ownProps.map((child) => child.id));
  }
  const siblings = [
    ...parent.children.slice(0, tableAt),
    ...(upper ? [upper] : []),
    ...middle,
    lower,
    ...parent.children.slice(tableAt + 1),
  ];
  return fromEdit(replaceChildren(part, parent.id, siblings, options), {
    dirty: [parent.id, target.id],
    created,
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
    ...caret,
  });
}
