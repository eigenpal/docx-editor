import { cachedUniqueNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';

/**
 * Whether a paragraph of `part` can sit in a table cell. A w:p (CT_P, ECMA-376 Part 1
 * §17.3.1.22) is in a table only when a w:tc (CT_Tc, §17.4.65) holds it, directly or
 * through block content controls, text boxes or nested tables. The answer comes
 * from the part's existing node index, so a caret in body text does not walk every
 * page of the layout to learn that no table holds it.
 *
 * Answers true on any doubt: a paragraph of another part, a part without a node
 * index, an unknown node, or a demoted generic cell.
 * Then the layout lookup keeps the final word.
 */
export function paragraphMaybeInTableCell(part: OoxmlPart, paragraphId: string): boolean {
  // Never build the index here: that is a walk over the whole part. Look the id up instead of
  // reading its prefix: a paragraph made in a collaboration session has an id with no part name.
  if (!cachedUniqueNode(part.root, paragraphId)) return true;
  let current = parentNodeOf(part, paragraphId);
  let hops = 0;
  while (current) {
    if (current.kind === 'tableCell') return true;
    if (current.kind === 'generic' && current.localName === 'tc') return true;
    if ((hops += 1) > 64) return true;
    current = parentNodeOf(part, current.id);
  }
  return false;
}
