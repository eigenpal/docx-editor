// A header or footer paragraph that has no room beside its own wrapping floating object.
//
// ECMA-376 Part 1 §20.4.2.3 anchor (CT_Anchor) gives a floating object one position, from
// §20.4.2.11 positionV (CT_PosV) and §20.4.2.12 posOffset, and text wraps around the object at
// that position (§20.4.2.17 wrapSquare, §20.4.2.19 wrapTight, §20.4.2.18 wrapThrough). A
// header (§17.10.4 hdr) or footer (§17.10.3 ftr) paragraph with no room beside its own object
// starts at the bottom edge of the object plus `distB`. An empty paragraph moves too. The
// spacing before the paragraph and its top border (§17.3.1.33 spacing, §17.3.1.24 pBdr) belong
// to the first line.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  caretAt,
  createFixedMeasurer,
  createParagraphLayoutCache,
  layoutHeaderFooterStory,
  layoutSemanticDocument,
  type PageFurniture,
} from '../index.ts';
import type { BodyAnchorFrameBase } from '../body-flow-helpers.ts';
import { cellAnchorScope } from '../cell-anchor-layout.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import { storyParagraphAnchorFlow } from '../story-own-anchors.ts';
import { layoutContext } from './anchored-drawing-test-fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12_700;
/** The line pitch that the fixed measurer gives a single-spaced line, in points. */
const LINE = 10;
const measurer = createFixedMeasurer(6, 11);
/** Rounds a layout coordinate to a hundredth of a point. */
const pt = (value: number) => Math.round(value * 100) / 100;
const CONTENT_WIDTH = 468;
/** `w:pgMar/@w:header`, in points. */
const HEADER_DISTANCE = 36;
/** `w:pgMar/@w:top`, in points. */
const TOP_MARGIN = 72;

interface Picture {
  readonly wrap: 'square' | 'tight' | 'through' | 'topAndBottom' | 'none';
  readonly frame: 'paragraph' | 'line' | 'page' | 'topMargin' | 'margin';
  /** `wp:posOffset` of `wp:positionV`, in points. */
  readonly offset: number;
  /** `wp:posOffset` of `wp:positionH` from the column, in points. */
  readonly left?: number;
  readonly width?: number;
  readonly height?: number;
  readonly distB?: number;
  readonly id?: number;
}

const POLYGON =
  '<wp:wrapPolygon edited="0"><wp:start x="0" y="0"/><wp:lineTo x="0" y="21600"/>' +
  '<wp:lineTo x="21600" y="21600"/><wp:lineTo x="21600" y="0"/><wp:lineTo x="0" y="0"/></wp:wrapPolygon>';
const WRAP: Record<Picture['wrap'], string> = {
  square: '<wp:wrapSquare wrapText="bothSides"/>',
  tight: `<wp:wrapTight wrapText="bothSides">${POLYGON}</wp:wrapTight>`,
  through: `<wp:wrapThrough wrapText="bothSides">${POLYGON}</wp:wrapThrough>`,
  topAndBottom: '<wp:wrapTopAndBottom/>',
  none: '<wp:wrapNone/>',
};

function picture(options: Picture): string {
  const { width = CONTENT_WIDTH, height = 40, distB = 0, id = 1, left = 0 } = options;
  const extent = `cx="${width * EMU}" cy="${height * EMU}"`;
  return (
    '<w:r><w:drawing>' +
    `<wp:anchor distT="0" distB="${distB * EMU}" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="${id}">` +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="column"><wp:posOffset>${left * EMU}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${options.frame}"><wp:posOffset>${options.offset * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${extent}/>${WRAP[options.wrap]}<wp:docPr id="${id}" name="pic${id}"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>'
  );
}

const run = (text: string) => (text ? `<w:r><w:t>${text}</w:t></w:r>` : '');
const TAB = '<w:r><w:tab/></w:r>';
const paragraph = (inner: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}${inner}</w:p>`;
const cell = (inner: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
const table = (...cells: string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>' +
  `<w:tr>${cells.join('')}</w:tr></w:tbl>`;

function layStory(
  blocks: string,
  options: {
    readonly kind?: 'hdr' | 'ftr';
    readonly compatibilityMode?: number;
    readonly cache?: ReturnType<typeof createParagraphLayoutCache<readonly PendingLine[]>>;
    readonly displayMode?: 'all-markup' | 'proposed' | 'original';
  } = {}
) {
  const kind = options.kind ?? 'hdr';
  const name = kind === 'hdr' ? '/word/header1.xml' : '/word/footer1.xml';
  const xml = `<w:${kind} xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">${blocks}</w:${kind}>`;
  const read = readOoxmlPart(xml, {
    name,
    contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind === 'hdr' ? 'header' : 'footer'}+xml`,
  });
  if (!read.ok) throw new Error(read.reason);
  return layoutHeaderFooterStory(
    read.part,
    CONTENT_WIDTH,
    measurer,
    name,
    options.cache,
    undefined,
    undefined,
    128,
    undefined,
    options.displayMode,
    layoutContext(read.part, name),
    undefined,
    undefined,
    {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      marginLeft: 72,
      marginRight: 72,
      marginTop: TOP_MARGIN,
      marginBottom: 72,
      storyDistance: HEADER_DISTANCE,
    },
    undefined,
    { compatibilityMode: options.compatibilityMode ?? 15 }
  );
}

type Story = ReturnType<typeof layStory>;

/** The story y of the first line of each top-level paragraph. */
const lineTops = (story: Story): number[] =>
  story.fragments.flatMap((fragment) =>
    fragment.kind === 'paragraph' ? [pt(fragment.lines[0]!.box.y)] : []
  );
/** The x of the first span of the first line of each top-level paragraph. */
const lineLefts = (story: Story): number[] =>
  story.fragments.flatMap((fragment) =>
    fragment.kind === 'paragraph' ? [fragment.lines[0]!.spans[0]?.box.x ?? Number.NaN] : []
  );
const drawingTops = (story: Story): number[] =>
  (story.anchoredDrawings ?? []).map((drawing) => pt(drawing.y));
const flowHeight = (story: Story): number => pt(story.flowHeight);

/** A square object over the whole width that its paragraph positions `offset` below its top. */
const full = (offset: number, more: Partial<Picture> = {}) =>
  picture({ wrap: 'square', frame: 'paragraph', offset, ...more });

describe('a header paragraph with no room beside its own wrapping object', () => {
  test('starts at the bottom edge of the object, and the object keeps its place', () => {
    const story = layStory(paragraph(full(-10) + run('Head')) + paragraph(run('Next')));
    expect(drawingTops(story)).toEqual([-10]);
    expect(lineTops(story)).toEqual([30, 30 + LINE]);
    expect(flowHeight(story)).toBe(30 + 2 * LINE);
  });

  test('moves when it is empty, and the header grows', () => {
    const story = layStory(paragraph(full(-10)));
    expect(drawingTops(story)).toEqual([-10]);
    expect(lineTops(story)).toEqual([30]);
    expect(flowHeight(story)).toBe(30 + LINE);
  });

  test.each(['tight', 'through'] as const)('moves below a %s object when it is empty', (wrap) => {
    // A line that a contour wrap blocks moves down in steps of its own height.
    const story = layStory(paragraph(full(0, { wrap, height: 35 })));
    expect(lineTops(story)).toEqual([4 * LINE]);
  });

  test('keeps the bottom distance of the object and its own spacing before', () => {
    const story = layStory(
      paragraph(full(5, { distB: 5 }) + run('Head'), '<w:spacing w:before="240"/>')
    );
    expect(drawingTops(story)).toEqual([5]);
    // Object bottom 45, distance 5, spacing before 12.
    expect(lineTops(story)).toEqual([45 + 5 + 12]);
  });

  test('stays above an object that starts below its line', () => {
    const story = layStory(paragraph(full(LINE + 2)) + paragraph(run('Next')));
    expect(lineTops(story)[0]).toBe(0);
    // The next paragraph has no room beside the object and starts below it.
    expect(lineTops(story)[1]).toBe(LINE + 2 + 40);
  });

  test('moves below an object that starts inside its line', () => {
    const story = layStory(paragraph(full(LINE - 2)));
    expect(lineTops(story)).toEqual([LINE - 2 + 40]);
  });

  test('moves below two objects that follow each other', () => {
    const story = layStory(paragraph(full(-10) + full(25, { id: 2 }) + run('Head')));
    expect(drawingTops(story)).toEqual([-10, 25]);
    expect(lineTops(story)).toEqual([65]);
  });

  test('stops beside a taller object when a shorter one ends', () => {
    const story = layStory(
      paragraph(
        full(0, { width: 200, height: 20 }) + full(0, { left: 200, width: 268, height: 60, id: 2 })
      )
    );
    expect(lineTops(story)).toEqual([20]);
  });

  test('moves below an object that the page positions', () => {
    // 26pt below the sheet top is 10pt above the header top.
    const object = picture({ wrap: 'square', frame: 'page', offset: HEADER_DISTANCE - 10 });
    const story = layStory(paragraph(object));
    expect(lineTops(story)).toEqual([30]);
    expect(flowHeight(story)).toBe(30 + LINE);
    expect(lineTops(layStory(paragraph(object + run('Head'))))).toEqual([30]);
    const atTop = picture({ wrap: 'square', frame: 'page', offset: HEADER_DISTANCE });
    expect(lineTops(layStory(paragraph(atTop + run('Head'))))).toEqual([40]);
  });

  test.each([
    ['the page positions below the first line', 'page', HEADER_DISTANCE + 9],
    ['a line positions', 'line', 9],
  ] as const)(
    'keeps the cell-flow position of every own object when %s one of them',
    (_name, frame, offset) => {
      // One object at its place and one at the paragraph top would leave a line across one.
      const second = picture({ wrap: 'square', frame, offset, height: 30, id: 2 });
      const story = layStory(paragraph(full(-16) + second + run('Head')));
      expect(lineTops(story)).toEqual([40]);
    }
  );

  test('keeps the height of an object that the page positions below its first line', () => {
    // The object is 14pt to 54pt below the header top. The other paragraphs of the story do
    // not wrap around it where it is, so the anchor paragraph keeps the height of the object.
    const object = picture({ wrap: 'square', frame: 'page', offset: HEADER_DISTANCE + 14 });
    const story = layStory(paragraph(object + run('Head')) + paragraph(run('Next')));
    expect(lineTops(story)).toEqual([40, 40 + LINE]);
    expect(lineTops(layStory(paragraph(object)))).toEqual([0]);
  });

  test('moves below an object that the top margin positions', () => {
    const story = layStory(
      paragraph(picture({ wrap: 'square', frame: 'topMargin', offset: HEADER_DISTANCE + 5 }))
    );
    expect(lineTops(story)).toEqual([5 + 40]);
  });

  test('opens a line that starts with a tab below the object', () => {
    const story = layStory(paragraph(full(0) + TAB + run('Head')));
    expect(lineTops(story)).toEqual([40]);
    // The tab measures from the line start, at the default stop.
    expect(lineLefts(story)).toEqual([0]);
    const fragment = story.fragments[0]!;
    if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
    expect(fragment.lines[0]!.spans.at(-1)!.box.x).toBe(36);
  });
});

// §20.4.2.20 wrapTopAndBottom with §20.4.3.5 ST_RelFromV `page`: the band stays where the page
// places it. Only the header lines that it covers move below it.
describe('a header object that the page positions with top-and-bottom wrap', () => {
  const band = (offset: number) =>
    picture({ wrap: 'topAndBottom', frame: 'page', offset: HEADER_DISTANCE + offset });

  test('moves only the later paragraph that it covers', () => {
    // The band is 14pt to 54pt below the header top. The anchor line ends at 10pt.
    const story = layStory(paragraph(band(14) + run('Head')) + paragraph(run('Next')));
    expect(lineTops(story)).toEqual([0, 54]);
    const empty = layStory(paragraph(band(14)) + paragraph('') + paragraph(run('Next')));
    expect(lineTops(empty)).toEqual([0, 54, 54 + LINE]);
  });

  test('moves its own paragraph when it covers the anchor line', () => {
    const story = layStory(paragraph(band(4)) + paragraph(run('Next')));
    expect(lineTops(story)).toEqual([44, 44 + LINE]);
  });

  test('moves no header text before compatibility mode 15', () => {
    const story = layStory(paragraph(band(4)) + paragraph(run('Next')), { compatibilityMode: 12 });
    expect(lineTops(story)).toEqual([0, LINE]);
  });
});

describe('the space above the first line of a header paragraph and its own object', () => {
  const before = (points: number, after = 0) =>
    `<w:spacing w:before="${points * 20}" w:after="${after * 20}"/>`;
  /** A top border of 6pt that is 20pt above the text. */
  const TOP_BORDER =
    '<w:pBdr><w:top w:val="single" w:sz="48" w:space="20" w:color="000000"/></w:pBdr>';
  const words = Array.from({ length: 300 }, () => 'word').join(' ');
  const allLineTops = (story: Story): number[] =>
    story.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph' ? fragment.lines.map((line) => pt(line.box.y)) : []
    );

  test.each([
    ['text', run('Head')],
    ['no text', ''],
  ])('a line with %s that the object blocks takes its spacing before below it', (_name, text) => {
    // The object spans 20 to 60. The spacing before puts the line at 30, inside the object.
    const story = layStory(paragraph(full(20) + text, before(30)));
    expect(drawingTops(story)).toEqual([20]);
    expect(lineTops(story)).toEqual([60 + 30]);
    expect(flowHeight(story)).toBe(60 + 30 + LINE);
  });

  test('an object that ends inside the spacing before blocks the line', () => {
    // The object spans 0 to 20, above the line at 30.
    expect(
      lineTops(layStory(paragraph(full(0, { height: 20 }) + run('Head'), before(30))))
    ).toEqual([20 + 30]);
    expect(lineTops(layStory(paragraph(full(-10) + run('Head'), before(35))))).toEqual([30 + 35]);
  });

  test('an object that starts below the line leaves the line in its place', () => {
    const story = layStory(paragraph(full(45) + run('Head'), before(30)));
    expect(lineTops(story)).toEqual([30]);
  });

  test('a later line that the object blocks starts at the bottom edge of the object', () => {
    // The object spans 60 to 100. Lines 1 to 3 are above it, at 30, 40, and 50.
    const story = layStory(paragraph(full(60) + run(words), before(30)));
    expect(allLineTops(story).slice(0, 5)).toEqual([30, 40, 50, 100, 110]);
  });

  test('text below its spacing before wraps beside a narrower object', () => {
    // The object spans 20 to 60. Lines 1 to 3 are beside it, at 30, 40, and 50.
    const story = layStory(paragraph(full(20, { width: 100 }) + run(words), before(30)));
    const fragment = story.fragments[0]!;
    if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
    expect(fragment.lines.slice(0, 4).map((line) => line.spans[0]!.box.x)).toEqual([
      100, 100, 100, 0,
    ]);
    expect(allLineTops(story).slice(0, 4)).toEqual([30, 40, 50, 60]);
  });

  test('a blocked line takes its top border and the border space below the object', () => {
    // The object spans 14 to 54. The border and its space take 26pt above the line.
    const story = layStory(paragraph(full(14) + run('Head'), TOP_BORDER));
    expect(lineTops(story)).toEqual([54 + 26]);
    expect(lineTops(layStory(paragraph(full(14), TOP_BORDER)))).toEqual([54 + 26]);
  });

  test('only the spacing that the paragraph adds to the spacing above it counts', () => {
    // The paragraph starts at 30, after the 20pt below the first line, and adds 10pt.
    const story = layStory(
      paragraph(run('Lead'), before(0, 20)) + paragraph(full(15) + run('Head'), before(30))
    );
    expect(drawingTops(story)).toEqual([30 + 15]);
    expect(lineTops(story)).toEqual([0, 30 + 15 + 40 + 10]);
  });

  test.each(['page', 'topMargin'] as const)(
    'a blocked line takes its spacing before below an object that the %s positions',
    (frame) => {
      // The object is 25pt to 65pt below the header top.
      const object = picture({ wrap: 'square', frame, offset: HEADER_DISTANCE + 25 });
      expect(lineTops(layStory(paragraph(object + run('Head'), before(30))))).toEqual([65 + 30]);
    }
  );

  test('a footer line that the object blocks takes its spacing before below it', () => {
    const story = layStory(paragraph(full(20) + run('Foot'), before(30)), { kind: 'ftr' });
    expect(lineTops(story)).toEqual([60 + 30]);
  });

  test.each(['tight', 'through'] as const)('a line is below a %s object that blocks it', (wrap) => {
    const story = layStory(paragraph(full(20, { wrap, height: 35 }) + run('Head'), before(30)));
    expect(lineTops(story)[0]).toBeGreaterThanOrEqual(20 + 35);
  });

  test('a layout agrees after the spacing above the paragraph changes', () => {
    // The space that the paragraph adds above its first line depends on the paragraph before.
    const blocks = (after: number) =>
      paragraph(run('Lead'), before(0, after)) + paragraph(full(15) + run('Head'), before(30));
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    layStory(blocks(0), { cache });
    for (const after of [20, 40, 0]) {
      const warm = layStory(blocks(after), { cache });
      const fresh = layStory(blocks(after));
      expect(allLineTops(warm)).toEqual(allLineTops(fresh));
      expect(flowHeight(warm)).toBe(flowHeight(fresh));
    }
  });
});

describe('the room beside the own object of an empty header paragraph', () => {
  /** An object at the left edge that leaves `free` points on its right. */
  const leaving = (free: number) => full(0, { width: CONTENT_WIDTH - free });

  test('a passage narrower than a quarter inch holds nothing', () => {
    expect(lineTops(layStory(paragraph(leaving(17.5))))).toEqual([40]);
    expect(lineTops(layStory(paragraph(full(0, { left: 17.5 }))))).toEqual([40]);
  });

  test('a passage of a quarter inch holds the paragraph mark', () => {
    expect(lineTops(layStory(paragraph(leaving(18))))).toEqual([0]);
    expect(lineTops(layStory(paragraph(full(0, { left: 18 }))))).toEqual([0]);
  });

  test('two narrow passages do not add up', () => {
    const story = layStory(paragraph(full(0, { left: 12, width: CONTENT_WIDTH - 24 })));
    expect(lineTops(story)).toEqual([40]);
  });

  test('the first-line indent counts from the left edge of the passage', () => {
    const indent = (points: number) => `<w:ind w:firstLine="${points * 20}"/>`;
    // The passage on the right is 60pt wide. A 100pt indent does not fit in it.
    expect(lineTops(layStory(paragraph(leaving(60), indent(100))))).toEqual([40]);
    expect(lineTops(layStory(paragraph(leaving(60), indent(30))))).toEqual([0]);
    // The passage on the left is 150pt wide, and the mark fits after a 140pt indent.
    const onRight = full(0, { left: 150, width: CONTENT_WIDTH - 150 });
    expect(lineTops(layStory(paragraph(onRight, indent(140))))).toEqual([0]);
  });

  test('text needs the same passage, so typing keeps the line in its place', () => {
    expect(lineTops(layStory(paragraph(leaving(12) + run('H'))))).toEqual([40]);
    expect(lineTops(layStory(paragraph(leaving(17.5) + run('Head text'))))).toEqual([40]);
    const beside = layStory(paragraph(leaving(18) + run('H')));
    expect(lineTops(beside)).toEqual([0]);
    expect(lineLefts(beside)).toEqual([CONTENT_WIDTH - 18]);
    // The passage is 60pt wide. A word does not fit after a 100pt indent.
    const indented = paragraph(leaving(60) + run('Head'), '<w:ind w:firstLine="2000"/>');
    expect(lineTops(layStory(indented))).toEqual([40]);
  });

  test('a tab that opens the line needs the same passage', () => {
    expect(lineTops(layStory(paragraph(leaving(12) + TAB)))).toEqual([40]);
    expect(lineTops(layStory(paragraph(leaving(30) + TAB)))).toEqual([0]);
  });

  test('a tab that opens a later line needs the same passage', () => {
    // The object spans 15 to 55. Line 1 is above it. Line 2 opens with a tab beside it.
    const object = full(15, { width: CONTENT_WIDTH - 12 });
    const story = layStory(
      paragraph(object + run('Aaa') + '<w:r><w:br/></w:r>' + TAB + run('Text'))
    );
    const fragment = story.fragments[0]!;
    if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
    expect(fragment.lines.map((line) => pt(line.box.y))).toEqual([0, 55]);
  });

  test.each([
    ['a tab in a right-to-left paragraph', TAB + run('Head'), '<w:bidi/>'],
    [
      'an absolute position tab',
      '<w:r><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/></w:r>' +
        run('Head'),
      '',
    ],
    ['a tab after a hanging indent', TAB + run('Head'), '<w:ind w:left="720" w:hanging="720"/>'],
    ['a paragraph mark after a hanging indent', '', '<w:ind w:left="720" w:hanging="720"/>'],
    ['a paragraph mark after a negative left indent', '', '<w:ind w:left="-1440"/>'],
  ])('%s needs the same passage', (_name, content, properties) => {
    expect(lineTops(layStory(paragraph(leaving(12) + content, properties)))).toEqual([40]);
  });
});

describe('header and footer paragraphs that keep their place', () => {
  test('text stays beside a narrower object', () => {
    const story = layStory(paragraph(full(-10, { width: 100 }) + run('Head')));
    expect(lineTops(story)).toEqual([0]);
    expect(lineLefts(story)).toEqual([100]);
  });

  test('text wraps beside a narrower object at the place of the object', () => {
    // The object spans 15 to 35: line 1 is above it, lines 2 to 4 are beside it.
    const words = Array.from({ length: 60 }, () => 'word').join(' ');
    const story = layStory(paragraph(full(15, { width: 100, height: 20 }) + run(words)));
    const fragment = story.fragments[0]!;
    if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
    const lefts = fragment.lines.map((line) => line.spans[0]!.box.x);
    expect(lefts.slice(0, 5)).toEqual([0, 100, 100, 100, 0]);
  });

  test.each([
    ['ins', 'original', 'proposed'],
    ['del', 'proposed', 'original'],
  ] as const)(
    'an object in a tracked w:%s moves nothing in the view that hides it',
    (mark, hidden, shown) => {
      const tracked = `<w:${mark} w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z">${full(-10)}</w:${mark}>`;
      const blocks = paragraph(tracked + run('Head'));
      expect(lineTops(layStory(blocks, { displayMode: hidden }))).toEqual([0]);
      expect(lineTops(layStory(blocks, { displayMode: shown }))).toEqual([30]);
      expect(lineTops(layStory(blocks, { displayMode: 'all-markup' }))).toEqual([30]);
    }
  );

  test('an object that does not wrap moves nothing', () => {
    const story = layStory(paragraph(full(-10, { wrap: 'none' })));
    expect(lineTops(story)).toEqual([0]);
  });

  test('header text does not wrap before compatibility mode 15', () => {
    for (const compatibilityMode of [12, 14]) {
      const empty = layStory(paragraph(full(-10)), { compatibilityMode });
      expect(lineTops(empty)).toEqual([0]);
      const text = layStory(paragraph(full(-10) + run('Head')), { compatibilityMode });
      expect(lineTops(text)).toEqual([0]);
      const paged = layStory(
        paragraph(picture({ wrap: 'square', frame: 'page', offset: HEADER_DISTANCE + 5 })),
        { compatibilityMode }
      );
      expect(lineTops(paged)).toEqual([0]);
    }
  });

  for (const kind of ['hdr', 'ftr'] as const) {
    test.each([
      [0, '', 0],
      [4, '', 44],
      [0, 'Text', 40],
    ] as const)(
      `a %i pt offset and "%s" in a ${kind} cell place the first line at %i pt`,
      (offset, text, top) => {
        const story = layStory(
          table(
            cell(paragraph(full(offset, { width: 234 }) + run(text))),
            cell(paragraph(run('Cell')))
          ) + paragraph(run('Last')),
          { kind }
        );
        const row = story.fragments[0]!;
        if (row.kind !== 'table') throw new Error('expected a table');
        const first = row.rows[0]!.cells[0]!.blocks[0]!;
        if (first.kind !== 'paragraph') throw new Error('expected a cell paragraph');
        expect(pt(first.lines[0]!.box.y - first.box.y)).toBe(top);
      }
    );
  }

  test.each(['line', 'margin'] as const)(
    'an empty paragraph keeps its place when the %s positions its object',
    (frame) => {
      const story = layStory(paragraph(picture({ wrap: 'square', frame, offset: 0 })));
      expect(lineTops(story)).toEqual([0]);
    }
  );
});

describe('a footer paragraph with no room beside its own square object', () => {
  test('starts at the bottom edge of the object, and the footer grows', () => {
    const story = layStory(paragraph(full(-10) + run('Foot')), { kind: 'ftr' });
    expect(drawingTops(story)).toEqual([-10]);
    expect(lineTops(story)).toEqual([30]);
    expect(flowHeight(story)).toBe(30 + LINE);
  });

  test('moves when it is empty', () => {
    const story = layStory(paragraph(full(5)), { kind: 'ftr' });
    expect(lineTops(story)).toEqual([45]);
    expect(flowHeight(story)).toBe(45 + LINE);
  });

  test('keeps its place when the page positions the object', () => {
    const story = layStory(paragraph(picture({ wrap: 'square', frame: 'page', offset: 700 })), {
      kind: 'ftr',
    });
    expect(lineTops(story)).toEqual([0]);
  });
});

describe('the page around a header that its own object makes taller', () => {
  const headerBlocks = (text: string) => paragraph(full(5, { height: 60 }) + run(text));

  function layDocument(story: Story) {
    const body =
      '<w:p><w:r><w:t>Body</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr>';
    const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!read.ok) throw new Error(read.reason);
    const furniture: PageFurniture = {
      titlePage: false,
      evenAndOddHeaders: false,
      headers: new Map([['default', story]]) as PageFurniture['headers'],
      footers: new Map(),
    };
    return layoutSemanticDocument(read.part, 1, { measurer, sectionFurniture: [furniture] });
  }

  test('the body starts below the header, and the caret is on the moved header line', () => {
    const story = layStory(headerBlocks('Head'));
    // The object spans 5 to 65, so the line starts at 65 and the header is 75pt tall.
    expect(flowHeight(story)).toBe(65 + LINE);
    const layout = layDocument(story);
    const page = layout.pages[0]!;
    expect(pt(page.contentBox.y - page.box.y)).toBe(HEADER_DISTANCE + 65 + LINE);
    const headerParagraph = page.header!.fragments[0]!;
    if (headerParagraph.kind !== 'paragraph') throw new Error('expected a header paragraph');
    // A header caret is in story coordinates, as the header lines are.
    const at = (offset: number) =>
      caretAt(layout, { paragraphId: headerParagraph.paragraphId, offset }, measurer);
    expect(pt(headerParagraph.lines[0]!.box.y)).toBe(65);
    // The object is the first character of the paragraph, so the text starts at offset 1.
    expect(pt(at(1)!.y)).toBe(65);
    expect(at(3)!.x).toBeGreaterThan(at(1)!.x);
  });

  test('the caret of an empty header paragraph is below the object', () => {
    const layout = layDocument(layStory(paragraph(full(5, { height: 60 }))));
    const headerParagraph = layout.pages[0]!.header!.fragments[0]!;
    if (headerParagraph.kind !== 'paragraph') throw new Error('expected a header paragraph');
    const caret = caretAt(
      layout,
      { paragraphId: headerParagraph.paragraphId, offset: 1 },
      measurer
    );
    expect(pt(caret!.y)).toBe(65);
  });

  test('a layout after typing in the header agrees with a fresh layout', () => {
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    const empty = layStory(headerBlocks(''), { cache });
    expect(lineTops(empty)).toEqual([65]);
    const typed = layStory(headerBlocks('Header text'), { cache });
    const fresh = layStory(headerBlocks('Header text'));
    expect(lineTops(typed)).toEqual(lineTops(fresh));
    expect(drawingTops(typed)).toEqual(drawingTops(fresh));
    expect(flowHeight(typed)).toBe(flowHeight(fresh));
    expect(typed.fragments.map((fragment) => fragment.box)).toEqual(
      fresh.fragments.map((fragment) => fragment.box)
    );
  });

  test.each(['topMargin', 'page'] as const)(
    'a layout agrees after the paragraph moves past an object that the %s positions',
    (frame) => {
      // The object is 24pt to 64pt below the header top. The anchor paragraph has no room
      // beside it at first. Then the spacing above moves the paragraph below the object, where
      // the break of the first layout does not hold.
      const object = picture({ wrap: 'square', frame, offset: 60 });
      const blocks = (after: number) =>
        paragraph(run('Above'), `<w:spacing w:after="${after * 20}"/>`) +
        paragraph(object + run('Head'));
      const cache = createParagraphLayoutCache<readonly PendingLine[]>();
      const before = layStory(blocks(10), { cache });
      const moved = layStory(blocks(80), { cache });
      const fresh = layStory(blocks(80));
      expect(lineTops(moved)).toEqual(lineTops(fresh));
      expect(flowHeight(moved)).toBe(flowHeight(fresh));
      if (frame === 'topMargin') {
        expect(lineTops(before)).toEqual([0, 64]);
        expect(lineTops(fresh)).toEqual([0, LINE + 80]);
      }
    }
  );

  test.each([
    ['the page', picture({ wrap: 'square', frame: 'page', offset: 60 }), 'Head'],
    ['the page (empty paragraph)', picture({ wrap: 'square', frame: 'page', offset: 60 }), ''],
    ['the top margin', picture({ wrap: 'square', frame: 'topMargin', offset: 60 }), 'Head'],
    ['the paragraph', full(5), 'Head'],
    ['the paragraph (empty paragraph)', full(5), ''],
  ])(
    'a layout after a new first line agrees for an object that %s positions',
    (_name, object, text) => {
      // The anchor paragraph keeps its content and moves down by one line. An object that the
      // sheet positions does not move with it, so the same break gives another line top.
      const blocks = (lead: string) =>
        lead + paragraph(run('Above')) + paragraph(object + run(text));
      const cache = createParagraphLayoutCache<readonly PendingLine[]>();
      const before = layStory(blocks(''), { cache });
      const moved = layStory(blocks(paragraph(run('Lead'))), { cache });
      const fresh = layStory(blocks(paragraph(run('Lead'))));
      expect(lineTops(moved)).toEqual(lineTops(fresh));
      expect(drawingTops(moved)).toEqual(drawingTops(fresh));
      expect(flowHeight(moved)).toBe(flowHeight(fresh));
      // Removing the line again gives the first layout.
      const back = layStory(blocks(''), { cache });
      expect(lineTops(back)).toEqual(lineTops(before));
      expect(flowHeight(back)).toBe(flowHeight(before));
    }
  );
});

describe('the break identity of a header or footer paragraph with its own object', () => {
  const NAME = '/word/header1.xml';
  /** The story inputs of the break of a paragraph that anchors `object`. */
  function flowOf(
    object: string,
    options: {
      storyKind?: 'header' | 'footer';
      inTableCell?: boolean;
      wraps?: boolean;
      spaceAbove?: number;
    } = {}
  ) {
    const xml = `<w:hdr xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">${paragraph(object)}</w:hdr>`;
    const read = readOoxmlPart(xml, { name: NAME, contentType: 'app/xml' });
    if (!read.ok) throw new Error(read.reason);
    const storyKind = options.storyKind ?? 'header';
    // Only the fields that the story rule reads.
    const frame = {
      storyKind,
      contentInsetTop: TOP_MARGIN,
      ...(storyKind === 'header' ? { topMarginFrameOrigin: -HEADER_DISTANCE } : {}),
    } as unknown as BodyAnchorFrameBase;
    return storyParagraphAnchorFlow(
      { anchorFrameBase: () => frame, inlineDrawingLayout: layoutContext(read.part, NAME) },
      cellAnchorScope(options.inTableCell, { headerFooterAnchorsWrapText: options.wraps ?? true }),
      read.part.root.children[0]!,
      options.spaceAbove ?? 0
    );
  }
  const onPage = picture({ wrap: 'square', frame: 'page', offset: 60 });

  test('an object that the sheet positions keys the break by the paragraph start', () => {
    expect(flowOf(onPage).token).not.toBe('');
    expect(flowOf(picture({ wrap: 'tight', frame: 'topMargin', offset: 60 })).token).not.toBe('');
  });

  test('an object that moves with its paragraph adds nothing to the break identity', () => {
    expect(flowOf(full(5)).token).toBe('');
    expect(flowOf(picture({ wrap: 'none', frame: 'page', offset: 60 })).token).toBe('');
    expect(flowOf(picture({ wrap: 'topAndBottom', frame: 'page', offset: 60 })).token).toBe('');
  });

  test('the space above the first line is part of the break identity', () => {
    // The first line and its own objects are that far apart in the break.
    expect(flowOf(full(5), { spaceAbove: 12 }).token).not.toBe(flowOf(full(5)).token);
    expect(flowOf(full(5), { spaceAbove: 12 }).token).not.toBe(
      flowOf(full(5), { spaceAbove: 30 }).token
    );
    expect(flowOf(onPage, { spaceAbove: 12 }).token).not.toBe(flowOf(onPage).token);
    const lineBased = picture({ wrap: 'square', frame: 'line', offset: 5 });
    expect(flowOf(lineBased, { spaceAbove: 12 }).token).toBe('');
  });

  test('a footer, a table cell, and a story without wrap keep the cell-flow break', () => {
    const footer = flowOf(onPage, { storyKind: 'footer' });
    expect(footer.token).toBe('');
    expect(footer.flow.storyOwnAnchor).toBeDefined();
    for (const options of [{ inTableCell: true }, { wraps: false }]) {
      const kept = flowOf(onPage, options);
      expect(kept.token).toBe('');
      expect(kept.flow.storyOwnAnchor).toBeUndefined();
    }
  });
});
