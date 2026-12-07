// The dialog models that the React and Vue adapters share, re-exported from `index.ts` as one
// group. A name joins the public API only when it is listed here.

/** The Split Cells dialog's counts and limits. */
export {
  SPLIT_CELL_FALLBACK_MAX,
  initialSplitCellCounts,
  readSplitCellCounts,
  type SplitCellCountProblem,
  type SplitCellCounts,
  type SplitCellLimits,
} from './split-cell-dialog-model.ts';

/** The fields a Page Setup dialog sends. Internal: shared by the React and Vue dialogs. */
export {
  pageSetupDialogChanges,
  pageSetupDialogDraft,
  type PageSetupDialogChanges,
  type PageSetupDialogDraft,
} from './page-setup-dialog-model.ts';

/** The Bookmark dialog's list order and name rules (internal to the adapters). */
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
