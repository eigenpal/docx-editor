// The caret motion vocabulary, and the paragraph motions in it.
//
// Paragraph motion moves the caret by `w:p` (Paragraph, ECMA-376 Part 1 §17.3.1.22): to a
// paragraph's start or end, or to the next or previous paragraph. The edges of a paragraph
// are its first and last caret stops in logical order, so a right-to-left paragraph starts at
// its right edge on screen.

import type { CaretGeometry, SemanticPosition } from './semantic-interaction.ts';

/**
 * One caret movement, in standard editing vocabulary.
 *
 * Visual rather than logical where the two differ: `left` means left on screen, which in
 * right-to-left text is forward through the string.
 *
 * Paragraph motions (Ctrl+Up/Down, and Option or Alt+Up/Down):
 *
 * - `paragraphStart` goes to the start of the caret's paragraph. From that start, it goes to
 *   the start of the previous paragraph.
 * - `nextParagraphStart` goes to the start of the next paragraph. In the last paragraph, it
 *   goes to the end of that paragraph.
 * - `paragraphEnd` goes to the end of the caret's paragraph. From that end, it goes to the
 *   end of the next paragraph.
 *
 * Paragraph motions stay in the active story. On a line that merges several
 * paragraphs in a resolved review view, the caret stops at each paragraph in the line.
 */
export type NavigationCommand =
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'wordLeft'
  | 'wordRight'
  | 'lineStart'
  | 'lineEnd'
  | 'documentStart'
  | 'documentEnd'
  | 'pageUp'
  | 'pageDown'
  | 'paragraphStart'
  | 'nextParagraphStart'
  | 'paragraphEnd';

/** The paragraph motions of {@link NavigationCommand}. */
export type ParagraphNavigationCommand = Extract<
  NavigationCommand,
  'paragraphStart' | 'nextParagraphStart' | 'paragraphEnd'
>;

export function isParagraphNavigation(
  command: NavigationCommand
): command is ParagraphNavigationCommand {
  return (
    command === 'paragraphStart' || command === 'nextParagraphStart' || command === 'paragraphEnd'
  );
}

/**
 * Where a paragraph motion takes the caret, or null when the caret's paragraph is not in
 * `order`. At the first or last paragraph, the caret takes that paragraph's edge.
 *
 * `order` is the story's paragraphs in reading order. `stopsOf` gives one paragraph's caret
 * stops; a paragraph without stops, such as one hidden in the current view, is passed over.
 */
export function moveByParagraph(
  position: SemanticPosition,
  command: ParagraphNavigationCommand,
  order: readonly string[],
  stopsOf: (paragraphId: string) => readonly CaretGeometry[]
): { position: SemanticPosition; desiredX: null } | null {
  const index = order.indexOf(position.paragraphId);
  if (index < 0) return null;
  const edge = (paragraphId: string, end: boolean): SemanticPosition | null => {
    const stops = stopsOf(paragraphId);
    if (stops.length === 0) return null;
    let offset = stops[0]!.position.offset;
    for (const stop of stops) {
      offset = end
        ? Math.max(offset, stop.position.offset)
        : Math.min(offset, stop.position.offset);
    }
    return { paragraphId, offset };
  };
  const neighbour = (step: -1 | 1, end: boolean): SemanticPosition | null => {
    for (let at = index + step; at >= 0 && at < order.length; at += step) {
      const found = edge(order[at]!, end);
      if (found) return found;
    }
    return null;
  };
  const start = edge(position.paragraphId, false);
  const end = edge(position.paragraphId, true);
  if (!start || !end) return null;
  let target: SemanticPosition;
  if (command === 'paragraphStart') {
    target = position.offset > start.offset ? start : (neighbour(-1, false) ?? start);
  } else if (command === 'nextParagraphStart') {
    target = neighbour(1, false) ?? end;
  } else {
    target = position.offset < end.offset ? end : (neighbour(1, true) ?? end);
  }
  return { position: target, desiredX: null };
}

/** A story's caret stops grouped by paragraph, in the order the stops give the paragraphs. */
export function stopsByParagraph(stops: readonly CaretGeometry[]): Map<string, CaretGeometry[]> {
  const grouped = new Map<string, CaretGeometry[]>();
  for (const stop of stops) {
    const own = grouped.get(stop.position.paragraphId);
    if (own) own.push(stop);
    else grouped.set(stop.position.paragraphId, [stop]);
  }
  return grouped;
}
