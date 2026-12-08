/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The empty review pane's text, shared by the React and Vue rails.
//
// With `revisionsIn: 'balloons'` the pane lists no tracked change (`w:ins`, CT_RunTrackChange,
// ECMA-376 Part 1 §17.13.5.18; `w:del`, §17.13.5.14) and no reply to one: a balloon at the
// text shows them. A pane with no card then must not say that the document has no changes.

import {
  reviewPaneListsItem,
  type ReviewPaneItemFields,
  type RevisionDisplay,
} from '@docx-editor.dev/core/editor';

/** The translation key of the empty pane's text. */
export type ReviewEmptyLabelKey = 'review.empty' | 'review.emptyInBalloons';

/**
 * The text of an empty review pane. `items` is the unfiltered queue. When the setting keeps
 * some of its items out of the pane, the text tells the reader where they are.
 */
export function reviewEmptyLabelKey(
  revisionsIn: RevisionDisplay,
  items: readonly ReviewPaneItemFields[]
): ReviewEmptyLabelKey {
  return items.some((item) => !reviewPaneListsItem(revisionsIn, item))
    ? 'review.emptyInBalloons'
    : 'review.empty';
}
