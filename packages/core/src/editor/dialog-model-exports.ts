// The dialog models the React and Vue dialogs share, re-exported from `index.ts` as one group
// so `index.ts` stays under its line cap. They are internal to the adapters.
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
/** The Bookmark dialog's list order and name rules, shared by the React and Vue dialogs (internal to the adapters). */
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
