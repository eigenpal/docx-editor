// Node id uniqueness across an edited part and the part it was derived from.
//
// `validateOoxmlPartDelta` skips every subtree that is the same object as in the previous part,
// so it cannot see a changed node that reuses the id of a node in such a skipped subtree. A
// local edit cannot produce one: its allocator mints ids against the whole part. A package
// that a replica did not author can, and the node index then resolves one id to two elements,
// so edits, selections, and the collaboration journal address the wrong node.
//
// This check reads only the changed nodes. A node is unchanged when the previous part holds
// the same object under its id; its subtree is then unchanged too, because parts are immutable.
// A changed node's id is a duplicate when another changed node holds it, or when the previous
// node with that id sits in an unchanged subtree of the new part. An unchanged subtree is a
// duplicate when it is placed twice, or when it moved under a changed parent while an
// unchanged previous ancestor still holds it.

import { findNode, parentNodeOf } from './ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from './ooxml-tree.ts';
import { preservesNodeIds } from './ooxml-index-storage.ts';

/** The first node id `part` holds twice, given a fully unique `previous`, or null. */
export function duplicateIdAgainstPrevious(
  previous: OoxmlPart,
  part: OoxmlPart,
  onInstall?: (() => void)[]
): string | null {
  if (preservesNodeIds(previous.root, part.root, onInstall)) return null;
  const unchanged = new Set<OoxmlNode>();
  // Each changed id with the node the previous part holds under it, read once here.
  const changed = new Map<string, OoxmlNode | null>();
  const pending: OoxmlNode[] = [part.root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    const before = findNode(previous, node.id);
    if (before === node) {
      // The same unchanged subtree twice holds each of its ids twice.
      if (unchanged.has(node)) return node.id;
      unchanged.add(node);
      continue;
    }
    if (changed.has(node.id)) return node.id;
    changed.set(node.id, before);
    if (node.kind !== 'textValue') for (const child of node.children) pending.push(child);
  }
  // With no unchanged subtree, every node was visited above, so the changed ids already
  // proved unique. A package that replaces a whole part, such as the room's document
  // installed when an editor joins it, takes this exit instead of an ancestor walk per node.
  if (unchanged.size === 0) return null;
  // A node's previous holder is still in the part when it, or a previous ancestor, is an
  // unchanged subtree. For a changed node that holder is a different element under the same
  // id. For an unchanged subtree the walk reached it under a changed parent, so an unchanged
  // previous ancestor holds the same subtree a second time.
  //
  // Changed nodes share their previous ancestors: every run of a reformatted paragraph walks
  // up through that paragraph and the body. Each answer is kept by id, so a walk stops at
  // the first ancestor another walk already answered.
  const held = new Map<string, boolean>();
  const heldByUnchanged = (from: OoxmlNode | null): boolean => {
    const path: string[] = [];
    let answer = false;
    for (let at = from; at; at = parentNodeOf(previous, at.id)) {
      const known = held.get(at.id);
      if (known !== undefined) {
        answer = known;
        break;
      }
      if (unchanged.has(at)) {
        answer = true;
        break;
      }
      path.push(at.id);
    }
    for (const id of path) held.set(id, answer);
    return answer;
  };
  for (const [id, before] of changed) {
    if (heldByUnchanged(before)) return id;
  }
  for (const node of unchanged) {
    if (heldByUnchanged(parentNodeOf(previous, node.id))) return node.id;
  }
  return null;
}
