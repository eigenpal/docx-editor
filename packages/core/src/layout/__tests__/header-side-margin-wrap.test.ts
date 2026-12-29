// Header and footer text beside a floating picture positioned from a side margin of the page.
//
// `wp:anchor` (CT_Anchor, ECMA-376 Part 1, 20.4.2.3) positions the picture, and `wp:positionH`
// (CT_PosH, 20.4.2.10) measures it from a side margin of the sheet (`leftMargin` and
// `rightMargin`, ST_RelFromH, 20.4.3.4). `wp:wrapSquare` (CT_WrapSquare, 20.4.2.17) wraps the
// text around the picture where it is, so a picture inside the margin leaves the text alone.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createParagraphLayoutCache,
  layoutHeaderFooterStory,
} from '../index.ts';
import type { BodyAnchorFrameBase } from '../body-flow-helpers.ts';
import { cellAnchorScope } from '../cell-anchor-layout.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import type { BlockFragmentRecord, PageRecord } from '../semantic-records.ts';
import { storyParagraphAnchorFlow } from '../story-own-anchors.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';
import {
  align,
  floatRun,
  layOutTurnedFloat,
  offset,
  type FloatOptions,
  type SectionOptions,
} from './turned-float-fixture.ts';

type Side = 'leftMargin' | 'rightMargin';
type Value = string | number;

const horizontal = (side: Side, value: Value) =>
  typeof value === 'string' ? align('H', side, value) : offset('H', side, value);

/** The header starts 20 pt below the sheet top. The picture starts 7 pt into its first line. */
function picture(side: Side, value: Value, extra: Partial<FloatOptions> & { gap?: number } = {}) {
  const { gap = 0, ...rest } = extra;
  return floatRun({
    kind: 'picture',
    rot: 0,
    size: { width: 10, height: 10 },
    horizontal: horizontal(side, value),
    vertical: offset('V', 'page', 27),
    dist: { t: 0, b: 0, l: gap, r: gap },
    ...rest,
  });
}

/** A 20 pt line of text against the margin that holds the picture. */
const beside = (side: Side, run: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/>' +
  `<w:jc w:val="${side === 'leftMargin' ? 'left' : 'right'}"/></w:pPr>${run}<w:r><w:t>Label</w:t></w:r></w:p>`;

function textEdge(blocks: readonly BlockFragmentRecord[], side: Side): number {
  const boxes = blocks.flatMap((block) =>
    block.kind === 'paragraph'
      ? block.lines.flatMap((line) => line.spans.filter((span) => span.text).map((s) => s.box))
      : []
  );
  expect(boxes.length).toBeGreaterThan(0);
  return side === 'leftMargin'
    ? Math.min(...boxes.map((box) => box.x))
    : Math.max(...boxes.map((box) => box.x + box.width));
}

interface HeaderOptions extends Partial<FloatOptions> {
  readonly gap?: number;
  readonly mode?: number;
  readonly mirrorMargins?: boolean;
}

/** The text edge and the picture, from the sheet's left edge, on pages 1 and 2. */
async function headerPages(side: Side, value: Value, options: HeaderOptions = {}) {
  const { mode = 15, mirrorMargins = false, ...float } = options;
  const section: SectionOptions = {
    pageWidth: 612,
    leftMargin: 90,
    rightMargin: 36,
    secondPage: true,
    mirrorMargins,
  };
  const { layout } = await layOutTurnedFloat({
    mode,
    story: 'header',
    section,
    float: {},
    headerBlocks: beside(side, picture(side, value, float)),
  });
  const read = (page: PageRecord) => {
    const header = page.header!;
    const left = header.box.x - page.box.x;
    return {
      text: left + textEdge(header.fragments, side),
      picture: left + header.anchoredDrawings![0]!.x,
    };
  };
  return [read(layout.pages[0]!), read(layout.pages[1]!)] as const;
}

type Row = readonly [value: Value, odd: number, even: number];
async function expectRows(side: Side, rows: readonly Row[], options: HeaderOptions = {}) {
  for (const [value, odd, even] of rows) {
    const [first, second] = await headerPages(side, value, options);
    expect([value, first.text, second.text]).toEqual([
      value,
      expect.closeTo(odd, 4),
      expect.closeTo(even, 4),
    ]);
  }
}

describe('header text beside a picture in a side margin', () => {
  for (const layoutInCell of [true, false]) {
    test(`text keeps its margin (layoutInCell ${layoutInCell})`, async () => {
      await expectRows(
        'leftMargin',
        [
          ['left', 90, 90],
          ['center', 90, 90],
          ['right', 90, 90],
          ['inside', 90, 90],
          ['outside', 90, 90],
          [0, 90, 90],
          [86, 96, 96],
        ],
        { layoutInCell }
      );
      await expectRows(
        'rightMargin',
        [
          ['left', 576, 576],
          ['center', 576, 576],
          ['right', 576, 576],
          ['inside', 576, 576],
          ['outside', 576, 576],
          [0, 576, 576],
          [-4, 572, 572],
        ],
        { layoutInCell }
      );
    });

    test(`wrap distances reach the text (layoutInCell ${layoutInCell})`, async () => {
      const options = { layoutInCell, gap: 4 };
      await expectRows(
        'leftMargin',
        [
          ['left', 90, 90],
          ['center', 90, 90],
          ['right', 94, 94],
          ['inside', 90, 94],
          ['outside', 94, 90],
          [0, 90, 90],
          [86, 100, 100],
        ],
        options
      );
      await expectRows(
        'rightMargin',
        [
          ['left', 572, 572],
          ['center', 576, 576],
          ['right', 576, 576],
          ['inside', 572, 576],
          ['outside', 576, 572],
          [0, 572, 572],
          [-4, 568, 568],
        ],
        options
      );
    });
  }

  test('the text and the picture use the same margins on mirrored pages', async () => {
    // Page 2 has a 36pt left and a 90pt right margin.
    for (const [side, value, text, x] of [
      ['leftMargin', 'inside', [90, 40], [0, 26]],
      ['leftMargin', 'outside', [94, 36], [80, 0]],
      // On page 2 the text fits in the passage before the picture.
      ['leftMargin', 86, [100, 36], [86, 86]],
      ['rightMargin', 'inside', [572, 522], [576, 602]],
      ['rightMargin', 'outside', [576, 518], [602, 522]],
      ['rightMargin', -4, [568, 514], [572, 518]],
    ] as const) {
      const pages = await headerPages(side, value, { gap: 4, mirrorMargins: true });
      for (const index of [0, 1] as const) {
        expect(pages[index].picture).toBeCloseTo(x[index], 4);
        expect(pages[index].text).toBeCloseTo(text[index], 4);
      }
    }
  });

  test('text ignores the picture without wrap, and in mode 14', async () => {
    for (const options of [{ wrap: '<wp:wrapNone/>' }, { mode: 14 }]) {
      await expectRows(
        'leftMargin',
        [
          ['right', 90, 90],
          [86, 90, 90],
        ],
        { gap: 4, ...options }
      );
      await expectRows(
        'rightMargin',
        [
          ['left', 576, 576],
          [-4, 576, 576],
        ],
        {
          gap: 4,
          ...options,
        }
      );
    }
  });
});

// `wp:positionV relativeFrom="page"` (CT_PosV, 20.4.2.11, ST_RelFromV, 20.4.3.5) places a picture
// from the sheet top. Each header line then wraps only around the pictures that it crosses.
describe('successive header lines and pictures that the page positions', () => {
  const VALUES = {
    leftMargin: ['left', 'center', 'right', 'inside', 'outside', 0, 86],
    rightMargin: ['left', 'center', 'right', 'inside', 'outside', 0, -4],
  } as const;
  const SIDES = ['leftMargin', 'rightMargin'] as const;
  /** One line for each value: seven at the left margin, then seven at the right margin. */
  const ROWS = SIDES.flatMap((side) => VALUES[side].map((value) => ({ side, value })));

  /** The text edge of each header line on pages 1 and 2, from the left edge of the sheet. */
  async function lineEdges(options: HeaderOptions = {}) {
    const { mode = 15, ...float } = options;
    const { layout } = await layOutTurnedFloat({
      mode,
      story: 'header',
      section: { pageWidth: 612, leftMargin: 90, rightMargin: 36, secondPage: true },
      float: {},
      headerBlocks: ROWS.map(({ side, value }, index) =>
        // Each picture is 7pt to 17pt below the top of its own 20pt line.
        beside(
          side,
          picture(side, value, { vertical: offset('V', 'page', 27 + 20 * index), ...float })
        )
      ).join(''),
    });
    return [0, 1].map((index) => {
      const page = layout.pages[index]!;
      const header = page.header!;
      expect(header.fragments.map((block) => block.box.y)).toEqual(ROWS.map((_, row) => 20 * row));
      return header.fragments.map(
        (block, row) =>
          Math.round((header.box.x - page.box.x + textEdge([block], ROWS[row]!.side)) * 100) / 100
      );
    });
  }

  for (const layoutInCell of [true, false]) {
    test(`each line wraps around its own picture only (layoutInCell ${layoutInCell})`, async () => {
      const edges = [90, 90, 90, 90, 90, 90, 96, 576, 576, 576, 576, 576, 576, 572];
      expect(await lineEdges({ layoutInCell })).toEqual([edges, edges]);
      expect(await lineEdges({ layoutInCell, gap: 4 })).toEqual([
        [90, 90, 94, 90, 94, 90, 100, 572, 576, 576, 572, 576, 572, 568],
        [90, 90, 94, 94, 90, 90, 100, 572, 576, 576, 576, 572, 572, 568],
      ]);
    });
  }

  test('every line keeps its margin without wrap, and in mode 14', async () => {
    const edges = [...Array(7).fill(90), ...Array(7).fill(576)];
    for (const options of [{ wrap: '<wp:wrapNone/>' }, { mode: 14 }])
      expect(await lineEdges({ gap: 4, ...options })).toEqual([edges, edges]);
  });
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CONTENT_WIDTH = 486;

function readStory(kind: 'hdr' | 'ftr', blocks: string) {
  const name = kind === 'hdr' ? '/word/header1.xml' : '/word/footer1.xml';
  const read = readOoxmlPart(
    `<w:${kind} xmlns:w="${W}" xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main" xmlns:pic="${DML}/picture" xmlns:r="${REL}">${blocks}</w:${kind}>`,
    {
      name,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind === 'hdr' ? 'header' : 'footer'}+xml`,
    }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

/** Lay `part` out on a sheet with these side margins and a 486 pt text area. */
function layStory(
  part: ReturnType<typeof readStory>,
  margins: { readonly left: number; readonly right: number },
  cache?: ReturnType<typeof createParagraphLayoutCache<readonly PendingLine[]>>
) {
  return layoutHeaderFooterStory(
    part,
    CONTENT_WIDTH,
    createFixedMeasurer(6, 12),
    'side-margin-wrap',
    cache,
    undefined,
    undefined,
    128,
    undefined,
    undefined,
    layoutContext(part, part.name),
    undefined,
    undefined,
    {
      pageNumber: 1,
      pageWidth: margins.left + CONTENT_WIDTH + margins.right,
      pageHeight: 792,
      marginLeft: margins.left,
      marginRight: margins.right,
      marginTop: 72,
      marginBottom: 72,
      storyDistance: 20,
    },
    undefined,
    { compatibilityMode: 15 }
  );
}

describe('a story with a side margin picture', () => {
  const NARROW = { left: 80, right: 46 };
  const WIDE = { left: 90, right: 36 };
  /** The picture at 86pt stays inside this left margin. */
  const WIDEST = { left: 110, right: 16 };

  test('a relayout with other margins does not reuse the old line breaks', () => {
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    const part = readStory('hdr', beside('leftMargin', picture('leftMargin', 86)));
    const edge = (margins: typeof WIDE) =>
      textEdge(layStory(part, margins, cache).fragments, 'leftMargin');
    // The picture ends 96pt from the sheet edge.
    expect(edge(WIDE)).toBeCloseTo(6, 5);
    expect(edge(WIDEST)).toBeCloseTo(0, 5);
    expect(edge(NARROW)).toBeCloseTo(16, 5);
    expect(edge(WIDE)).toBeCloseTo(6, 5);
  });

  test('the break identity holds the margins, and the page side when the picture reads it', () => {
    const token = (
      value: Value,
      margins: typeof WIDE,
      pageNumber = 1,
      extra: Partial<FloatOptions> = {}
    ) => {
      const part = readStory('hdr', beside('leftMargin', picture('leftMargin', value, extra)));
      const frame = {
        storyKind: 'header',
        pageNumber,
        pageWidth: margins.left + CONTENT_WIDTH + margins.right,
        marginLeft: margins.left,
        marginRight: margins.right,
        contentInsetTop: 72,
        topMarginFrameOrigin: -20,
      } as unknown as BodyAnchorFrameBase;
      return storyParagraphAnchorFlow(
        { anchorFrameBase: () => frame, inlineDrawingLayout: layoutContext(part, part.name) },
        cellAnchorScope(undefined, { headerFooterAnchorsWrapText: true }),
        part.root.children[0]!,
        0
      ).token;
    };
    expect(token(86, WIDE)).not.toBe(token(86, NARROW));
    expect(token(86, WIDE, 1)).toBe(token(86, WIDE, 2));
    expect(token('inside', WIDE, 1)).not.toBe(token('inside', WIDE, 2));
    expect(token('inside', WIDE, 1)).toBe(token('inside', WIDE, 3));
    const none = { wrap: '<wp:wrapNone/>' };
    expect(token(86, WIDE, 1, none)).toBe(token(86, NARROW, 1, none));
  });

  test('a paragraph without a side margin picture keeps its breaks when margins change', () => {
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    const part = readStory('hdr', beside('leftMargin', ''));
    layStory(part, WIDE, cache);
    const { misses, hits } = cache.stats;
    layStory(part, NARROW, cache);
    expect(cache.stats.misses).toBe(misses);
    expect(cache.stats.hits).toBeGreaterThan(hits);
  });

  test('a repeated page context returns the same story', () => {
    const part = readStory(
      'hdr',
      beside('leftMargin', picture('leftMargin', 'inside', { gap: 4 }))
    );
    const story = layStory(part, WIDE);
    const page = (pageNumber: number) =>
      story.withPageContext({ pageNumber, pageCount: 3, sectionPageCount: 3 });
    const [first, second] = [page(1), page(2)];
    expect(textEdge(first.fragments, 'leftMargin')).toBeCloseTo(0, 5);
    expect(textEdge(second.fragments, 'leftMargin')).toBeCloseTo(4, 5);
    expect(page(1)).toBe(first);
    expect(page(2)).toBe(second);
  });

  /** Three 20pt lines. Only the last line anchors an object, `top` points below the sheet top. */
  const lastAnchors = (base: string, top: number, extra: Partial<FloatOptions> = {}) =>
    beside('leftMargin', '') +
    beside('leftMargin', '') +
    beside('leftMargin', picture('leftMargin', 86, { vertical: offset('V', base, top), ...extra }));
  const edges = (story: ReturnType<typeof layStory>) =>
    story.fragments.map((block) => Math.round(textEdge([block], 'leftMargin') * 100) / 100);

  test('only the line that a page-positioned picture crosses wraps', () => {
    // The header starts 20pt below the sheet top, so the picture is 47pt to 57pt below it.
    const part = readStory('hdr', lastAnchors('page', 67));
    const story = layStory(part, WIDE);
    expect(edges(story)).toEqual([0, 0, 6]);
    // The record keeps its page coordinates, 72pt above the page content.
    expect(story.anchoredDrawings![0]!.y).toBeCloseTo(67 - 72, 5);
  });

  test.each(['bothSides', 'right'])(
    'a line above the anchor wraps where the picture is (wrapText %s)',
    (wrapText) => {
      const wrap = `<wp:wrapSquare wrapText="${wrapText}"/>`;
      // The picture is 7pt to 17pt below the top of the first line.
      const at = (base: string) =>
        edges(layStory(readStory('hdr', lastAnchors(base, 27, { wrap })), WIDE));
      expect(at('page')[0]).toBe(6);
      expect(at('page')[1]).toBe(0);
      // In a header, `page` and `topMargin` both measure from the sheet top.
      expect(at('page')).toEqual(at('topMargin'));
    }
  );

  test('a warm cache follows a page-positioned picture to another line', () => {
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    for (const top of [67, 27, 47, 67]) {
      const part = readStory('hdr', lastAnchors('page', top));
      const warm = layStory(part, WIDE, cache);
      const fresh = layStory(part, WIDE);
      expect(edges(warm)).toEqual(edges(fresh));
      expect(warm.flowHeight).toBe(fresh.flowHeight);
    }
  });

  test('a page-positioned picture in a header cell wraps only the text of its cell', () => {
    const inCell = (base: string) =>
      '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>' +
      `${beside('leftMargin', picture('leftMargin', 0, { vertical: offset('V', base, 27) }))}</w:tc></w:tr></w:tbl>` +
      beside('leftMargin', '');
    const story = layStory(readStory('hdr', inCell('page')), WIDE);
    expect(story.anchoredDrawings?.[0]?.verticalPageTop).toBeUndefined();
    expect(textEdge([story.fragments[1]!], 'leftMargin')).toBeCloseTo(0, 5);
  });

  test('a footer still reads a page-positioned picture in page content coordinates', () => {
    // The picture is 7pt below the page content top, and the footer wraps 7pt below its own top.
    const part = readStory('ftr', lastAnchors('page', 72 + 7));
    expect(edges(layStory(part, WIDE))).toEqual([6, 0, 6]);
  });

  test('footer text wraps around the picture where the sheet puts it', () => {
    const at = (side: Side, value: Value) =>
      textEdge(
        layStory(
          readStory(
            'ftr',
            beside(side, picture(side, value, { vertical: offset('V', 'paragraph', 7) }))
          ),
          WIDE
        ).fragments,
        side
      );
    expect(at('leftMargin', 'left')).toBeCloseTo(0, 5);
    expect(at('leftMargin', 86)).toBeCloseTo(6, 5);
    expect(at('rightMargin', 'right')).toBeCloseTo(CONTENT_WIDTH, 5);
    expect(at('rightMargin', -4)).toBeCloseTo(CONTENT_WIDTH - 4, 5);
  });

  test('a picture in a header table cell keeps the frames of its cell', () => {
    const cell =
      '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>' +
      `${beside('leftMargin', picture('leftMargin', 0, { vertical: offset('V', 'paragraph', 0) }))}</w:tc></w:tr></w:tbl><w:p/>`;
    const edge = (margins: typeof WIDE) => {
      const table = layStory(readStory('hdr', cell), margins).fragments[0]!;
      if (table.kind !== 'table') throw new Error('expected a table');
      const box = table.rows[0]!.cells[0]!;
      return textEdge(box.blocks, 'leftMargin') - box.box.x;
    };
    // The picture starts at the cell edge, so the text starts 10pt inside the cell.
    expect(edge(WIDE)).toBeCloseTo(10, 5);
    expect(edge(NARROW)).toBeCloseTo(10, 5);
  });
});
