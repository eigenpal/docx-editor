// What the cells of an autofit table say about its columns beyond their minimums, as the
// minimum measuring in `table-autofit-widths.ts` collects it.
import type { SpanRequirement } from './table-autofit-distribution.ts';

/**
 * The content weight of an empty cell: 6 twips, before its margins. Measured in modes 14 and 15
 * at 6 to 24pt, for an empty paragraph, an empty run, and a lone space, whatever the font size.
 * It only shares out spare width. It is no minimum, and it does not widen an automatic table.
 */
const EMPTY_CONTENT_WEIGHT_PT = 0.3;

/** What a table's cells say about its columns beyond their minimums. */
export interface AutofitColumnContent {
  /** Each column's widest unwrapped content, with the insets of the widened geometry. */
  readonly maximums: number[];
  /**
   * What each column weighs when a stated table width leaves room to share: its maximum, where
   * a cell without content counts as {@link EMPTY_CONTENT_WEIGHT_PT}.
   */
  readonly spareWeights: number[];
  /** Columns no single-column cell gives a preferred width: sized by their content. */
  readonly sizedByContent: boolean[];
  /** The widest absolute preferred width a single-column cell states, where one does. */
  readonly preferredWidths: (number | undefined)[];
  /** Columns a single-column cell gives a percentage preferred width. */
  readonly percentColumns: boolean[];
  /**
   * Whether every cell states a positive percentage preferred width, spanning cells and
   * vertical merge continuations included.
   */
  percentOnly: boolean;
  /** Columns a single-column cell of horizontal text measured. */
  readonly measured: boolean[];
  /**
   * Each column's widest horizontal content insets, as its cells have them now. A table whose
   * minimums overflow keeps these whole and narrows only the content.
   */
  readonly insets: number[];
  /** The width each cell of vertical text has across the columns it covers. */
  readonly verticalHolds: SpanRequirement[];
  /** What each cell spanning several columns needs across them. */
  readonly spans: SpanRequirement[];
  /** A preferred-width fit also reserves space for hidden insertions and deletions. */
  markupSpans?: readonly SpanRequirement[];
}

export function emptyColumnContent(): AutofitColumnContent {
  return {
    maximums: [],
    spareWeights: [],
    sizedByContent: [],
    preferredWidths: [],
    percentColumns: [],
    percentOnly: true,
    measured: [],
    insets: [],
    verticalHolds: [],
    spans: [],
  };
}

/** Counts one single-column cell in its column's weight for spare width. */
export function noteSpareWeight(
  content: AutofitColumnContent,
  column: number,
  /** The cell's widest unwrapped line, without margins. */
  most: number,
  margins: number,
  /** What a `w:noWrap` cell holds, margins included. */
  held: number
): void {
  const weight = Math.max(held, Math.max(most, EMPTY_CONTENT_WEIGHT_PT) + margins);
  content.spareWeights[column] = Math.max(content.spareWeights[column] ?? 0, weight);
}

/** A table's column needs: its minimums now and once widened, and what its cells say. */
export interface AutofitColumnNeeds {
  readonly minimumsNow: number[];
  readonly ifWidened: number[];
  readonly content: AutofitColumnContent;
}

/**
 * Takes the larger need of each column between `needs` and a second reading of the same
 * table, such as the one that shows deleted content. `measure` fills the reading's widened
 * minimums and content and returns its minimums now.
 */
export function mergeMarkupNeeds(
  needs: AutofitColumnNeeds,
  measure: (widened: number[], content: AutofitColumnContent) => readonly number[]
): void {
  const { minimumsNow, ifWidened, content } = needs;
  const widened: number[] = [];
  const other = emptyColumnContent();
  const markupMinimums = measure(widened, other);
  content.markupSpans = other.spans;
  // A column that only hidden content measures has no minimum to compare in this view.
  if (!other.percentOnly || other.measured.some((own, column) => own && !content.measured[column]))
    content.percentOnly = false;
  for (const [column, minimum] of markupMinimums.entries()) {
    if (!other.measured[column]) continue;
    minimumsNow[column] = Math.max(minimumsNow[column]!, minimum);
    ifWidened[column] = Math.max(ifWidened[column]!, widened[column]!);
    content.insets[column] = Math.max(content.insets[column]!, other.insets[column]!);
    content.maximums[column] = Math.max(content.maximums[column]!, other.maximums[column]!);
    content.spareWeights[column] = Math.max(
      content.spareWeights[column] ?? 0,
      other.spareWeights[column] ?? 0
    );
  }
}
