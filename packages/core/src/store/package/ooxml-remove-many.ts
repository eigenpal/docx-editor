// Remove many nodes from one part with one rebuild of their shared ancestors.
//
// `removeNode` rebuilds the whole ancestor chain for each node. A range deletion that drops
// one marker pair from each of a thousand paragraphs copied the w:body (CT_Body, ECMA-376
// Part 1 §17.2.2) child list once per marker. Here each changed element is copied once.
//
// A collaboration journal needs one splice per removed node, so this primitive refuses while
// capture is active. The caller then removes the nodes one at a time.

import { isCanonicalPrimitiveCaptureActive } from './canonical-primitive-capture.ts';
import { findNode, parentNodeOf } from './ooxml-edit.ts';
import { dropUniqueSubtree, moveAncestorIndex, partIndexes } from './ooxml-index-storage.ts';
import {
  validateOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from './ooxml-tree.ts';
import type { OoxmlEditResult } from './ooxml-edit.ts';

/**
 * The part without the nodes `nodeIds` names, or null when this path does not apply: an
 * active journal capture, an index with repeated ids, an unknown or repeated id, a
 * removed root, or a removed node that holds another removed node. Every other node keeps its
 * object identity, and every rebuilt element keeps its id.
 *
 * @internal
 */
export function removeNodesTogether(
  part: OoxmlPart,
  nodeIds: readonly string[],
  options?: { readonly deferValidation?: boolean }
): OoxmlEditResult | null {
  if (nodeIds.length === 0 || isCanonicalPrimitiveCaptureActive()) return null;
  // The lookup builds the index when the root has none.
  if (!findNode(part, part.root.id)) return null;
  const index = partIndexes.get(part.root);
  if (!index?.uniqueIds) return null;
  const removed = new Map<OoxmlElement, Set<OoxmlNode>>();
  const removedNodes = new Set<OoxmlNode>();
  const changed = new Map<OoxmlElement, Set<OoxmlNode>>();
  for (const id of nodeIds) {
    const node = findNode(part, id);
    const parent = parentNodeOf(part, id);
    if (!node || !parent || removedNodes.has(node)) return null;
    removedNodes.add(node);
    let drops = removed.get(parent);
    if (!drops) removed.set(parent, (drops = new Set()));
    drops.add(node);
    // Mark each ancestor once. A climb stops at the first ancestor marked before.
    for (let child: OoxmlElement = parent; child !== part.root;) {
      const holder = parentNodeOf(part, child.id);
      if (!holder) return null;
      let kids = changed.get(holder);
      const seen = kids !== undefined;
      if (!kids) changed.set(holder, (kids = new Set()));
      kids.add(child);
      if (seen) break;
      child = holder;
    }
  }
  // A removed node must not hold another removed node or a rebuilt element.
  for (const node of removedNodes) {
    if (node.kind !== 'textValue' && (removed.has(node) || changed.has(node))) return null;
  }
  const rebuilt: OoxmlElement[] = [];
  let failed = false;
  const rebuild = (element: OoxmlElement): OoxmlElement => {
    const drops = removed.get(element);
    const kids = changed.get(element);
    const children: OoxmlNode[] = [];
    let dropped = 0;
    for (const child of element.children) {
      if (drops?.has(child)) {
        dropped += 1;
        continue;
      }
      children.push(kids?.has(child as OoxmlElement) ? rebuild(child as OoxmlElement) : child);
    }
    if (dropped !== (drops?.size ?? 0)) failed = true;
    // Keep all element metadata, as `removeNode` does. Validation checks the new children.
    const next = Object.freeze({ ...element, children }) as OoxmlElement;
    rebuilt.push(next);
    return next;
  };
  const root = rebuild(part.root);
  if (failed) return null;
  // Carry the index as a spine rebuild does: ids and parents of kept nodes do not change.
  moveAncestorIndex(part.root, root, rebuilt);
  for (const [holder, drops] of removed)
    for (const node of drops) dropUniqueSubtree(index, node, holder.id);
  const next = Object.freeze({ ...part, root });
  if (options?.deferValidation) return { ok: true, part: next };
  const validation = validateOoxmlPart(next);
  return validation.ok ? { ok: true, part: next } : { ok: false, issues: validation.issues };
}
