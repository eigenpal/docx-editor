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
