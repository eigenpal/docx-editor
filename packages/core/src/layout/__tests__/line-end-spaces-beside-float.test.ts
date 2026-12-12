// Spaces at the end of a line beside a wrapping object (`wp:wrapSquare`, Square Wrapping,
// ECMA-376 Part 1, 20.4.2.17) hang at the edge of the passage, as they hang at the margin of a
// full line. A run of spaces wider than the passage (`w:t`, Text, 17.3.3.31) never moves to a
// line of its own, so the text after it keeps its place.

import { expect, test } from 'bun:test';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { crosses, hangingRoom } from '../line-end-whitespace.ts';
import { layoutContext, load, squareAnchorAtLeft } from './anchored-drawing-test-fixtures.ts';

const measurer = createFixedMeasurer(6, 14);
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** A 468pt column with a 144pt picture at its right edge; text wraps in the 324pt passage. */
function layout(anchorRuns: string, after: string) {
  const xml = squareAnchorAtLeft({ text: 'X' })
    .replace(
      '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset>',
      `<wp:positionH relativeFrom="column"><wp:posOffset>${324 * 12_700}</wp:posOffset>`
    )
    .replace('<w:r><w:t>X</w:t></w:r></w:p>', `${anchorRuns}</w:p><w:p>${run(after)}</w:p>`);
  const part = load(xml);
  const result = layoutSemanticDocument(part, 1, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    compatibilityMode: 15,
  });
  return linesOf(result) as LineRecord[];
}
const text = (line: LineRecord) => line.spans.map((span) => span.text).join('');

test('a space run wider than the passage beside a wrapping object hangs on its line', () => {
  // 30 spaces of 6pt end exactly at the passage edge; the other 30 overflow it.
  const lines = layout(run('Label:') + run(' '.repeat(60)), 'Next');
  expect(lines.map(text)).toEqual(['Label:' + ' '.repeat(60), 'Next']);
  expect(lines[1]!.box.y).toBeCloseTo(lines[0]!.box.y + lines[0]!.box.height, 4);
});

test('a space run that fits the passage keeps the same lines', () => {
  const lines = layout(run('Label:') + run(' '.repeat(10)), 'Next');
  expect(lines.map(text)).toEqual(['Label:' + ' '.repeat(10), 'Next']);
});

test('only a passage with no room widens the room of its line-end spaces', () => {
  // No room left beside the object: hanging spaces fit against the line itself.
  expect(hangingRoom(true, 0, 80)).toBe(80);
  // A line with room keeps it: punctuation already past the margin (line width 102 of 100)
  // does not let the space after it stay on the line.
  expect(hangingRoom(true, 100, 102)).toBe(100);
  expect(crosses(true, { width: 102 }, 3, 100)).toBe(true);
  expect(hangingRoom(false, 0, 80)).toBe(0);
});
