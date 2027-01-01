// Layout work that can pause between units, as generators.
//
// A long table is one block, and laying it out took seconds in one task while a large document
// opened. The table paginator and the layout functions above it are generators: each yield is
// a point where an opening slice may stop and give the page a turn. Every synchronous caller
// drains them, so outside an opening nothing pauses and the answer is the same.

import type { PageRecord, SemanticLayout } from './semantic-records.ts';
import { withFieldResultsMode, type FieldResultsMode } from '../store/package/field-result-mode.ts';
import { withFieldDate } from './field-date.ts';

/** Body rows a table paginator places between two pause points. */
export const TABLE_ROWS_PER_STEP = 8;

/** Cell budget between rows while resolving styles or measuring column widths. */
export const TABLE_CELLS_PER_STEP = 512;

/**
 * The pages a body pass has completed so far, reported between blocks. `finalize` turns a page
 * list into a publishable layout (page fields, list labels) without touching the session, for
 * a host that shows these pages before the pass ends.
 */
export interface LayoutProgress {
  readonly pages: readonly PageRecord[];
  readonly finalize?: (pages: readonly PageRecord[]) => SemanticLayout;
  /**
   * False when the pass advances state that `snapshotLayoutSession` does not cover, so a host
   * that pauses it must finish it before laying out again; it cannot put it back.
   */
  readonly restorable?: boolean;
  /**
   * Asks a pass that is not restorable to end at its next consistent point, for a newer edit
   * that replaces its answer. The pass still returns a layout that matches its session; the
   * next pass continues from there.
   */
  readonly wrapUp?: () => void;
  /**
   * The pass has written its end state to the session and only finishes its answer (the
   * headers and footers off the screen, `surface-furniture-later.ts`): a host that pauses it
   * drops it for a newer edit without putting anything back, and shows `pages` as they are.
   */
  readonly settled?: boolean;
  /**
   * The pass reports these pages from inside a long body w:tbl (CT_Tbl, ECMA-376 Part 1
   * §17.4.37), between w:tr rows (CT_Row, §17.4.78). An opening shows such pages before the
   * pass ends, so it need not place every later row first.
   */
  readonly inTable?: boolean;
  /**
   * The pages near the screen are final, although `pages` can hold pages of the previous pass
   * before and after them until this pass ends (`table-width-fragments.ts`). A host can show
   * `pages` at once, however few pages are left.
   */
  readonly screenReady?: boolean;
}

/** Steps that end with a `T`, reporting progress at some pause points. */
export type LayoutSteps<T> = Generator<LayoutProgress | void, T, void>;

/** Run `steps` to the end. */
export function drainLayoutSteps<T>(steps: LayoutSteps<T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** How a layout call shows saved field results: their addressing, and the moment DATE shows. */
export interface FieldScope {
  readonly fieldResults?: FieldResultsMode;
  readonly fieldDate?: Date;
}

/** Run `run` with the field results mode and the field date of `scope` installed. */
export function withFieldScope<T>(scope: FieldScope, run: () => T): T {
  return withFieldResultsMode(scope.fieldResults, () => withFieldDate(scope.fieldDate, run));
}

/**
 * `steps` with `scope` installed around every resume, and around the `finalize` of each report,
 * so a pass that pauses reads the same field offsets and dates as one that runs straight
 * through.
 */
export function* stepsInFieldScope<T>(scope: FieldScope, steps: LayoutSteps<T>): LayoutSteps<T> {
  if (scope.fieldResults === undefined && scope.fieldDate === undefined) return yield* steps;
  for (;;) {
    const next = withFieldScope(scope, () => steps.next());
    if (next.done) return next.value;
    const progress = next.value;
    const finalize = progress?.finalize;
    yield finalize
      ? { ...progress, finalize: (pages) => withFieldScope(scope, () => finalize(pages)) }
      : progress;
  }
}
