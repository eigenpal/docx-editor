// The text of a replacement across a paragraph mark takes the run properties (`w:rPr`,
// `CT_RPr`, ECMA-376 Part 1, §17.3.2.28) of the first character it replaces, as a replacement
// inside one paragraph does. The text goes in first, at that character's run, and the
// deletion is then planned against the part that holds it.

import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { applyTreeOp, paragraphTextOf, type TreeDocOp } from '../store/store/tree-ops.ts';
import { modelTextOf } from './line-break-text.ts';

/** The insertion and the part after it, or null when the head deletes nothing or it fails. */
export interface LeadingReplacement {
  readonly op: TreeDocOp;
  readonly part: OoxmlPart;
}

/**
 * Insert `text` at `start` in the first paragraph, joining the run that starts there. Null
 * when the first paragraph has no character to replace after `start`, when the text is empty,
 * or when the insertion does not add exactly `text` at `start` (an insertion at a placeholder
 * prompt replaces the prompt): the caller then inserts after its deletion, as before.
 */
export function leadingReplacement(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  headLength: number,
  text: string
): LeadingReplacement | null {
  if (text.length === 0 || start >= headLength) return null;
  const op: TreeDocOp = { op: 'insertText', paragraphId, offset: start, text, bias: 'right' };
  const result = applyTreeOp(part, op);
  if (!result.ok) return null;
  const before = paragraphTextOf(part, paragraphId);
  const after = paragraphTextOf(result.part, paragraphId);
  const expected =
    before === null ? null : before.slice(0, start) + modelTextOf(text) + before.slice(start);
  return expected !== null && after === expected ? { op, part: result.part } : null;
}
