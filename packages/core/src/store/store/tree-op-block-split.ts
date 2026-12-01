// A block inserted inside a paragraph's text: split the paragraph, then place the block.
import type { EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import type { InsertTableOp } from './table-placement-op-types.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';

type InsertTocOp = Extract<TreeDocOp, { op: 'insertToc' }>;

/**
 * Insert a table or a TOC, first splitting its anchor at `op.splitAt`.
 *
 * One op rather than a split followed by an insert: the insert must name the paragraph the
 * split mints, and that id exists only once the split has run. The block then goes before
 * that new paragraph, so the text before the offset stays above the block and the rest
 * follows it. A table (`w:tbl`, `CT_Tbl`, ECMA-376 Part 1, 17.4.37) is never the last
 * block of a cell (17.4.65) or of the body. A `w:sectPr` in the anchor's mark moves to the
 * new paragraph (17.6.18), so the block stays in the anchor's section.
 *
 * A tracked table splits with `splitParagraphMany`, which marks the new paragraph mark
 * inserted (`w:ins`, 17.13.5.20): rejecting the table and that mark rejoins the text.
 * A TOC splits first so that its heading bookmarks (`w:bookmarkStart`, 17.13.6.2) wrap
 * only the text that stays in each half.
 * `apply` is the full op pipeline, passed in because it imports this module.
 */
export function applyBlockAtSplit(
  part: OoxmlPart,
  op: InsertTableOp | InsertTocOp,
  options: EditOptions | undefined,
  apply: (part: OoxmlPart, op: TreeDocOp, options?: EditOptions) => TreeOpResult
): TreeOpResult {
  const { splitAt, ...placed } = op;
  if (splitAt === undefined) return { ok: false, reason: 'invalidArgs' };
  const revision = op.op === 'insertTable' ? op.revision : undefined;
  const split = apply(
    part,
    revision
      ? {
          op: 'splitParagraphMany',
          paragraphId: op.beforeParagraphId,
          offsets: [splitAt],
          revision,
        }
      : { op: 'splitParagraph', paragraphId: op.beforeParagraphId, offset: splitAt },
    options
  );
  if (!split.ok) return split;
  const tail = split.effect.split?.tail ?? split.effect.splits?.[0]?.tail;
  if (tail === undefined) return { ok: false, reason: 'tree-invariant' };
  const block = apply(split.part, { ...placed, beforeParagraphId: tail } as TreeDocOp, options);
  if (!block.ok) return block;
  const splitEffect = split.effect;
  const blockEffect = block.effect;
  return {
    ok: true,
    part: block.part,
    effect: {
      dirty: [...new Set([...splitEffect.dirty, ...blockEffect.dirty])],
      created: [...splitEffect.created, ...blockEffect.created],
      deleted: [...splitEffect.deleted, ...blockEffect.deleted],
      ...(splitEffect.split ? { split: splitEffect.split } : {}),
      ...(splitEffect.splits ? { splits: splitEffect.splits } : {}),
      dependencyKeys: [...new Set([...splitEffect.dependencyKeys, ...blockEffect.dependencyKeys])],
      impact: 'flow-structural',
      ...(blockEffect.caret ? { caret: blockEffect.caret } : {}),
    },
  };
}
