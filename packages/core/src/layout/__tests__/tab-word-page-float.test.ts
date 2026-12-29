// A tab moves to the next line with an overflowing word (`w:tab`, Tab Character, `CT_Empty`,
// ECMA-376 Part 1, 17.3.3.32), and a word wider than that line breaks after the stop. A floating
// object that does not touch these lines (`wp:anchor`, `CT_Anchor`, 20.4.2.3) does not change
// that. `leading-tab-page-float.test.ts` covers the lines that a floating object narrows.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const OWNER = '/word/document.xml';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
/** A page with 468pt lines (`w:pgSz`, `CT_PageSz`, 17.6.13; `w:pgMar`, `CT_PageMar`, 17.6.11). */
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
  'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** A 43pt square shape with square wrapping, far below the test paragraph. */
const shape =
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>914400' +
  '</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>7000000' +
  '</wp:posOffset></wp:positionV><wp:extent cx="548640" cy="548640"/>' +
  '<wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="s"/><a:graphic>' +
  `<a:graphicData uri="${WPS}"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/>` +
  '<a:ext cx="548640" cy="548640"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
  '</wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

function layoutLines(
  drawing: string,
  sameParagraph: false | 'before' | 'after' = false,
  tabbed = `${run('Text')}<w:r><w:tab/></w:r>${run('L'.repeat(90))}`
) {
  const body = sameParagraph
    ? `<w:p>${sameParagraph === 'before' ? drawing + tabbed : tabbed + drawing}</w:p>`
    : `<w:p>${drawing}${run('Lead')}</w:p><w:p>${tabbed}</w:p>`;
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}"><w:body>${body}${SECTION}</w:body></w:document>`,
    { name: OWNER, contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const projections = indexInlineDrawingProjectionsInPart(read.part);
  const result = layoutSemanticDocument(read.part, 1, {
    // Each character is 6pt wide at 11pt, which the defaults set (`w:sz`, `CT_HpsMeasure`,
    // 17.3.2.38). Automatic stops are 36pt apart (`w:defaultTabStop`, 17.15.1.25).
    measurer: createFixedMeasurer(6, 14),
    styleCascade: elevenPointDefaults(),
    defaultTabStopPt: 36,
    inlineDrawingLayout: {
      ownerPartName: OWNER,
      projectionForAtom: (id: string) => projections.get(id) ?? null,
      project: (node: Parameters<typeof projectDrawing>[0]) =>
        projections.get(node.id) ??
        projectDrawing(node, { ownerPartName: OWNER, limits: DEFAULT_DRAWING_PROJECTION_LIMITS }),
      resourceOf: () => ({ kind: 'missing', partName: null, reason: 'no-resource' }),
    } as never,
  });
  const fragments = paragraphFragmentsOf(result.pages[0]!);
  return fragments.at(-1)!.lines;
}

const cases = [
  ['no floating object', '', false, 0],
  ['a floating object in an earlier paragraph', shape, false, 0],
  // The anchor takes one offset and no room.
  ['an anchor before the text of the paragraph', shape, 'before', 1],
  ['an anchor after the word', shape, 'after', 0],
] as const;

for (const [name, drawing, place, first] of cases) {
  test(`the tab moves down with the word, which breaks after the stop: ${name}`, () => {
    const lines = layoutLines(drawing, place);

    // The line is 468pt wide and the tab reaches 36pt, which leaves room for 72 characters.
    expect(lines.map((line) => line.spans.map((span) => span.text).join(''))).toEqual([
      'Text',
      `\t${'L'.repeat(72)}`,
      'L'.repeat(18),
    ]);
    expect(lines.map((line) => line.range.start)).toEqual([0, first + 4, first + 77]);
    const words = lines.slice(1).map((line) => line.spans.find((span) => span.text[0] === 'L')!);
    expect(words[1]!.range.end).toBe(first + 95);
    expect(words[0]!.box.x - lines[0]!.spans[0]!.box.x).toBeCloseTo(36, 5);
    expect(words[1]!.box.x).toBeCloseTo(lines[0]!.spans[0]!.box.x, 5);
  });
}

test('a square wrap below the line leaves the right stop at the end of the visible text', () => {
  const tabbed =
    '<w:pPr><w:tabs><w:tab w:val="right" w:pos="4000"/></w:tabs></w:pPr>' +
    run('Label') +
    '<w:r><w:tab/></w:r>' +
    '<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">Tail </w:t></w:r>';
  for (const drawing of ['', shape]) {
    const [line] = layoutLines(drawing, false, tabbed);
    const tail = line!.spans.find((span) => span.text.startsWith('Tail'))!;
    expect(tail.box.x).toBeCloseTo(176, 5);
  }
});
