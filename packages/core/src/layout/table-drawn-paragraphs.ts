// Whether a table row that was laid out again still draws the same paragraphs on its page.
//
// The heights and line counts of a row do not answer this. A view that leaves out a tracked
// paragraph mark (CT_TrackChange) joins two paragraphs into one block, so its lines can draw
// either of them. The mark can be deleted or moved away (w:del and w:moveFrom, ECMA-376 Part 1
// §17.13.5.15 and §17.13.5.21), or, in the original view, inserted or moved here (w:ins and
// w:moveTo, §17.13.5.20 and §17.13.5.26). When the row breaks across pages, a new column width
// can move a word of the first paragraph to the next page and keep every line count.

import { logicalLineSegments } from './line-segments.ts';
import { hasSingleOwner } from './story-fragments.ts';
import type { ParagraphFragmentRecord, TableRowFragmentRecord } from './semantic-records.ts';

/** A line, span or drawing of `fragment` names a paragraph other than its own. */
export function namesOtherParagraphs(fragment: ParagraphFragmentRecord): boolean {
  if (hasSingleOwner(fragment)) return false;
  const own = fragment.paragraphId;
  for (const line of fragment.lines ?? []) {
    if (line.range.paragraphId !== own) return true;
    for (const span of line.spans) if (span.range.paragraphId !== own) return true;
    for (const drawing of line.drawings ?? []) if (drawing.paragraphId !== own) return true;
  }
  return false;
}

function drawnParagraphs(fragment: ParagraphFragmentRecord): readonly string[] {
  const drawn = new Set<string>();
  for (const line of fragment.lines)
    for (const segment of logicalLineSegments(line)) drawn.add(segment.paragraphId);
  return [...drawn];
}

/** Both rows draw the same paragraphs in the same logical order, cell by cell. */
export function sameDrawnParagraphs(a: TableRowFragmentRecord, b: TableRowFragmentRecord): boolean {
  return (
    a.cells.length === b.cells.length &&
    a.cells.every((cell, index) => {
      const blocks = b.cells[index]!.blocks;
      if (cell.blocks === blocks) return true;
      return (
        cell.blocks.length === blocks.length &&
        cell.blocks.every((before, at) => {
          const after = blocks[at]!;
          if (before === after) return true;
          if (before.kind !== 'paragraph' || after.kind !== 'paragraph') return false;
          if (before.paragraphId !== after.paragraphId) return false;
          // An ordinary fragment draws the paragraph that it names, and no other one.
          if (!namesOtherParagraphs(before) && !namesOtherParagraphs(after)) return true;
          const drawn = drawnParagraphs(after);
          const previous = drawnParagraphs(before);
          return (
            previous.length === drawn.length && previous.every((id, place) => id === drawn[place])
          );
        })
      );
    })
  );
}

/** Collects {@link sameDrawnParagraphs} over the fragments that one table update replaces. */
export function drawnParagraphCheck() {
  let unchanged = true;
  return {
    /** False once a replaced fragment draws other paragraphs than before. */
    get unchanged(): boolean {
      return unchanged;
    },
    /**
     * Compares the rows of one fragment. A row in `placed` that only moved keeps its lines, so
     * it needs no comparison. A row that was laid out again can break its lines elsewhere.
     */
    keeps(
      before: readonly TableRowFragmentRecord[],
      after: readonly TableRowFragmentRecord[],
      placed?: readonly { readonly moved?: true }[]
    ): boolean {
      const same = after.every(
        (row, index) => placed?.[index]?.moved || sameDrawnParagraphs(before[index]!, row)
      );
      if (!same) unchanged = false;
      return same;
    },
  };
}
