// Spaces at the end of a line beside a wrapping object (`wp:wrapSquare`, Square Wrapping,
// ECMA-376 Part 1, 20.4.2.17) hang at the edge of the passage, as they hang at the margin of a
// full line. A run of spaces wider than the passage (`w:t`, Text, 17.3.3.31) never moves to a
// line of its own, so the text after it keeps its place.

import { expect, test } from 'bun:test';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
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
