import { PAGE_BREAK_CHAR } from '../store/package/hard-break.ts';
import { lineSegmentFor } from './line-segments.ts';
import { clipParagraphBox } from './paragraph-frame-clip.ts';
import { caretBoxOnLine } from './semantic-hit-test.ts';
import { verticalCellCaretInLayout } from './table-cell-text-direction.ts';
import type { PlacedLine } from './paragraph-lines.ts';
import type { LayoutBox, SemanticLayout } from './semantic-records.ts';
import type { CaretAtOptions, CaretGeometry, SemanticPosition } from './semantic-interaction.ts';

/**
 * Receives the box that a caret is measured from, for a reader that places it on the sheet.
 * Placement knows the story that draws the chosen line; the published geometry does not say it.
 */
export interface CaretStory {
  /** The box of the header, footer or note that draws the line. Undefined for a body line. */
  storyBox?: LayoutBox;
  /** The content box of the page that draws the line. A body line measures from it. */
  contentBox?: LayoutBox;
}

/** The caret at `box` on a line that placement chose. */
export function caretOnPlacedLine(
  layout: SemanticLayout,
  position: SemanticPosition,
  box: LayoutBox,
  placed: PlacedLine,
  story: CaretStory | undefined
): CaretGeometry {
  if (story) {
    story.storyBox = placed.storyBox;
    story.contentBox = placed.contentBox;
  }
  return verticalCellCaretInLayout(layout, {
    position,
    x: box.x,
    y: box.y,
    height: box.height,
    lineId: placed.line.id,
    pageIndex: placed.pageIndex,
  });
}

/** Resolve a local visual preference without changing the model boundary. */
export function preferredLineCaret(
  layout: SemanticLayout,
  position: SemanticPosition,
  catalog: readonly PlacedLine[],
  options: CaretAtOptions,
  story?: CaretStory
): CaretGeometry | null {
  if (options.preferredLineId === undefined) return null;
  for (const placed of catalog) {
    const { line, pageIndex, clipBox } = placed;
    if (
      line.id !== options.preferredLineId ||
      (options.preferredPageIndex !== undefined && pageIndex !== options.preferredPageIndex)
    )
      continue;
    const segment = lineSegmentFor(line, position.paragraphId);
    if (!segment || position.offset < segment.start || position.offset > segment.end) continue;
    const visibleSegment = {
      ...segment,
      // Break markers have no published advance, including empty field-result lines.
      spans: segment.spans.filter(
        (span) => (span.text !== '\n' && span.text !== PAGE_BREAK_CHAR) || span.box.width !== 0
      ),
    };
    const box = clipParagraphBox(
      { ...caretBoxOnLine(line, position.offset, options.measurer, visibleSegment), width: 0 },
      clipBox
    );
    if (!box) continue;
    return caretOnPlacedLine(layout, position, box, placed, story);
  }
  return null;
}
