// A header paragraph and its own floating picture, placed from the edge of the page.
//
// `wp:anchor` (CT_Anchor, ECMA-376 Part 1, 20.4.2.3) positions the picture. `wp:positionH`
// (CT_PosH, 20.4.2.10) with `relativeFrom="page"` (ST_RelFromH, 20.4.3.4) measures it from the
// edge of the sheet, not from the text area of the header (`w:hdr`, CT_HdrFtr, 17.10.4). The
// lines of the paragraph wrap around the picture (`wp:wrapSquare`, CT_WrapSquare, 20.4.2.17) at
// that place and at its `wp:positionV` place (CT_PosV, 20.4.2.11).

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createParagraphLayoutCache,
  layoutHeaderFooterStory,
} from '../index.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';
import { align, floatRun, layOutTurnedFloat, offset, polygon } from './turned-float-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** The text width of a Letter page with 72 pt margins. */
const CONTENT_WIDTH = 468;
/** The line pitch of the fixed measurer. */
const LINE = 10;
const HEIGHT = 40;
type Cache = ReturnType<typeof createParagraphLayoutCache<readonly PendingLine[]>>;

interface PictureOptions {
  /** `wp:positionH`: points from the page edge, or the whole element. */
  readonly x?: number | string;
  /** `wp:positionV`: points from the paragraph, or the whole element. */
  readonly y?: number | string;
  readonly width?: number;
  readonly wrap?: string;
}
const picture = ({ x = 72, y = 0, width = CONTENT_WIDTH, wrap }: PictureOptions = {}) =>
  floatRun({
    kind: 'picture',
    rot: 0,
    size: { width, height: HEIGHT },
    horizontal: typeof x === 'string' ? x : offset('H', 'page', x),
    vertical: typeof y === 'string' ? y : offset('V', 'paragraph', y),
    ...(wrap ? { wrap } : {}),
  });
const run = (text: string) => (text ? `<w:r><w:t>${text}</w:t></w:r>` : '');
const paragraph = (inner: string) => `<w:p>${inner}</w:p>`;

interface StoryOptions {
  readonly kind?: 'hdr' | 'ftr';
  readonly mode?: number;
  readonly margins?: readonly [left: number, right: number];
  readonly headerDistance?: number;
  readonly cache?: Cache;
}
function layStory(blocks: string, options: StoryOptions = {}) {
  const { kind = 'hdr', mode = 15, margins = [72, 72], headerDistance = 0, cache } = options;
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
    undefined,
    {
      pageNumber: 1,
      pageWidth: margins[0] + CONTENT_WIDTH + margins[1],
      pageHeight: 792,
      marginLeft: margins[0],
      marginRight: margins[1],
      marginTop: 72,
      marginBottom: 72,
      storyDistance: headerDistance,
    },
    undefined,
    { compatibilityMode: mode }
  );
}

const round = (value: number) => Math.round(value * 100) / 100;
const firstLine = (fragment: ParagraphFragmentRecord) => {
  const { box, spans } = fragment.lines[0]!;
  const text = spans.find((span) => span.text.trim());
  return { y: round(box.y), x: text ? round(text.box.x) : null };
};
type Story = ReturnType<typeof layStory>;
const firstLines = (story: Story) =>
  story.fragments.flatMap((block) => (block.kind === 'paragraph' ? [firstLine(block)] : []));
const only = (options: PictureOptions, text = '', story: StoryOptions = {}) =>
  firstLines(layStory(paragraph(picture(options) + run(text)), story))[0]!;

describe('a header paragraph and its own picture on the page base', () => {
  test.each([
    ['paragraph', 0],
    ['page', 0],
    ['page', 36],
  ] as const)('moves below a full-width picture (%s base, header at %i pt)', (base, distance) => {
    const y = offset('V', base, base === 'page' ? distance : 0);
    for (const text of ['', 'Right']) {
      const story = layStory(paragraph(picture({ y }) + run(text)), { headerDistance: distance });
      expect(firstLines(story)).toEqual([{ y: HEIGHT, x: text ? 0 : null }]);
      expect(round(story.flowHeight)).toBe(HEIGHT + LINE);
      // The picture stays at the left text margin.
      expect(round(story.anchoredDrawings![0]!.x)).toBe(0);
    }
  });

  test('uses only the room that is really beside the picture', () => {
    // 13pt is less than a quarter inch, so it holds no line. 68pt holds one.
    expect(only({ width: 455 })).toEqual({ y: HEIGHT, x: null });
    expect(only({ width: 400 })).toEqual({ y: 0, x: null });
    expect(only({ width: 400 }, 'Right')).toEqual({ y: 0, x: 400 });
  });

  test('measures a zero offset from the edge of the sheet', () => {
    // The picture spans 0 to 468 of the sheet, so it covers 0 to 396 of the text area.
    expect(only({ x: 0 }, 'Right')).toEqual({ y: 0, x: 396 });
    // A picture that stays in the page margin leaves the text alone.
    expect(only({ x: 0, width: 60 }, 'Right')).toEqual({ y: 0, x: 0 });
  });

  test('aligns the picture on the page', () => {
    expect(only({ x: align('H', 'page', 'center') }, 'Right')).toEqual({ y: HEIGHT, x: 0 });
    // The picture covers 72 to 540 of the text area, and the text fits before it.
    expect(only({ x: align('H', 'page', 'right') }, 'Right')).toEqual({ y: 0, x: 0 });
  });

  test('a clearing break ignores a picture that stays in the page margin', () => {
    const lines = (x: number) => {
      const blocks = picture({ x, width: 60 }) + run('A') + '<w:r><w:br w:clear="all"/></w:r>';
      const block = layStory(paragraph(blocks + run('B'))).fragments[0]!;
      if (block.kind !== 'paragraph') throw new Error('expected a paragraph');
      return block.lines.map((line) => round(line.box.y));
    };
    expect(lines(0)).toEqual([0, LINE]);
    expect(lines(72)).toEqual([0, HEIGHT]);
  });

  test('a warm cache follows the page margins', () => {
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    for (const [margins, x] of [
      [[72, 72], 100],
      [[90, 54], 82],
      [[172, 0], 0],
      [[72, 72], 100],
    ] as const)
      expect(only({ width: 100 }, 'Right', { margins, cache })).toEqual({ y: 0, x });
  });
});

describe('header and footer paragraphs that the page base does not move', () => {
  test('a picture that starts below the first line', () => {
    expect(only({ y: 14 }, 'Right')).toEqual({ y: 0, x: 0 });
    expect(only({ y: offset('V', 'page', 14) }, 'Right')).toEqual({ y: 0, x: 0 });
  });

  test.each([
    ['no wrap', '<wp:wrapNone/>', 0],
    ['top-and-bottom wrap', '<wp:wrapTopAndBottom/>', HEIGHT],
  ])('a picture with %s', (_name, wrap, y) => {
    expect(only({ wrap }, 'Right')).toEqual({ y, x: 0 });
  });

  test('text before compatibility mode 15', () => {
    for (const mode of [12, 14]) expect(only({}, 'Right', { mode })).toEqual({ y: 0, x: 0 });
  });

  test('a tight wrap and a footer keep the cell-flow position', () => {
    const square = polygon([
      [0, 0],
      [0, 21600],
      [21600, 21600],
      [21600, 0],
      [0, 0],
    ]);
    const wrap = `<wp:wrapTight wrapText="bothSides">${square}</wp:wrapTight>`;
    expect(only({ wrap }, 'Right')).toEqual({ y: 0, x: 0 });
    expect(only({}, 'Right', { kind: 'ftr' })).toEqual({ y: 0, x: 0 });
  });

  test('a table cell stands in for the page', () => {
    // `w:tc` (CT_Tc, 17.4.65) lays the picture out, so its page base is the cell.
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>' +
      `${paragraph(picture({ x: 0, width: 100 }) + run('Cell'))}</w:tc></w:tr></w:tbl><w:p/>`;
    for (const margins of [
      [72, 72],
      [90, 54],
    ] as const) {
      const block = layStory(table, { margins }).fragments[0]!;
      if (block.kind !== 'table') throw new Error('expected a table');
      const cell = block.rows[0]!.cells[0]!;
      const inner = cell.blocks[0]!;
      if (inner.kind !== 'paragraph') throw new Error('expected a paragraph');
      expect(firstLine(inner).x! - cell.box.x).toBeCloseTo(100, 5);
    }
  });
});

test('the body starts below the header line that the picture moves down', async () => {
  // The header starts 20pt below the page top. The page has 50pt side margins.
  const bodyTop = async (mode: number) => {
    const { layout } = await layOutTurnedFloat({
      mode,
      story: 'header',
      float: {},
      headerBlocks: paragraph(
        '<w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>' +
          floatRun({
            kind: 'picture',
            rot: 0,
            size: { width: 500, height: 180 },
            horizontal: offset('H', 'page', 50),
            vertical: offset('V', 'paragraph', 0),
          })
      ),
    });
    const page = layout.pages[0]!;
    const block = page.fragments[0]!;
    if (block.kind !== 'paragraph') throw new Error('expected a paragraph');
    const line = block.lines[0]!.box;
    return { top: page.contentBox.y - page.box.y + line.y, height: line.height };
  };
  const modern = await bodyTop(15);
  expect(modern.top).toBeCloseTo(20 + 180 + modern.height, 5);
  // Before mode 15 the header line stays behind the picture.
  expect((await bodyTop(12)).top).toBeCloseTo(20 + 180, 5);
});
