// Delete a wps:wsp (CT_WordprocessingShape, ECMA-376 Part 1 §20.4.2.42) from its
// wpg:wgp (CT_WordprocessingGroup, §20.4.2.39).
//
// The group keeps its frame: `wp:extent` (CT_PositiveSize2D, ECMA-376 Part 1 §20.4.2.7) and the
// child space of its `a:xfrm` (CT_GroupTransform2D, §20.1.7.5) stay as they are, so no other
// shape moves or changes its size. A nested group (`wpg:grpSp`) that holds nothing more goes too.
//
// A group written inside `mc:AlternateContent` (Part 3 §7.5) repeats its shapes as VML in
// `mc:Fallback`. When that copy draws the same shapes in the same order, the matching one goes
// from it. A copy that does not match goes whole: a deleted shape never stays in the file for a
// reader of only the fallback.

import { fromEdit } from './tree-op-nodes.ts';
import { drawingEffect } from './tree-op-drawing-kinds.ts';
import { parentNodeOf, replaceNode, type EditOptions } from '../package/ooxml-edit.ts';
import { shapeFormatTargets } from '../package/shape-format.ts';
import { named } from '../package/legacy-vml-values.ts';
import { MC_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import { WPG_NAMESPACE_URI } from '../package/drawing-group-frame.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import type { TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

/**
 * Delete one shape of a group and keep the group, with every other shape in its place.
 * Refused for the last member: `deleteDrawing` removes the whole drawing.
 */
export interface DeleteDrawingMemberOp {
  /** The op's kind. */
  readonly op: 'deleteDrawingMember';
  /** The `w:drawing`, or the `mc:AlternateContent` that holds it. */
  readonly drawingNodeId: string;
  /** The `wps:wsp` of the group to delete. */
  readonly memberNodeId: string;
}

/** Group children that describe the group; every other element child is a member of it. */
const GROUP_PROPERTIES: ReadonlySet<string> = new Set(['cNvPr', 'cNvGrpSpPr', 'grpSpPr', 'extLst']);

const holdsMember = (group: OoxmlElement): boolean =>
  (group.children as readonly OoxmlNode[]).some(
    (child) => child.kind !== 'textValue' && !GROUP_PROPERTIES.has(child.localName)
  );

/** `node` without the nodes `gone`, and without a nested group that they leave empty. */
function without(node: OoxmlElement, gone: ReadonlySet<OoxmlNode>): OoxmlElement {
  let changed = false;
  const children: OoxmlNode[] = [];
  for (const child of node.children as readonly OoxmlNode[]) {
    if (gone.has(child)) {
      changed = true;
      continue;
    }
    if (child.kind === 'textValue') {
      children.push(child);
      continue;
    }
    const next = without(child, gone);
    if (next !== child) {
      changed = true;
      if (named(next, WPG_NAMESPACE_URI, 'grpSp') && !holdsMember(next)) continue;
    }
    children.push(next);
  }
  return changed ? ({ ...node, children } as OoxmlElement) : node;
}

/** The outer group that holds `shape`, or null when the drawing is not one group. */
function outerGroupOf(part: OoxmlPart, shape: OoxmlNode): OoxmlElement | null {
  let node = parentNodeOf(part, shape.id);
  while (node && named(node, WPG_NAMESPACE_URI, 'grpSp')) node = parentNodeOf(part, node.id);
  if (!node || !named(node, WPG_NAMESPACE_URI, 'wgp')) return null;
  const holder = parentNodeOf(part, node.id);
  return holder && named(holder, DRAWINGML_MAIN_NAMESPACE_URI, 'graphicData')
    ? (node as OoxmlElement)
    : null;
}

/** The element `id` at or under `node`, or null. */
function elementWithId(node: OoxmlNode, id: string): OoxmlElement | null {
  if (node.kind === 'textValue') return null;
  if (node.id === id) return node;
  for (const child of node.children as readonly OoxmlNode[]) {
    const found = elementWithId(child, id);
    if (found) return found;
  }
  return null;
}

/**
 * The drawing `drawingNodeId` without its shape `memberNodeId`: the node to replace and its new
 * form, and the shape that goes. `last-member` when the group holds nothing else, so the caller
 * deletes the whole drawing.
 */
export function withoutGroupMember(
  part: OoxmlPart,
  drawingNodeId: string,
  memberNodeId: string
):
  | { readonly root: OoxmlElement; readonly removed: OoxmlElement }
  | 'last-member'
  | TreeOpRejection {
  const targets = shapeFormatTargets(part, drawingNodeId);
  if (typeof targets === 'string') return targets;
  const index = targets.shapes.findIndex((shape) => shape.id === memberNodeId);
  if (targets.legacy || index === -1) return 'not-a-shape-drawing';
  const removed = targets.shapes[index]!;
  const outer = outerGroupOf(part, removed);
  if (!outer) return 'not-a-shape-drawing';
  const gone = new Set<OoxmlNode>([removed]);
  const twin = targets.fallback?.[index];
  if (twin) gone.add(twin);
  else
    for (const branch of targets.root.children as readonly OoxmlNode[])
      if (named(branch, MC_NAMESPACE_URI, 'Fallback')) gone.add(branch);
  const root = without(targets.root, gone);
  const left = elementWithId(root, outer.id);
  return left && holdsMember(left) ? { root, removed } : 'last-member';
}

/** Why a `deleteDrawingMember` op is refused, or null when it applies. */
export function validateDeleteDrawingMember(
  part: OoxmlPart,
  op: DeleteDrawingMemberOp
): TreeOpRejection | null {
  const planned = withoutGroupMember(part, op.drawingNodeId, op.memberNodeId);
  if (planned === 'last-member') return 'not-a-shape-drawing';
  return typeof planned === 'string' ? planned : null;
}

/** Apply a `deleteDrawingMember` op. */
export function applyDeleteDrawingMember(
  part: OoxmlPart,
  op: DeleteDrawingMemberOp,
  options?: EditOptions
): TreeOpResult {
  const planned = withoutGroupMember(part, op.drawingNodeId, op.memberNodeId);
  if (planned === 'last-member') return { ok: false, reason: 'not-a-shape-drawing' };
  if (typeof planned === 'string') return { ok: false, reason: planned };
  return fromEdit(
    replaceNode(part, planned.root.id, planned.root, options),
    drawingEffect(part, planned.root.id, op)
  );
}
