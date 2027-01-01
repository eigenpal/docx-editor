// The review VIEW a surface shows, kept apart from the projection its layout performs.
//
// There are four review views; the layout knows three projections. Simple Markup is the fourth:
// it lays out the proposal and paints a red change bar where the view answered a change.
// The surface names the view, the layout gets the projection, and paint gets the bars.

import {
  DEFAULT_REVISION_DISPLAY_MODE,
  EMPTY_REVISION_AUTHOR_SET,
  revisionIncluded,
  layoutProjectionOf,
  withPlainResolvedMarkup,
  type ReviewDisplayMode,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from '../layout/revision-projection.ts';
import type { ReviewItem } from '../store/store/review-items.ts';
import type { ChangeBarsMode } from '../output/semantic-paint-change-bars.ts';

/** A read for lanes inside this package. The public surface contract does not have it. */
export interface RevisionFilterRead {
  /** Whether a reviewer or tracked-change filter makes the page differ from the review view. */
  filtersRevisions(): boolean;
  /** The file shows formatting marks but only the proposed text. */
  hidesContentChanges(): boolean;
}

/** The first document can choose its own display mode unless the host sets one. */
export function initialReviewMode(
  initial: ReviewDisplayMode | undefined,
  enabled: boolean
): ReviewDisplayMode {
  const view = initial ?? (enabled ? 'all-markup' : 'proposed');
  if (!['all-markup', 'simple-markup', 'proposed', 'original'].includes(view))
    throw new TypeError('Invalid reviewDisplayMode');
  if (!enabled && view !== 'proposed')
    throw new TypeError('reviewDisplayMode requires a review module');
  return view;
}

export function contentProjectionOf(
  surface: Partial<RevisionFilterRead> & {
    revisionDisplayMode(): ReviewDisplayMode;
  }
): RevisionDisplayMode {
  return surface.hidesContentChanges?.()
    ? 'proposed'
    : layoutProjectionOf(surface.revisionDisplayMode());
}

export interface ReviewViewState {
  /** The view the reader chose, as the chrome names it. */
  readonly view: () => ReviewDisplayMode;
  /** The projection the layout performs for it: Simple Markup lays out the proposal. */
  readonly projection: () => RevisionDisplayMode;
  /** Which change bars paint draws: the view's own, not the projection's. */
  readonly changeBars: () => ChangeBarsMode;
  /** A mode choice also clears any saved category filter. */
  readonly unchanged: (mode: ReviewDisplayMode) => boolean;
  readonly hidesContentChanges: () => boolean;
  /** Adopt a view. */
  readonly set: (mode: ReviewDisplayMode) => void;
  /**
   * The reviewer filter the layout gets. With a review module the views resolve as standard:
   * kept content paints plain. The free engine keeps its own reading of the proposal —
   * insertions in the author's ink — unless the file hides those changes.
   */
  readonly filter: (base: RevisionAuthorFilter | undefined) => RevisionAuthorFilter | undefined;
  /**
   * The toggle: a click on a change bar swaps Simple and All Markup through the surface's
   * own setter, whose change notification the host already mirrors. Nothing without a review
   * module: the free engine's bars are not a toggle into views it cannot name.
   */
  readonly toggleByChangeBar: () => void;
}

// w:revisionView (CT_TrackChangesView, §17.15.1.69) controls w:ins and w:del
// (CT_RunTrackChange, §17.13.5.18 and §17.13.5.14) separately from w:rPrChange
// (CT_RPrChange, §17.13.5.31) and w:pPrChange (CT_PPrChange, §17.13.5.29).
// Keep the host's author and decision filters intact. A choice of mode removes only
// the saved setting. The same base filter must yield a stable layout input.
function onlyCategory(format: boolean) {
  let previous: RevisionAuthorFilter | undefined;
  let result: RevisionAuthorFilter | undefined;
  return (base: RevisionAuthorFilter | undefined) => {
    if (!result || previous !== base) {
      previous = base;
      result = {
        ...base,
        hiddenAuthors: base?.hiddenAuthors ?? EMPTY_REVISION_AUTHOR_SET,
        cacheKey: (base?.cacheKey ?? '') + (format ? '|format-only' : '|content-only'),
        includes: (change) =>
          (change.kind === 'format') === format && (!base || revisionIncluded(base, change)),
        // Node-addressed changes are structural insertions and deletions.
        includesNode: format ? () => false : base?.includesNode,
      };
    }
    return result;
  };
}

export function createReviewViewState(
  initial: ReviewDisplayMode | undefined,
  reviewEnabled: boolean,
  apply: (mode: ReviewDisplayMode) => void,
  {
    hideContentChanges,
    hideFormattingChanges,
  }: {
    hideContentChanges: boolean;
    hideFormattingChanges: boolean;
  },
  session: { reviewItems(): readonly ReviewItem[] }
): ReviewViewState {
  let category: ReturnType<typeof onlyCategory> | undefined;
  if (!initial && reviewEnabled && hideContentChanges !== hideFormattingChanges) {
    // When no formatting mark remains to show, the standard No Markup view suffices.
    if (
      !hideContentChanges ||
      session
        .reviewItems()
        .some((item) => item.kind === 'revision' && item.revisionKind === 'format')
    )
      category = onlyCategory(hideContentChanges);
  }
  let view: ReviewDisplayMode =
    initial ?? (hideContentChanges && !category ? 'proposed' : DEFAULT_REVISION_DISPLAY_MODE);
  const plain = reviewEnabled || (hideContentChanges && view === 'proposed');
  return {
    view: () => view,
    projection: () => layoutProjectionOf(view),
    changeBars: () => {
      // The free engine paints the proposal WITH its insertions attributed, so it keeps the
      // bars beside them too; the review views draw theirs, and the resolved ones none.
      if (!plain) return 'all-markup';
      return view === 'all-markup' || view === 'simple-markup' ? view : 'none';
    },
    unchanged: (mode) => mode === view && !category,
    hidesContentChanges: () => !!category && hideContentChanges,
    set: (mode) => {
      view = mode;
      category = undefined;
    },
    filter: (base) => {
      if (category) return category(base);
      return plain && layoutProjectionOf(view) !== 'all-markup'
        ? withPlainResolvedMarkup(base)
        : base;
    },
    toggleByChangeBar: () => {
      if (!reviewEnabled) return;
      apply(view === 'simple-markup' ? 'all-markup' : 'simple-markup');
    },
  };
}
