/**
 * The changes a Page Setup dialog sends, shared by the React and Vue dialogs.
 *
 * The dialog shows the caret section's page size (`pgSz`, `CT_PageSz`, ECMA-376 §17.6.13) and
 * margins (`pgMar`, `CT_PageMar`, §17.6.11). "Apply to: Whole document" writes the fields to the
 * `sectPr` of each section (§17.6.18). The sections can differ, so the dialog sends only the fields
 * that the user changed. A field the user did not change keeps its value in each section.
 */

/** The page setup fields of a Page Setup dialog draft, in twips. @internal */
export interface PageSetupDialogDraft {
  readonly pageWidthTwips: number;
  readonly pageHeightTwips: number;
  readonly orientation: 'portrait' | 'landscape';
  readonly marginTopTwips: number;
  readonly marginRightTwips: number;
  readonly marginBottomTwips: number;
  readonly marginLeftTwips: number;
}

/** Letter portrait with one-inch margins: the draft while no document is loaded. */
const DEFAULT_DRAFT: PageSetupDialogDraft = {
  pageWidthTwips: 12240,
  pageHeightTwips: 15840,
  orientation: 'portrait',
  marginTopTwips: 1440,
  marginRightTwips: 1440,
  marginBottomTwips: 1440,
  marginLeftTwips: 1440,
};

/**
 * Get the draft a Page Setup dialog opens with: the caret section's values, or Letter defaults
 * while no document is loaded.
 *
 * @internal
 */
export function pageSetupDialogDraft(
  // The `PageSetup` read shape, written out so the entry point names no extra type.
  pageSetup: {
    readonly pageWidthTwips: number;
    readonly pageHeightTwips: number;
    readonly orientation: 'portrait' | 'landscape';
    readonly marginsTwips: {
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
      readonly left: number;
    };
  } | null
): PageSetupDialogDraft {
  if (!pageSetup) return DEFAULT_DRAFT;
  return {
    pageWidthTwips: pageSetup.pageWidthTwips,
    pageHeightTwips: pageSetup.pageHeightTwips,
    orientation: pageSetup.orientation,
    marginTopTwips: pageSetup.marginsTwips.top,
    marginRightTwips: pageSetup.marginsTwips.right,
    marginBottomTwips: pageSetup.marginsTwips.bottom,
    marginLeftTwips: pageSetup.marginsTwips.left,
  };
}

/** The fields of a draft that differ from the values the dialog opened with. @internal */
export type PageSetupDialogChanges = Partial<PageSetupDialogDraft>;

const MARGIN_FIELDS = [
  'marginTopTwips',
  'marginRightTwips',
  'marginBottomTwips',
  'marginLeftTwips',
] as const;

/**
 * Get the fields that the user changed in a Page Setup dialog.
 *
 * A new page size sends the size and the orientation. An orientation change alone sends only the
 * orientation, so each section turns its own page size. The result is empty when nothing changed.
 *
 * @internal
 */
export function pageSetupDialogChanges(
  initial: PageSetupDialogDraft,
  draft: PageSetupDialogDraft
): PageSetupDialogChanges {
  const changes: { -readonly [K in keyof PageSetupDialogDraft]?: PageSetupDialogDraft[K] } = {};
  const sizeChanged =
    Math.min(initial.pageWidthTwips, initial.pageHeightTwips) !==
      Math.min(draft.pageWidthTwips, draft.pageHeightTwips) ||
    Math.max(initial.pageWidthTwips, initial.pageHeightTwips) !==
      Math.max(draft.pageWidthTwips, draft.pageHeightTwips);
  if (sizeChanged) {
    changes.pageWidthTwips = draft.pageWidthTwips;
    changes.pageHeightTwips = draft.pageHeightTwips;
    changes.orientation = draft.orientation;
  } else if (initial.orientation !== draft.orientation) {
    changes.orientation = draft.orientation;
  }
  for (const field of MARGIN_FIELDS) {
    if (initial[field] !== draft[field]) changes[field] = draft[field];
  }
  return changes;
}
