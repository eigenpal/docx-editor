// Moving a whole table among the blocks of its story, as the table handle's drag does.
//
// A table (`w:tbl`, `CT_Tbl`, ECMA-376 Part 1 §17.4.37) moves before another block of the same
// story container: the body, a header or footer, a note, or a table cell. Block-level content
// controls (`w:sdt`, §17.5.2.29, content `w:sdtContent` `CT_SdtContentBlock`, §17.5.2.34) and
// block-level custom XML (`w:customXml`, `CT_CustomXmlBlock`, §17.5.1.6) are transparent: the
// table can enter one, leave one, or move before one. Content that a lock (`w:lock`,
// §17.5.2.23) or a data binding guards takes no table in and gives none up.

import {
  applyEdits,
  createNodeIdAllocator,
  findNode,
  insertChildren,
  moveChildToParent,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { blockStoryContainerChildren, MAX_STORY_SDT_NESTING } from '../package/story-blocks.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { usedParaIds, w14PrefixInScopeAt } from '../package/para-id.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import type { MoveTableOp } from './table-placement-op-types.ts';
import { BLOCK_CONTAINERS, emptyParagraph } from './tree-op-insert-table.ts';
import {
  effectiveContentLockAt,
  fromEdit,
  isBoundAt,
  parentOf,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import type { TreeOpRejection, TreeOpResult } from './tree-op-types.ts';
import { deleteBlockTouchesContentRestriction } from './tree-op-validate-controls.ts';

const isTable = (node: OoxmlNode | undefined): boolean =>
  node !== undefined && node.kind !== 'textValue' && node.localName === 'tbl';

/** A transparent block wrapper: a block-level content control or block-level custom XML. */
export function isBlockWrapper(node: OoxmlNode): boolean {
  return (
    node.kind !== 'paragraph' && node.kind !== 'table' && blockStoryContainerChildren(node) !== null
  );
}

/** Whether `node` holds blocks directly: a story container, `w:sdtContent`, or a block wrapper. */
function holdsBlocks(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  return (
    BLOCK_CONTAINERS.has(node.localName) || (node.localName === 'customXml' && isBlockWrapper(node))
  );
}

/**
 * The story container that holds `node` through transparent block wrappers only: the body, a
 * header or footer, a note, or a table cell. Null past the wrapper nesting bound.
 */
export function storyContainerOf(part: OoxmlPart, node: OoxmlNode): OoxmlNode | null {
  let current: OoxmlNode | null = node;
  for (let depth = 0; current && depth <= 2 * MAX_STORY_SDT_NESTING; depth += 1) {
    const wrapped =
      current.kind !== 'textValue' &&
      (current.localName === 'sdtContent' || isBlockWrapper(current));
    if (!wrapped) return current;
    current = parentOf(part, current.id);
  }
  return null;
}

export function validateMoveTable(part: OoxmlPart, op: MoveTableOp): TreeOpRejection | null {
  if (typeof op.tableId !== 'string' || typeof op.beforeBlockId !== 'string')
    return 'unknown-block';
  if (op.tableId === op.beforeBlockId) return 'not-a-block';
  const table = findNode(part, op.tableId);
  const before = findNode(part, op.beforeBlockId);
  if (!table || !before) return 'unknown-block';
  if (table.kind !== 'table') return 'not-a-block';
  if (before.kind !== 'paragraph' && before.kind !== 'table' && !isBlockWrapper(before)) {
    return 'not-a-block';
  }
  const parent = parentOf(part, op.tableId);
  const destination = parentOf(part, op.beforeBlockId);
  if (!parent || !destination || !holdsBlocks(parent) || !holdsBlocks(destination)) {
    return 'not-a-block';
  }
  // One story container keeps the table out of its own cells and out of other stories.
  const container = storyContainerOf(part, parent);
  if (!container || storyContainerOf(part, destination)?.id !== container.id) {
    return 'not-adjacent-siblings';
  }
  const restriction = deleteBlockTouchesContentRestriction(part, table);
  if (restriction) return restriction;
  // The table lands in `destination`: a lock or binding of a control around it refuses the move.
  // A control the table only moves before keeps its own content, so its lock has no say.
  if (isBoundAt(part, destination.id)) return 'bound';
  if (effectiveContentLockAt(part, destination.id).content) return 'locked';
  return null;
}

export function applyMoveTable(
  part: OoxmlPart,
  op: MoveTableOp,
  options?: EditOptions
): TreeOpResult {
  const rejection = validateMoveTable(part, op);
  if (rejection) return { ok: false, reason: rejection };
  const parent = parentOf(part, op.tableId)!;
  const destination = parentOf(part, op.beforeBlockId)!;
  const siblings = destination.children.filter((child) => child.id !== op.tableId);
  const index = siblings.findIndex((child) => child.id === op.beforeBlockId);

  const nextId = createNodeIdAllocator(part);
  const wml = wmlFreshNamespaceContextAt(part, destination);
  const w14Prefix = w14PrefixInScopeAt(part, destination);
  const usedParagraphIds = new Set(usedParaIds(part.root));
  const paragraph = (side: string) =>
    emptyParagraph(w14Prefix, `${op.tableId}:${side}`, usedParagraphIds, nextId, wml);
  const before = isTable(siblings[index - 1]) ? paragraph('sep-before') : null;
  const after = isTable(siblings[index]) ? paragraph('sep-after') : null;
  // A wrapper that the table leaves keeps one paragraph, so its content stays in the flow.
  const emptied =
    parent.id !== destination.id &&
    (parent.localName === 'sdtContent' || isBlockWrapper(parent)) &&
    !parent.children.some(
      (child) =>
        child.id !== op.tableId &&
        (child.kind === 'paragraph' || child.kind === 'table' || isBlockWrapper(child))
    )
      ? paragraph('kept')
      : null;

  return fromEdit(
    applyEdits(
      part,
      [
        (current) =>
          moveChildToParent(current, op.tableId, destination.id, op.beforeBlockId, options),
        ...(before
          ? [
              (current: OoxmlPart) =>
                insertChildren(current, destination.id, index, [before], options),
            ]
          : []),
        ...(after
          ? [
              (current: OoxmlPart) =>
                insertChildren(current, destination.id, index + (before ? 2 : 1), [after], options),
            ]
          : []),
        ...(emptied
          ? [(current: OoxmlPart) => insertChildren(current, parent.id, 0, [emptied], options)]
          : []),
      ],
      options
    ),
    {
      dirty: [...new Set([parent.id, destination.id, op.tableId])],
      created: [before, after, emptied].flatMap((node) => (node ? [node.id] : [])),
      deleted: [],
      dependencyKeys: TEXT_DEPS,
      impact: 'flow-structural',
    }
  );
}
