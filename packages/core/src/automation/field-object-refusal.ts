// A range edit that would remove an object the range's text does not show.
//
// A simple field (`w:fldSimple`, CT_SimpleField, ECMA-376 Part 1, 17.16.19) is one unit in the
// model, and its text is only the text of its result. A picture or an equation in that result is
// not in the text a caller reads, so an edit of that text would remove the object silently. The
// planners refuse the edit instead. A caller that names the field or the paragraph asked for all
// of it, and those operations stay allowed.

import { findNode } from '../store/package/ooxml-edit.ts';
import { rangeRemovesFieldObject } from '../store/store/field-result-objects.ts';
import type { AutomationSpanRef } from './operations.ts';
import type { PlannedOperation } from './plan-types.ts';
import type { AutomationStoryReads } from './reads.ts';
import { spanOffsets, type ResolvedRange } from './spans.ts';

/**
 * The refusal for replacing or deleting `range`, or null. A paragraph that a longer range covers
 * from start to end goes as a whole, so only the paragraphs at its two ends are checked.
 * `author` is the author of a tracked deletion, or null for an untracked one.
 */
export function fieldObjectRefusal(
  reads: AutomationStoryReads,
  span: AutomationSpanRef,
  range: ResolvedRange,
  author: string | null
): Extract<PlannedOperation, { ok: false }> | null {
  if (!('start' in span)) return null;
  const pieces = spanOffsets(range, reads);
  for (const { paragraphId, start, end, whole } of pieces) {
    if (whole && pieces.length > 1) continue;
    const paragraph = findNode(reads.part, paragraphId);
    if (paragraph?.kind !== 'paragraph') continue;
    if (rangeRemovesFieldObject(paragraph, start, end, author, true))
      return {
        ok: false,
        error: {
          code: 'unsupported-capability',
          message:
            'the range holds a field with an object that the text of the range does not show, such as a picture',
          detail: 'field-structure',
        },
      };
  }
  return null;
}
