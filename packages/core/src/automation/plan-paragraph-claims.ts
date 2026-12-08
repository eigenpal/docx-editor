// The refusal for two claims on one paragraph in one batch (`conflicting-operations`).
//
// INTERNAL. The detail is a reason token, never the paragraph id, so the object model can name
// the rule: `edit.tracked-paragraph-conflict` when a tracked text edit holds or wants the
// paragraph, else `edit.paragraph-conflict`. A tracked deletion (`w:del`, CT_RunTrackChange,
// ECMA-376 Part 1 §17.13.5.14) keeps its text beside the inserted text (`w:ins`, §17.13.5.18), so
// a tracked edit has no plain length delta and claims its whole paragraph for the batch.

import type { PlannedOperation } from './plan-types.ts';
import type { StoryPlan } from './plan-planner-types.ts';
import { refused } from './plan-results.ts';

export function paragraphConflict(
  plan: StoryPlan,
  paragraphId: string,
  message: string,
  tracked = false
): PlannedOperation {
  const detail =
    tracked || plan.trackedClaims.has(paragraphId)
      ? 'tracked-paragraph-claimed'
      : 'paragraph-claimed';
  return refused('conflicting-operations', message, detail);
}
