// Where the paragraphs of a pasted fragment landed, in the fragment's order.
//
// `insertFragment` (`tree-op-fragment.ts`) splits the paragraph (`w:p`, CT_P, ECMA-376 Part 1
// §17.3.1.22) at the caret. The fragment's first paragraph merges into the head, after the
// host's leading text. Its last paragraph merges into the tail, before the host's trailing
// text, unless its mark travelled. The blocks between land as clones with new ids, and each
// paragraph inside a table (`w:tbl`, CT_Tbl, §17.4.37) or a cell (`w:tc`, CT_Tc, §17.4.65)
// keeps its place in its block. So each fragment paragraph has exactly one landed paragraph.

import type { CanonicalLandedParagraph } from '../package/canonical-primitive-journal.ts';
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import type { TreeDocOp, TreeOpEffect } from './tree-op-types.ts';

type InsertFragmentOp = Extract<TreeDocOp, { op: 'insertFragment' }>;

/** The paragraphs of one block in document order; a paragraph is its own. */
function paragraphsOf(node: OoxmlNode, into: string[]): void {
  if (node.kind === 'paragraph') {
    into.push(node.id);
    return;
  }
  if (node.kind === 'textValue') return;
  for (const child of node.children) paragraphsOf(child, into);
}

/**
 * Each paragraph of the fragment that `op` inserted, in its order: the paragraph that holds
 * it now, and the offset of its first character there. Null when the result does not have
 * the shape `insertFragment` gives, so no paragraph is guessed.
 */
export function fragmentLanding(
  op: InsertFragmentOp,
  part: OoxmlPart,
  effect: TreeOpEffect
): readonly CanonicalLandedParagraph[] | null {
  const blocks = op.blocks;
  if (blocks.length === 0) return null;
  const first = blocks[0]!;
  const last = blocks[blocks.length - 1]!;
  const head = { paragraphId: op.paragraphId, offset: op.offset };
  if (blocks.length === 1 && first.kind === 'paragraph' && op.lastMarkCovered !== true) {
    return [head];
  }
  const [tailId, ...middleIds] = effect.created;
  if (tailId === undefined) return null;
  const firstMerged = first.kind === 'paragraph';
  const middleCount = blocks.length - (firstMerged ? 1 : 0);
  const lastMerged = middleCount > 0 && last.kind === 'paragraph' && op.lastMarkCovered !== true;
  if (middleIds.length !== middleCount - (lastMerged ? 1 : 0)) return null;
  const landed: CanonicalLandedParagraph[] = firstMerged ? [head] : [];
  for (const id of middleIds) {
    const node = findNode(part, id);
    if (!node) return null;
    const paragraphs: string[] = [];
    paragraphsOf(node, paragraphs);
    for (const paragraphId of paragraphs) landed.push({ paragraphId, offset: 0 });
  }
  if (lastMerged) landed.push({ paragraphId: tailId, offset: 0 });
  return landed;
}
