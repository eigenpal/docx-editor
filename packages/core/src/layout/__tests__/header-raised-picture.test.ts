// A header table that moves below a picture raised over it by a later header paragraph.
//
// `w:hdr` (CT_HdrFtr, ECMA-376 Part 1, 17.10.4) holds the table and the paragraph. `wp:anchor`
// (CT_Anchor, 20.4.2.3) places the picture through `wp:positionV` (CT_PosV, 20.4.2.11), with
// `wp:wrapSquare` (CT_WrapSquare, 20.4.2.17) and `wp:effectExtent` (CT_EffectExtent, 20.4.2.6).
// The body starts below the header (`w:pgMar`, CT_PageMar, 17.6.11).

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createParagraphLayoutCache,
  layoutHeaderFooterStory,
} from '../index.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import type { BlockFragmentRecord } from '../semantic-records.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';
import { floatRun, layOutTurnedFloat, offset } from './turned-float-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CONTENT_WIDTH = 468;
const HEADER_TOP = 35.45;
const LINE = 12;

interface PictureOptions {
  readonly y?: number;
  readonly x?: number;
  readonly base?: 'paragraph' | 'page' | 'line' | 'margin';
  readonly distB?: number;
  readonly effectB?: number;
  readonly behind?: boolean;
  readonly wrap?: string;
}
const picture = ({
  y = -37.66,
  x = 409.05,
  base = 'paragraph',
  distB = 0,
  effectB = 0.55,
  behind = false,
  wrap,
}: PictureOptions = {}) =>
  floatRun({
    kind: 'picture',
    rot: 0,
    size: { width: 85.9, height: 36.95 },
    horizontal: offset('H', 'column', x),
    vertical: offset('V', base, y),
    dist: { t: 0, b: distB, l: 0, r: 0 },
    effect: { l: 0, t: 0, r: 0, b: effectB },
    behind,
    ...(wrap ? { wrap } : {}),
  });
const paragraph = (text = '', objects = '', properties = '') =>
  `<w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" w:line="${LINE * 20}" w:lineRule="exact"/></w:pPr>${objects}` +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
interface TableOptions {
  readonly rows?: readonly number[];
  readonly width?: number;
  readonly cell?: string;
  readonly properties?: string;
}
const table = ({
  rows = [15],
  width = 453,
  cell = paragraph('Cell'),
  properties = '<w:tblLayout w:type="fixed"/>',
}: TableOptions = {}) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${width * 20}" w:type="dxa"/>${properties}<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid>` +
  rows
    .map(
      (height) =>
        `<w:tr><w:trPr><w:trHeight w:val="${height * 20}"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr>`
    )
    .join('') +
  '</w:tbl>';

interface StoryOptions {
  readonly kind?: 'hdr' | 'ftr';
  readonly mode?: number;
  readonly cache?: ReturnType<typeof createParagraphLayoutCache<readonly PendingLine[]>>;
}
function layStory(blocks: string, { kind = 'hdr', mode = 15, cache }: StoryOptions = {}) {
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
    cache,
    undefined,
    undefined,
    128,
    undefined,
    undefined,
    layoutContext(read.part, name),
    undefined,
    'pictures',
    {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      marginLeft: 72,
      marginRight: 72,
      marginTop: 72,
      marginBottom: 72,
      storyDistance: HEADER_TOP,
    },
    undefined,
    { compatibilityMode: mode }
  );
}
type Story = ReturnType<typeof layStory>;
const tops = (blocks: readonly BlockFragmentRecord[]) => blocks.map((block) => block.box.y);
const opening = (story: Story) => tops(story.fragments)[0]!;
const pictureTop = (story: Story) => story.anchoredDrawings![0]!.y;

/** The header moved down by `move`, with the picture where the flow first put it. */
function expectMoved(story: Story, move: number, flowHeight: number, top: number) {
  expect(opening(story)).toBeCloseTo(move, 2);
  expect(story.flowHeight).toBeCloseTo(flowHeight + move, 2);
  expect(story.anchoredDrawings).toHaveLength(1);
  expect(pictureTop(story)).toBeCloseTo(top, 2);
}

describe('a header table under a picture raised by a later paragraph', () => {
  const raised = (options?: PictureOptions) => paragraph('Label', picture(options));

  test('moves below the picture with the rest of the header', () => {
    const story = layStory(table() + raised() + paragraph('Second'));
    expectMoved(story, 14.84, 15 + 2 * LINE, 15 - 37.66);
    const [first, second, third] = tops(story.fragments);
    expect(second! - first!).toBeCloseTo(15, 6);
    expect(third! - second!).toBeCloseTo(LINE, 6);
    const [cell] = story.fragments[0]!.kind === 'table' ? story.fragments[0]!.rows[0]!.cells : [];
    expect(cell!.blocks[0]!.box.y).toBeCloseTo(14.84, 2);
  });

  test.each([
    ['empty cells', table({ cell: paragraph() }) + raised()],
    ['an empty anchor paragraph', table() + paragraph('', picture())],
    ['a picture behind the text', table() + raised({ behind: true })],
    ['an automatic table layout', table({ properties: '' }) + raised()],
  ])('moves with %s', (_name, blocks) => {
    expectMoved(layStory(blocks), 14.84, 15 + LINE, 15 - 37.66);
  });

  test.each([
    ['a taller row', [30]],
    ['two rows', [15, 15]],
  ])('moves further below %s', (_name, rows) => {
    expectMoved(layStory(table({ rows }) + raised()), 29.84, 30 + LINE, 30 - 37.66);
  });

  test('counts a paragraph between the table and the anchor', () => {
    const story = layStory(table() + paragraph('Between') + raised());
    expectMoved(story, 26.84, 15 + 2 * LINE, 27 - 37.66);
  });

  test('moves by the part of the picture below the table top only', () => {
    expectMoved(layStory(table() + raised({ y: -50 })), 2.5, 15 + LINE, 15 - 50);
  });

  test('counts the bottom distance and the effect extent', () => {
    const blocks = (options: PictureOptions) => table() + raised(options) + paragraph('Second');
    expectMoved(layStory(blocks({ effectB: 0 })), 14.29, 15 + 2 * LINE, 15 - 37.66);
  });

  test('does not wrap the anchor paragraph around the picture that it moved below', () => {
    // 84 characters of 5.5 pt fit in the 468 pt line, but not in the 409 pt beside the picture.
    const blocks = paragraph(`${'word '.repeat(16)}last`, picture({ distB: 9 }));
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    // The second layout reads the lines of the first one.
    for (let pass = 0; pass < 2; pass += 1) {
      const story = layStory(table() + blocks, { cache });
      expectMoved(story, 23.84, 15 + LINE, 15 - 37.66);
      const anchor = story.fragments[1]!;
      if (anchor.kind !== 'paragraph') throw new Error('Missing the anchor paragraph');
      expect(anchor.lines).toHaveLength(1);
    }
    const beside = layStory(blocks).fragments[0]!;
    if (beside.kind !== 'paragraph') throw new Error('Missing the wrapped paragraph');
    expect(beside.lines).toHaveLength(2);
  });

  test('moves below a picture positioned from the page', () => {
    const story = layStory(table() + raised({ base: 'page', y: 13 }));
    // The record of a page-based picture counts from the top margin (72 pt).
    expectMoved(story, 13 + 37.5 - HEADER_TOP, 15 + LINE, 13 - 72);
  });

  test('moves once when the header is laid out for another page', () => {
    const field =
      '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
      '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>';
    const story = layStory(table() + raised() + field);
    for (const pageNumber of [2, 12])
      expectMoved(
        story.withPageContext({ pageNumber, pageCount: 12, storyTop: HEADER_TOP } as never),
        14.84,
        15 + 2 * LINE,
        15 - 37.66
      );
  });
});

describe('a header table that keeps its place', () => {
  const kept = (blocks: string, options?: StoryOptions) =>
    expect(opening(layStory(blocks, options))).toBeCloseTo(0, 6);
  const label = (options?: PictureOptions) => paragraph('Label', picture(options));

  test.each([-60, 0, 12])('with the picture %f pt from its paragraph', (y) => {
    kept(table() + label({ y }));
  });

  test.each([
    ['no wrapping', { wrap: '<wp:wrapNone/>' }],
    ['one-sided wrapping', { wrap: '<wp:wrapSquare wrapText="left"/>' }],
    ['a position from the line', { base: 'line' as const }],
  ])('with a picture that has %s', (_name, options) => {
    kept(table() + label(options));
  });

  test('beside the picture', () => {
    kept(table({ width: 204 }) + label());
  });

  test('below a paragraph with the picture', () => {
    const story = layStory(paragraph('Label', picture()) + table());
    expect(tops(story.fragments)[1]).toBeCloseTo(LINE, 6);
  });

  test('before mode 15, and in a footer', () => {
    kept(table() + label(), { mode: 14 });
    kept(table() + label(), { kind: 'ftr' });
  });

  test('next to a second picture, a text frame, or a floating table', () => {
    kept(table() + paragraph('Label', picture() + picture({ x: 0, y: 60 })));
    kept(
      table() +
        label() +
        paragraph(
          'Frame',
          '',
          '<w:framePr w:w="1000" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="1" w:y="9000"/>'
        )
    );
  });
});

test.each([
  [15, 14.84],
  [14, 0],
])('in mode %i the body starts %f pt lower', async (mode, move) => {
  // The sheet is 600 pt wide with 50 pt margins. The header starts at 20 pt.
  const lay = async (y: number) => {
    const { page, drawing } = await layOutTurnedFloat({
      mode,
      story: 'header',
      float: {},
      headerBlocks:
        table({ rows: [30], width: 480 }) +
        paragraph('Label', picture({ y })) +
        paragraph('Second'),
    });
    return { page, drawing };
  };
  const [moved, plain] = [await lay(-52.66), await lay(-80)];
  expect(moved.page.contentBox.y - plain.page.contentBox.y).toBeCloseTo(move, 2);
  expect(moved.page.header!.fragments[0]!.box.y).toBeCloseTo(move, 2);
  expect(moved.drawing.y).toBeCloseTo(30 - 52.66, 2);
});

test('the table of a full document moves below a picture positioned from the page', async () => {
  const lay = (base: 'page' | 'paragraph', y: number) =>
    layOutTurnedFloat({
      mode: 15,
      story: 'header',
      float: {},
      headerBlocks: table({ rows: [30], width: 480 }) + paragraph('Label', picture({ base, y })),
    });
  // The header starts at 20 pt, so 10 pt from the page is 40 pt above the anchor paragraph.
  const [page, own] = [await lay('page', 10), await lay('paragraph', -40)];
  for (const { page: sheet } of [page, own])
    expect(sheet.header!.fragments[0]!.box.y).toBeCloseTo(10 + 37.5 - 20, 2);
  expect(page.page.contentBox.y).toBeCloseTo(own.page.contentBox.y, 6);
});
