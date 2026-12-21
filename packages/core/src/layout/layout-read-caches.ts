import { carryFragmentPageRoutes } from './fragment-page-routes.ts';
import { carryParagraphPageRoutes } from './paragraph-lines.ts';
import { carryBodyOnlyPages } from './previous-body-pages.ts';
import { carryTableCaretContexts } from './table-caret-context.ts';
import type { SemanticLayout } from './semantic-records.ts';

/** Carry geometry-free reads through metadata wrappers that preserve paragraph membership. */
export function carryLayoutReadCaches(
  previous: SemanticLayout,
  next: SemanticLayout,
  retained = next
): void {
  carryTableCaretContexts(previous, next);
  carryParagraphPageRoutes(previous, next);
  carryFragmentPageRoutes(previous, next);
  // A wrapper keeps each sheet in place and adds none, so a body-only list stays body-only.
  carryBodyOnlyPages(previous.pages, next.pages);
  // w:vAlign (CT_VerticalJc, ECMA-376 Part 1 §17.6.23) can move the displayed
  // pages. The next layout still starts with the original, top-aligned pages.
  if (retained !== next) carryBodyOnlyPages(previous.pages, retained.pages);
}
