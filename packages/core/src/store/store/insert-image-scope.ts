// The paragraph scope of a picture insert dry run (issue 2249).
//
// A picture insert adds one run to one paragraph (`w:drawing` in `w:r`, ECMA-376 Part 1,
// 17.3.3.9 and 17.3.2.25). Its checks read the paragraph and its ancestors, as the tracked swap
// checks do, so the dry run runs on the same scoped part (`tracked-swap-scope.ts`) and its answer
// is cached per paragraph node. An edit in another paragraph keeps the answer, so a toolbar that
// asks on each render runs no dry run; only the walk for fields that cross paragraphs reads the
// whole part, once per part version. A field that an earlier paragraph leaves open takes the
// whole part. A replaced drawing is in the same paragraph, so its removal runs in the scope too.

import { findNode } from '../package/ooxml-edit.ts';
import { currentFieldResultsMode } from '../package/field-result-mode.ts';
import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';
import { carriedFieldDepth } from './cross-paragraph-field.ts';
import { cachedSwapAnswer, swapScopeOf } from './tracked-swap-scope.ts';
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
