// The review and document-setting parts the toolbar draws as more than an icon button, and the
// named statics they add to `DocxEditor.Toolbar`. Split out of `DocxEditorToolbar.tsx`, which
// is at its line cap.

import type { ChromeSlotId } from '@docx-editor.dev/core/editor';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { ToolbarEditingMode } from './EditingMode';
import { ToolbarReviewers } from './Reviewers';
import { ToolbarLanguage } from './Language';
import { ToolbarHyphenation } from './parts';

/** Slot to part, merged into the toolbar's shaped parts. */
export const REVIEW_SHAPED_PARTS: Partial<
  Record<ChromeSlotId, (props: { hidden?: boolean }) => DocxEditorChildren>
> = {
  'review.editingMode': ToolbarEditingMode,
  'review.authors': ToolbarReviewers,
  'review.language': ToolbarLanguage,
};

/** The named statics of `DocxEditor.Toolbar` for these parts. */
export const REVIEW_NAMED_PARTS = {
  EditingMode: ToolbarEditingMode,
  Reviewers: ToolbarReviewers,
  Language: ToolbarLanguage,
  Hyphenation: ToolbarHyphenation,
};
