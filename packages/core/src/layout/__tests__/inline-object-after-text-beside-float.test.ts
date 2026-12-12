// An inline picture after text on a line beside a square-wrapped float.
//
// ECMA-376 Part 1 §20.4.2.17 wrapSquare (CT_WrapSquare) wraps text on the sides of a floating
// object (§20.4.2.3 anchor, CT_Anchor). A line beside the object starts in the passage next to
// it. An inline object (§20.4.2.8 inline, CT_Inline) on that line needs room only in that
// passage: the text before it and the object itself. The move of the pen past the float does
// not count against the passage.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutHeaderFooterStory } from '../index.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12_700;
const CONTENT_WIDTH = 468;
const measurer = createFixedMeasurer(6, 11);

function graphic(id: number, width: number, height: number): string {
  const extent = `cx="${width * EMU}" cy="${height * EMU}"`;
  return (
    `<wp:extent ${extent}/>` +
    `<wp:docPr id="${id}" name="pic${id}"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>`
  );
}

/** A square-wrapped float 150pt wide and 52pt tall, 8pt from the column left. */
const FLOAT =
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="column"><wp:posOffset>${8 * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${EMU}</wp:posOffset></wp:positionV>` +
  graphic(1, 150, 52).replace('<wp:docPr', '<wp:wrapSquare wrapText="bothSides"/><wp:docPr') +
  '</wp:anchor></w:drawing></w:r>';

const inline = (width: number, height: number) =>
  '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
  graphic(2, width, height) +
  '</wp:inline></w:drawing></w:r>';
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;

function lay(inner: string) {
  const name = '/word/header1.xml';
  const xml =
    `<w:hdr xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
    `<w:p>${inner}</w:p><w:p>${text('Next')}</w:p></w:hdr>`;
  const read = readOoxmlPart(xml, {
    name,
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  });
  if (!read.ok) throw new Error(read.reason);
  const story = layoutHeaderFooterStory(
    read.part,
    CONTENT_WIDTH,
    measurer,
    name,
    undefined,
    undefined,
    undefined,
    128,
    undefined,
    undefined,
    layoutContext(read.part, name),
    undefined,
    undefined,
    {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      marginLeft: 72,
      marginRight: 72,
      marginTop: 72,
      marginBottom: 72,
      storyDistance: 36,
    },
    undefined,
    { compatibilityMode: 15 }
  );
  return story.fragments.flatMap((fragment) =>
    fragment.kind === 'paragraph'
      ? fragment.lines.map((line) => ({
          y: Math.round(line.box.y * 100) / 100,
          drawings: (line.drawings ?? []).map((drawing) => Math.round(drawing.x)),
        }))
      : []
  );
}

describe('an inline picture after text beside a square-wrapped float', () => {
  test.each([
    ['spaces', '    '],
    ['a word', 'ab '],
  ])('stays on the line beside the float after %s', (_name, before) => {
    // The passage beside the float is 468 - 158 = 310pt wide. It holds the text and the picture.
    // The 8pt passage left of the float is narrower than a quarter inch and holds nothing.
    const lines = lay(FLOAT + text(before) + inline(180, 42));
    expect(lines[0]!.y).toBe(0);
    expect(lines[0]!.drawings).toHaveLength(1);
    expect(lines[0]!.drawings[0]!).toBeGreaterThan(158);
    expect(lines[0]!.drawings[0]!).toBeLessThanOrEqual(158 + before.length * 6);
  });

  test('moves below the float when the passage cannot hold the text and the picture', () => {
    const lines = lay(FLOAT + text('ab ') + inline(320, 20));
    // The 310pt passage holds the word only. The picture opens the next line below the float.
    expect(lines[0]!.y).toBe(0);
    expect(lines[0]!.drawings).toEqual([]);
    expect(lines[1]!.drawings).toEqual([0]);
    expect(lines[1]!.y).toBeGreaterThanOrEqual(53);
  });
});
