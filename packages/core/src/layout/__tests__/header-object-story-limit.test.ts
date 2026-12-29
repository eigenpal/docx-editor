// The half-sheet limit of a header, and a first line that starts below its own floating object.
//
// `w:hdr` (CT_HdrFtr, ECMA-376 Part 1, 17.10.4) holds the paragraph. `wp:anchor` (CT_Anchor,
// 20.4.2.3) with `wp:wrapSquare` (CT_WrapSquare, 20.4.2.17) puts the object over the full text
// width. The body starts below the header (`w:pgMar`, CT_PageMar, 17.6.11).

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { limitFurnitureStory } from '../furniture-story-limit.ts';
import { createFixedMeasurer, layoutHeaderFooterStory } from '../index.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';
import { floatRun, layOutTurnedFloat, offset } from './turned-float-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** A Letter sheet with 72 pt margins, so the limit is 396 pt. */
const SHEET = { width: 612, height: 792, margin: 72 } as const;
const CONTENT_WIDTH = 468;
/** The line pitch of the fixed measurer. */
const LINE = 10;

interface PictureOptions {
  readonly base?: 'paragraph' | 'page';
  readonly y?: number;
  readonly width?: number;
  readonly wrap?: string;
  readonly distB?: number;
}
const picture = (
  height: number,
  { base = 'paragraph', y = 0, width = CONTENT_WIDTH, wrap, distB = 0 }: PictureOptions = {}
) =>
  floatRun({
    kind: 'picture',
    rot: 0,
    size: { width, height },
    horizontal: offset('H', 'page', SHEET.margin),
    vertical: offset('V', base, y),
    dist: { t: 0, b: distB, l: 0, r: 0 },
    ...(wrap ? { wrap } : {}),
  });
const run = (text: string) => (text ? `<w:r><w:t>${text}</w:t></w:r>` : '');
const paragraph = (text: string, objects = '') => `<w:p>${objects}${run(text)}</w:p>`;
const PAGE_FIELD = '<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>';
const table = (cell: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr></w:tbl>`;

interface StoryOptions {
  readonly kind?: 'hdr' | 'ftr';
  readonly mode?: number;
  readonly distance?: number;
}
const pageContext = (pageNumber: number, storyDistance: number) => ({
  pageNumber,
  pageWidth: SHEET.width,
  pageHeight: SHEET.height,
  marginLeft: SHEET.margin,
  marginRight: SHEET.margin,
  marginTop: SHEET.margin,
  marginBottom: SHEET.margin,
  storyDistance,
});
function unlimited(blocks: string, { kind = 'hdr', mode = 15, distance = 0 }: StoryOptions = {}) {
  const name = kind === 'hdr' ? '/word/header1.xml' : '/word/footer1.xml';
  const read = readOoxmlPart(
    `<w:${kind} xmlns:w="${W}" xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main" xmlns:pic="${DML}/picture" xmlns:r="${REL}">${blocks}</w:${kind}>`,
    { name, contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return layoutHeaderFooterStory(
    read.part,
    CONTENT_WIDTH,
    createFixedMeasurer(6, 11),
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
    pageContext(1, distance),
    undefined,
    { compatibilityMode: mode }
  );
}
const limited = (blocks: string, options?: StoryOptions) =>
  limitFurnitureStory(unlimited(blocks, options), SHEET.height);

type Story = ReturnType<typeof unlimited>;
const lineTops = (story: Pick<Story, 'fragments'>) =>
  story.fragments.flatMap((block) =>
    block.kind === 'paragraph' ? block.lines.map((line) => Math.round(line.box.y * 100) / 100) : []
  );

describe('a first header line below its own full-width object', () => {
  test.each([372, 383, 391, 396, 406])('stays below an object %i pt tall', (height) => {
    for (const text of ['', 'Label']) {
      const story = limited(paragraph(text, picture(height)));
      expect(lineTops(story)).toEqual([height]);
      expect(story.flowHeight).toBeCloseTo(height + LINE, 6);
    }
  });

  test.each([
    [0, 404],
    [36, 440],
  ])('stays below an object on the page base, with the header at %i pt', (distance, height) => {
    const blocks = paragraph('Label', picture(height, { base: 'page' })) + paragraph('Second');
    const story = limited(blocks, { distance });
    expect(lineTops(story)).toEqual([404, 404 + LINE]);
    expect(story.flowHeight).toBeCloseTo(404 + 2 * LINE, 6);
  });

  test('counts the distance below the object as part of the room', () => {
    expect(lineTops(limited(paragraph('Label', picture(391, { distB: 5 }))))).toEqual([396]);
  });

  test('stays when the story is laid out for another page', () => {
    const blocks = paragraph('Label', picture(391)) + PAGE_FIELD;
    const story = limited(blocks).withPageContext(pageContext(12, 0));
    expect(lineTops(story)).toEqual([391, 391 + LINE]);
    expect(story.flowHeight).toBeCloseTo(391 + 2 * LINE, 6);
  });

  test('puts the body below the kept lines', async () => {
    const { layout } = await layOutTurnedFloat({
      mode: 15,
      story: 'header',
      float: {},
      headerBlocks: paragraph(
        'Label',
        floatRun({
          kind: 'picture',
          rot: 0,
          size: { width: 500, height: 395 },
          horizontal: offset('H', 'page', 50),
          vertical: offset('V', 'paragraph', 0),
        })
      ),
    });
    const page = layout.pages[0]!;
    const header = page.header!;
    expect(lineTops(header)).toEqual([395]);
    expect(header.box.height).toBeGreaterThan(400);
    expect(page.contentBox.y).toBeCloseTo(header.box.y + header.box.height, 6);
  });
});

describe('the half-sheet limit still cuts', () => {
  const lines = (count: number) => paragraph('Text').repeat(count);

  test('text that has no object above it', () => {
    expect(lineTops(limited(lines(45)))).toHaveLength(39);
  });

  test('text after the first line, by its own height', () => {
    // The object takes 200 pt, and 39 lines of 10 pt fit in 396 pt.
    const story = limited(paragraph('Label', picture(200)) + lines(45));
    expect(lineTops(story)).toHaveLength(39);
    expect(story.flowHeight).toBeCloseTo(200 + 39 * LINE, 6);
  });

  test('a line below an object that ends far past the middle of the sheet', () => {
    for (const height of [410, 700, 792]) {
      const story = limited(paragraph('Label', picture(height)));
      expect(story.fragments).toEqual([]);
      expect(story.flowHeight).toBe(0);
      expect(story.anchoredDrawings).toHaveLength(1);
    }
  });

  test('a line below a top-and-bottom object', () => {
    const wrap = '<wp:wrapTopAndBottom/>';
    expect(lineTops(limited(paragraph('Label', picture(391, { wrap }))))).toEqual([]);
  });

  test('a line below the object of a later paragraph', () => {
    const story = limited(paragraph('First') + paragraph('Label', picture(383)));
    expect(lineTops(story)).toEqual([0]);
  });

  test('a story that opens with a table', () => {
    const blocks = table(paragraph('Cell', picture(391))) + lines(45);
    const story = unlimited(blocks);
    expect(story.objectClearance).toBeUndefined();
    expect(limitFurnitureStory(story, SHEET.height).flowHeight).toBeLessThanOrEqual(396);
  });
});

test('no room is left out where the first line does not move below its own square object', () => {
  const clearance = (blocks: string, options?: StoryOptions) =>
    unlimited(blocks, options).objectClearance;
  const label = (options?: PictureOptions) => paragraph('Label', picture(300, options));
  expect(clearance(label())).toBeCloseTo(300, 6);
  expect(clearance(label(), { mode: 14 })).toBeUndefined();
  expect(clearance(label(), { kind: 'ftr' })).toBeUndefined();
  // Text fits beside this one.
  expect(clearance(label({ width: 300 }))).toBeUndefined();
  // This one starts below the first line.
  expect(clearance(label({ y: 50 }))).toBeUndefined();
});
