// Character formatting that a table of contents row copies from its heading.

import type { OoxmlNode } from './ooxml-tree.ts';
import type { TocEntryPlan } from './toc-build.ts';

/** One stretch of a row's text and the run properties its run holds. */
export interface TocTextFormat {
  /** End offset in the row's text. The stretch starts where the previous one ends. */
  readonly end: number;
  /** Children for the run's `w:rPr`, as the heading has them. Empty for a plain run. */
  readonly properties: readonly OoxmlNode[];
}

/** An entry ready to write: its text cut into stretches that cover all of it, in order. */
export interface TocRowPlan extends TocEntryPlan {
  /** Absent when the whole row is one plain run. */
  readonly formats?: readonly TocTextFormat[];
}
