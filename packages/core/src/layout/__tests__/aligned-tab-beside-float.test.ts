// A line beside a wrapping object (`wp:wrapSquare`, Square Wrapping, ECMA-376 Part 1,
// 20.4.2.17) keeps the earlier placement of text at a center or right stop (`w:tab` in
// `w:tabs`, Custom Tab Stop, `CT_TabStop`, 17.3.1.37). The right bound of aligned text and the
// rule for its end spaces apply to lines with one passage only: beside the object the stop
// aligns the whole text with its end spaces, and a word that passes the edge wraps.

import { expect, test } from 'bun:test';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { layoutContext, load, squareAnchorAtLeft } from './anchored-drawing-test-fixtures.ts';

const measurer = createFixedMeasurer(6, 14);
const tab = '<w:r><w:tab/></w:r>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const words = (count: number) => Array.from({ length: count }, () => 'wwwww').join(' ');

/** A 468pt column with a 144pt picture at its left edge; the paragraph wraps beside it. */
function layout(content: string, stop: string, compatibilityMode = 15) {
  const xml = squareAnchorAtLeft({ text: 'X' })
    .replace(
      '<w:p><w:r><w:drawing>',
      `<w:p><w:pPr><w:tabs>${stop}</w:tabs></w:pPr><w:r><w:drawing>`
    )
    .replace('<w:r><w:t>X</w:t></w:r>', content);
  const part = load(xml);
  const result = layoutSemanticDocument(part, 1, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    compatibilityMode,
  });
  return linesOf(result) as LineRecord[];
}
const texts = (lines: readonly LineRecord[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join(''));
const endOf = (line: LineRecord, text: string) => {
  const span = line.spans.findLast((candidate) => candidate.text.startsWith(text))!;
  return span.box.x + measurer.measure(text, span.style);
};

test('text centered on a stop beside a wrapping object wraps the word that passes the edge', () => {
  const lines = layout(tab + run(words(7)), '<w:tab w:val="center" w:pos="7200"/>');
  expect(texts(lines)).toEqual([`\t${words(6)} `, 'wwwww']);
  expect(lines[0]!.spans[0]!.box.x).toBe(144);
});

test('end spaces beside a wrapping object stay in the width that a right stop aligns', () => {
  const lines = layout(tab + run('omega   '), '<w:tab w:val="right" w:pos="9360"/>');
  expect(lines).toHaveLength(1);
  // Three spaces of 60/11 pt each end at the 468pt stop, so the word ends before it.
  expect(endOf(lines[0]!, 'omega')).toBeCloseTo(468 - (3 * 60) / 11, 4);
});

test('a legacy mode beside a wrapping object brings a stop past the edge back to the edge', () => {
  const lines = layout(tab + run(words(4)), '<w:tab w:val="right" w:pos="10000"/>', 14);
  expect(lines).toHaveLength(1);
  expect(endOf(lines[0]!, 'wwwww')).toBeCloseTo(468, 4);
});

/** A 144pt picture at the right edge of the 468pt column: the passage beside it ends at 324pt. */
function layoutBesideRightObject(stop: string, content = run('Name') + tab + run('value')) {
  const xml = squareAnchorAtLeft({ text: 'X' })
    .replace(
      '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset>',
      `<wp:positionH relativeFrom="column"><wp:posOffset>${324 * 12_700}</wp:posOffset>`
    )
    .replace(
      '<w:p><w:r><w:drawing>',
      `<w:p><w:pPr><w:tabs>${stop}</w:tabs></w:pPr><w:r><w:drawing>`
    )
    .replace('<w:r><w:t>X</w:t></w:r>', content);
  const part = load(xml);
  const result = layoutSemanticDocument(part, 1, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    compatibilityMode: 15,
  });
  return linesOf(result) as LineRecord[];
}

test('a tab whose stop a wrapping object covers to the line end opens the next line', () => {
  const lines = layoutBesideRightObject('<w:tab w:val="left" w:pos="7200"/>');
  expect(texts(lines)[0]).toBe('Name');
  // A stop inside the passage keeps the tab and its text on the first line.
  expect(texts(layoutBesideRightObject('<w:tab w:val="left" w:pos="3600"/>'))).toEqual([
    'Name\tvalue',
  ]);
});

test('a right stop or positional tab that ends the line beside the object keeps its line', () => {
  // Right alignment (`w:ptab`, `CT_PTab`, 17.3.3.23) aligns nothing at the covered stop, so the
  // line does not close. A left stop there still opens the next line (above).
  const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
  expect(texts(layoutBesideRightObject('', run('Name') + ptab))).toEqual(['Name\t']);
  expect(
    texts(layoutBesideRightObject('<w:tab w:val="right" w:pos="9360"/>', run('Name') + tab))
  ).toEqual(['Name\t']);
});
