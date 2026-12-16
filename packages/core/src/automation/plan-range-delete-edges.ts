/**
 * Which paragraph marks `Range.delete()` removes when the range crosses paragraphs.
 *
 * A deletion removes a paragraph mark only together with its whole paragraph (`p`, ECMA-376
 * Part 1 §17.3.1.22, `CT_P`): the mark holds the paragraph's properties (`pPr`, §17.3.1.26,
 * `CT_PPr`). The rule is the one the editor's Delete, Backspace, and Cut use
 * (`edgeParagraphRule`): a range from inside the first paragraph keeps the first and last
 * paragraphs apart, a range from the start of the first paragraph removes every paragraph
 * before the last, and a range from the end of the first paragraph into the next one joins
 * them.
 *
 * Only an untracked deletion follows this rule. A replacement and a tracked deletion join the
 * first and last paragraphs. A range whose paragraphs do not share one container (a table cell,
 * a content control) also joins, so the join refuses a range across a cell boundary as before.
 */
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  edgeParagraphRule,
  paragraphsRemovableWhole,
  type EdgeParagraphRule,
} from '../store/store/range-paragraph-removal.ts';

/**
 * The edge rule for an untracked deletion of a range over `ids` (story order, at least two).
 *
 * `startOffset` is the range start in the first paragraph and `startLength` that paragraph's
 * text length. `'drop-covered'` comes back only when every paragraph before the last can go
 * whole (`paragraphsRemovableWhole`); otherwise the rule falls back to `'join'`, which keeps a
 * section mark, a comment range, an incomplete field, or a bookmark that reaches outside the range.
 */
export function rangeDeletionEdgeRule(
  part: OoxmlPart,
  ids: readonly string[],
  startOffset: number,
  startLength: number
): EdgeParagraphRule {
  const nodes = ids.map((id) => findNode(part, id));
  if (nodes.some((node) => node?.kind !== 'paragraph')) return 'join';
  const host = parentNodeOf(part, ids[0]!);
  if (!host || ids.some((id) => parentNodeOf(part, id)?.id !== host.id)) return 'join';
  const rule = edgeParagraphRule(startOffset, startLength, ids.length - 2, false);
  if (rule !== 'drop-covered') return rule;
  return paragraphsRemovableWhole(nodes.slice(0, -1) as OoxmlElement[]) ? rule : 'join';
}

/** The paragraphs a deletion with `rule` removes whole, of the range over `ids`. */
export function paragraphsRemovedBy(
  rule: EdgeParagraphRule,
  ids: readonly string[]
): readonly string[] {
  if (rule === 'drop-covered') return ids.slice(0, -1);
  return rule === 'keep-edges' ? ids.slice(1, -1) : ids.slice(1);
}
