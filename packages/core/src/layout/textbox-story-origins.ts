// The upright text box stories a page draws, with where their blocks sit.
//
// A text box story (`w:txbxContent`, CT_TxbxContent, ECMA-376 Part 1, 20.4.2.38) takes any
// block-level content, tables included. Its blocks are laid out from the story's content
// origin inside the box, so a read that wants every table or cell a page draws visits these
// stories with that origin, as it visits a header, a footer, or a note with its box.

import { furnitureTextboxDrawingsOnPage } from './furniture-textbox-records.ts';
import type { PageRecord } from './semantic-records.ts';
import { textboxDrawingsOnPage, type TextboxDrawingRecord } from './textbox-drawing-records.ts';

/** A text box story on a page and the page-content offset of its content origin. */
export interface PlacedTextboxStory {
  readonly story: TextboxDrawingRecord['textboxStory'];
  readonly x: number;
  readonly y: number;
}

const byPage = new WeakMap<PageRecord, readonly PlacedTextboxStory[]>();

/**
 * The upright text box stories of the body and the furniture of `page`. A turned story has no
 * upright cell geometry and takes no caret, so it is left out.
 */
export function uprightTextboxStoriesOnPage(page: PageRecord): readonly PlacedTextboxStory[] {
  const cached = byPage.get(page);
  if (cached) return cached;
  const found: PlacedTextboxStory[] = [];
  const add = (drawing: TextboxDrawingRecord, origin: Readonly<{ x: number; y: number }>) => {
    const story = drawing.textboxStory;
    if (story.contentRotation !== undefined) return;
    found.push(
      Object.freeze({
        story,
        x: origin.x + story.contentOffset.x,
        y: origin.y + story.contentOffset.y,
      })
    );
  };
  for (const drawing of textboxDrawingsOnPage(page)) add(drawing, drawing);
  for (const record of furnitureTextboxDrawingsOnPage(page)) add(record.drawing, record.origin);
  const frozen = Object.freeze(found);
  byPage.set(page, frozen);
  return frozen;
}

/** Whether two pages draw the same text box story records, so reads over them agree. */
export function sameTextboxStories(before: PageRecord, after: PageRecord): boolean {
  if (before === after) return true;
  // The same body blocks and anchored drawings draw the same body text boxes, so only the
  // furniture's can differ. This keeps a furniture update from reading every body line.
  if (before.fragments === after.fragments && before.anchoredDrawings === after.anchoredDrawings) {
    const a = furnitureTextboxDrawingsOnPage(before);
    const b = furnitureTextboxDrawingsOnPage(after);
    return (
      a.length === b.length &&
      a.every((record, index) => record.drawing.textboxStory === b[index]!.drawing.textboxStory)
    );
  }
  const a = uprightTextboxStoriesOnPage(before);
  const b = uprightTextboxStoriesOnPage(after);
  return a.length === b.length && a.every((entry, index) => entry.story === b[index]!.story);
}
