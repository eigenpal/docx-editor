// Delete at the end of a paragraph that a table follows (`joinIntoTable`).
//
// The paragraph after the mark is the first paragraph of the table's first cell (`tbl`,
// ECMA-376 Part 1 §17.4.37; `tc`, §17.4.65). Deleting the mark joins the two: the paragraph's
// content moves to the start of that cell paragraph, which keeps its own properties (`pPr`,
// §17.3.1.26), and the paragraph leaves the story. An empty paragraph only leaves the story.
// When the paragraph carried a section break (`sectPr`, §17.6.18), the break goes with it, and
// its content joins the section that follows, as any deleted section mark does.
//
// A table whose first cell does not start with a paragraph (a nested table, a block content
// control) has no paragraph to join into: the op refuses.
//
// When a table also comes right before the paragraph, the paragraph was all that kept the two
// tables apart, so they become one table: the rows of the second table (`tr`, §17.4.78) follow
// the rows of the first. Tables with the same grid (`tblGrid`, §17.4.48) and the same table
// properties (`tblPr`, §17.4.59) only move rows. Other tables get one grid that keeps the column
// positions of both, with row exceptions for the second table's own properties
// (`tree-op-table-union-grid.ts`). Tables that differ in their style or in another property
// that a row cannot state stay apart.

import {
  createNodeIdAllocator,
  findNode,
  replaceChildren,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import { mergeOnUnionGrid } from './tree-op-table-union-grid.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { ooxmlTreesEqual } from '../package/ooxml-serialize.ts';
import {
  effectiveContentLockAt,
  fromEdit,
  isBoundAt,
  isParagraphPropertiesNode,
  parentOf,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import type { TreeOpResult, TreeOpRejection } from './tree-op-types.ts';

const isElement = (node: OoxmlNode | undefined, localName: string): boolean =>
  node !== undefined && node.kind !== 'textValue' && node.localName === localName;

/** The first child that is not a property container (`tblPr`, `trPr`, `tcPr`, ...). */
function firstContent(node: OoxmlNode): OoxmlNode | undefined {
  if (node.kind === 'textValue') return undefined;
  return node.children.find(
    (child) =>
      child.kind !== 'textValue' && !child.localName.endsWith('Pr') && child.localName !== 'tblGrid'
  );
}

/**
 * The paragraph that Delete at the end of `paragraphId` joins into: the first paragraph of the
 * first cell of the table that follows it. Null when no table follows, or when the first cell
 * starts with something other than a paragraph.
 */
export function tableParagraphAfter(part: OoxmlPart, paragraphId: string): OoxmlNode | null {
  const parent = parentOf(part, paragraphId);
  if (!parent) return null;
  const index = parent.children.findIndex((child) => child.id === paragraphId);
  const table = parent.children[index + 1];
  if (!table || !isElement(table, 'tbl')) return null;
  const row = firstContent(table);
  if (!row || !isElement(row, 'tr')) return null;
  const cell = firstContent(row);
  if (!cell || !isElement(cell, 'tc')) return null;
  const first = firstContent(cell);
  return first && first.kind === 'paragraph' ? first : null;
}

/** Why `joinIntoTable` cannot run, or null. */
export function joinIntoTableRefusal(part: OoxmlPart, paragraphId: string): TreeOpRejection | null {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph) return 'unknown-paragraph';
  if (paragraph.kind !== 'paragraph') return 'not-a-paragraph';
  const target = tableParagraphAfter(part, paragraphId);
  if (!target) return 'not-adjacent-siblings';
  if (isBoundAt(part, paragraphId) || isBoundAt(part, target.id)) return 'bound';
  if (
    effectiveContentLockAt(part, paragraphId).content ||
    effectiveContentLockAt(part, target.id).content
  ) {
    return 'locked';
  }
  return null;
}

/** The `tblPr` or `tblGrid` child of a table, or undefined. */
function tableChild(table: OoxmlNode, localName: string): OoxmlNode | undefined {
  if (table.kind === 'textValue') return undefined;
  return table.children.find((child) => isElement(child, localName));
}

/** Whether `child` of a table is one of its own properties rather than a row. */
const isTableProperty = (child: OoxmlNode): boolean =>
  isElement(child, 'tblPr') || isElement(child, 'tblGrid');

/** Whether two tables can become one table: the same grid and the same table properties. */
function mergeableTables(first: OoxmlNode, second: OoxmlNode): boolean {
  if (!isElement(first, 'tbl') || !isElement(second, 'tbl')) return false;
  for (const name of ['tblPr', 'tblGrid']) {
    const left = tableChild(first, name);
    const right = tableChild(second, name);
    if (left === undefined || right === undefined) {
      if (left !== right) return false;
    } else if (!ooxmlTreesEqual(left, right)) {
      return false;
    }
  }
  return true;
}

/** `first` with the rows of `second` after its own, or null when the two tables stay apart. */
function tablesMerged(
  part: OoxmlPart,
  first: OoxmlNode,
  second: OoxmlNode
): { table: OoxmlNode; created: readonly string[]; dirty: readonly string[] } | null {
  if (first.kind === 'textValue' || second.kind === 'textValue') return null;
  if (mergeableTables(first, second)) {
    const rows = second.children.filter((child) => !isTableProperty(child));
    const table = Object.freeze({ ...first, children: [...first.children, ...rows] }) as OoxmlNode;
    return { table, created: [], dirty: [] };
  }
  if (!isElement(first, 'tbl') || !isElement(second, 'tbl')) return null;
  const wml = wmlFreshNamespaceContextAt(part, first);
  return mergeOnUnionGrid(first, second, createNodeIdAllocator(part), wml);
}

/** `node` with the descendant `id` replaced by `next`, rebuilding only the path to it. */
function withReplaced(node: OoxmlNode, id: string, next: OoxmlNode): OoxmlNode {
  if (node.id === id) return next;
  if (node.kind === 'textValue') return node;
  let changed = false;
  const children = node.children.map((child) => {
    const replaced = withReplaced(child, id, next);
    if (replaced !== child) changed = true;
    return replaced;
  });
  return changed ? (Object.freeze({ ...node, children }) as OoxmlNode) : node;
}

/** Apply `joinIntoTable`. Validation has run. */
export function applyJoinIntoTable(
  part: OoxmlPart,
  paragraphId: string,
  options?: EditOptions
): TreeOpResult {
  const paragraph = findNode(part, paragraphId);
  const parent = parentOf(part, paragraphId);
  const target = tableParagraphAfter(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph' || !parent || !target) {
    return { ok: false, reason: 'not-adjacent-siblings' };
  }
  if (target.kind === 'textValue') return { ok: false, reason: 'tree-invariant' };
  // The paragraph's own properties go with its mark; the cell paragraph keeps its own.
  const moved = paragraph.children.filter((child) => !isParagraphPropertiesNode(child));
  const targetProperties = target.children.filter(isParagraphPropertiesNode);
  const targetContent = target.children.filter((child) => !isParagraphPropertiesNode(child));
  const joined = Object.freeze({
    ...target,
    children: [...targetProperties, ...moved, ...targetContent],
  }) as OoxmlNode;
  // One edit against the paragraph's parent: the paragraph leaves the child list, and the table
  // after it comes back with the joined cell paragraph, in the same rebuild. The moved content
  // keeps its ids and is never under two parents, so the journal records it as a move, as it
  // does for the runs of any join.
  const index = parent.children.findIndex((child) => child.id === paragraphId);
  const before = parent.children[index - 1];
  const after = withReplaced(parent.children[index + 1]!, target.id, joined);
  // The rows move under the first table in the same rebuild, so they keep their ids and are never
  // under two parents; the second table's own properties go with it.
  const merge = before && before.kind !== 'textValue' ? tablesMerged(part, before, after) : null;
  const merged = merge?.table ?? null;
  const siblings = parent.children.flatMap((child, at) => {
    if (at === index) return [];
    if (merged && at === index - 1) return [merged];
    if (merged && at === index + 1) return [];
    return at === index + 1 ? [after] : [child];
  });
  return fromEdit(replaceChildren(part, parent.id, siblings, options), {
    dirty: merged ? [parent.id, before!.id, target.id, ...merge!.dirty] : [parent.id, target.id],
    created: merge ? [...merge.created] : [],
    deleted: merged ? [paragraphId, after.id] : [paragraphId],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  });
}
