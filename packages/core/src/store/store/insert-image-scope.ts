// The paragraph scope of a picture insert dry run (issue 2249).
//
// A picture insert adds one run to one paragraph (`w:drawing` in `w:r`, ECMA-376 Part 1,
// 17.3.3.9 and 17.3.2.25). Its checks read the paragraph and its ancestors, as the tracked swap
// checks do, so the dry run runs on the same scoped part (`tracked-swap-scope.ts`) and its answer
// is cached per paragraph node. An edit in another paragraph keeps the answer, so a toolbar that
// asks on each render runs no dry run; only the walk for fields that cross paragraphs reads the
// whole part, once per part version. A field that an earlier paragraph leaves open takes the
// whole part. A replaced drawing is in the same paragraph, so its removal runs in the scope too.

import { findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import { currentFieldResultsMode } from '../package/field-result-mode.ts';
import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';
import { carriedFieldDepth } from './cross-paragraph-field.ts';
import { cachedSwapAnswer, swapScopeOf } from './tracked-swap-scope.ts';
import { wholeBodyRemoval } from './whole-body-removal.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { validateTreeOp } from './tree-op-validate.ts';
import { FIELD, paragraphContentFlags } from '../package/paragraph-content-flags.ts';
import { insertImageRefusal } from './tree-package-images.ts';

type InsertProbe = Parameters<typeof insertImageRefusal>[1];

/** Why a picture insert at `input` would be refused, or null; scoped and cached when it can be. */
export function scopedInsertImageRefusal(part: OoxmlPart, input: InsertProbe): string | null {
  const paragraph = findNode(part, input.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph' || carriedFieldDepth(part, paragraph.id) > 0)
    return insertImageRefusal(part, input);
  const scope = swapScopeOf(part, paragraph as OoxmlElement);
  if (!scope) return insertImageRefusal(part, input);
  const key = [
    'insert',
    input.replaceDrawingNodeId ?? '',
    input.offset,
    input.bias ?? '',
    input.revision?.author ?? '',
    currentFieldResultsMode(),
  ].join('\u0000');
  return cachedSwapAnswer(scope, key, () => insertImageRefusal(scope.part, input));
}

// With plain runs, a replacement keeps the leading w:p (CT_P, ECMA-376
// §17.3.1.22) and its offset. The body check already excludes controls,
// split fields and section marks. Check the two partial deletions, then
// probe w:drawing (CT_Drawing, §17.3.3.9) in that paragraph. A cell at the
// start, or a field on either boundary, still needs the actual edit plan.
export function plainRangeAcceptsPicture(
  part: OoxmlPart,
  from: InsertProbe,
  to: InsertProbe
): boolean {
  if (
    currentFieldResultsMode() !== 'atomic' ||
    parentNodeOf(part, from.paragraphId)?.kind !== 'body'
  )
    return false;
  const first = findNode(part, from.paragraphId),
    last = findNode(part, to.paragraphId);
  if (
    first?.kind !== 'paragraph' ||
    last?.kind !== 'paragraph' ||
    (paragraphContentFlags(first) | paragraphContentFlags(last)) & FIELD ||
    !wholeBodyRemoval(part)
  )
    return false;
  const end = paragraphOffsetIndex(first).length;
  if (
    from.offset !== end &&
    validateTreeOp(part, { op: 'deleteText', paragraphId: first.id, start: from.offset, end })
  )
    return false;
  if (
    to.offset !== 0 &&
    validateTreeOp(part, { op: 'deleteText', paragraphId: last.id, start: 0, end: to.offset })
  )
    return false;
  return scopedInsertImageRefusal(part, from) === null;
}
