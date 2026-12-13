import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';

/**
 * Standalone callers can pass a newly parsed tree to an existing layout session.
 * An id only identifies a candidate. Reuse the old layout key after comparing
 * the complete layout digests, including descendants and unsupported content.
 * Only pay for digests on a second instance of the same w:p or w:tbl
 * (CT_P, CT_Tbl, ECMA-376 Part 1, §§17.3.1.22, 17.4.37).
 */
export function createReparsedBlockMatcher(digest: (node: OoxmlNode) => string) {
  const byId = new Map<string, WeakRefOf<OoxmlNode>>();
  return (node: OoxmlNode): OoxmlNode | undefined => {
    const prior = byId.get(node.id)?.deref();
    if (byId.size >= 16384) byId.clear();
    byId.set(node.id, weakRefOf(node));
    if (!prior || node.kind === 'textValue' || prior.kind !== node.kind) return;
    // A single text edit shares children with the old block. It is cheaper to
    // break a changed paragraph than to hash a whole table for each keystroke.
    if (node.children.length !== prior.children.length) return;
    const last = node.children.length - 1;
    if (
      last >= 0 &&
      (node.children[0] === prior.children[0] || node.children[last] === prior.children[last])
    )
      return;
    return digest(node) === digest(prior) ? prior : undefined;
  };
}
