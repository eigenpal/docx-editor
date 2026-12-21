// The body pages of a published layout.
//
// A notes pass publishes the body with note-only overflow sheets inserted, and that published
// layout is what the session keeps as the previous pass. A body pass reuses previous pages by
// the count of body pages its checkpoints completed. Read against the published list, that
// count reached past a sheet the notes pass added, so a resumed pass took the sheet in as a
// body page and counted it in every page's section page count. A fresh pass never does.

import { remapPage } from './hf-layout.ts';
import type { PageRecord, SemanticLayout } from './semantic-records.ts';

const bodyLayouts = new WeakMap<SemanticLayout, SemanticLayout>();
// Page lists known to hold no note-only sheet. A body pass builds its list from the body pages
// of the previous layout and from pages it lays out itself, and it never mints a note sheet.
// A list enters this set only from such a pass or from a one-to-one copy of a marked list, so
// a resumed pass does not read every earlier page to prove what its producer already knows.
// Weak keys: a list leaves the set with its last layout.
const bodyOnlyPages = new WeakSet<readonly PageRecord[]>();

/** Records that `pages` holds no note-only sheet. Only a body pass may call this. */
export function markBodyOnlyPages(pages: readonly PageRecord[]): void {
  bodyOnlyPages.add(pages);
}

/**
 * Carries the mark of `from` to `to`. Call it only when `to` holds the pages of `from` in
 * the same order, each kept or replaced by a copy with the same `noteStream`.
 */
export function carryBodyOnlyPages(from: readonly PageRecord[], to: readonly PageRecord[]): void {
  if (from !== to && bodyOnlyPages.has(from)) bodyOnlyPages.add(to);
}

/**
 * `layout` without its note-only overflow sheets. A page after a removed sheet takes the
 * index and position the sheets before it gave up.
 */
export function previousBodyLayout(layout: SemanticLayout | null): SemanticLayout | null {
  if (!layout || bodyOnlyPages.has(layout.pages)) return layout;
  const cached = bodyLayouts.get(layout);
  if (cached) return cached;
  // Every body pass of every section asks; most layouts hold no note-only sheet.
  let notes = false;
  for (let at = 0; at < layout.pages.length && !notes; at += 1) {
    notes = layout.pages[at]!.noteStream !== undefined;
  }
  if (!notes) {
    bodyOnlyPages.add(layout.pages);
    return layout;
  }
  const pages: PageRecord[] = [];
  for (const page of layout.pages) {
    if (page.noteStream !== undefined) continue;
    const index = pages.length;
    pages.push(page.index === index ? page : remapPage(page, index, layout.pages[index]!.box.y));
  }
  bodyOnlyPages.add(pages);
  const body: SemanticLayout = { ...layout, pages };
  bodyLayouts.set(layout, body);
  return body;
}
