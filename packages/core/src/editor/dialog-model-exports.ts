// Dialog models shared by the React and Vue adapters.

/** The Split Cells dialog's counts and limits. */
export {
  SPLIT_CELL_FALLBACK_MAX,
  initialSplitCellCounts,
  readSplitCellCounts,
  type SplitCellCountProblem,
  type SplitCellCounts,
  type SplitCellLimits,
} from './split-cell-dialog-model.ts';

/** The fields a Page Setup dialog sends. */
export {
  pageSetupDialogChanges,
  pageSetupDialogDraft,
  type PageSetupDialogChanges,
  type PageSetupDialogDraft,
} from './page-setup-dialog-model.ts';

/** The Bookmark dialog's list order and name rules. */
export {
  bookmarkDialogInitialName,
  bookmarkDialogNameState,
  bookmarkDialogRows,
  goToBookmarkGroups,
  goToBookmarkMatch,
  goToBookmarkRows,
  goToBookmarkTarget,
  type BookmarkDialogNameState,
  type GoToBookmarkGroup,
  type BookmarkSortOrder,
} from './bookmark-dialog-model.ts';
export * from './page-numbers-dialog-model.ts';
export type { PageNumberFormat } from '../store/store/tree-op-section-page-numbering.ts';
/** The "Set numbering value" dialog's draft and command, shared by the React and Vue dialogs. */
export {
  NUMBERING_VALUE_MAX,
  initialNumberingValueDraft,
  isUnchangedNumberingValueDraft,
  numberingValueDraftForMode,
  numberingValueFixed,
  numberingValueFixedReason,
  numberingValuePreview,
  numberingValueReadKey,
  numberingValueRefusal,
  numberingValueOutcome,
  type NumberingValueOutcome,
  type NumberingValueDraft,
  type NumberingValueEditorCommand,
  type NumberingValueMode,
} from './numbering-value-dialog-model.ts';
/** What the "Set numbering value" dialog reads about the list item at the caret. */
export type { ListMarkerFormat, ListNumberingValue } from '../contracts/editor.ts';
