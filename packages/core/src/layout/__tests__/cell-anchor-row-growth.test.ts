// A wrapping picture laid out in a table cell and positioned from its paragraph stays inside
// its cell. A negative offset stops at the cell top, and the row grows until it holds the whole
// picture, so the next row starts below it. A picture that does not wrap keeps its offset and
// the row keeps its text height.

import { describe, expect, test } from 'bun:test';
import {
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlPart,
} from '../../store/package/ooxml-tree.ts';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import type { ImageResourceState } from '../../store/package/image-resources.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { anchoredDrawingsOf, type PageGeometry, type SemanticLayout } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OWNER = '/word/document.xml';
const measurer = createFixedMeasurer(6, 14);
const GEOMETRY: PageGeometry = {
  width: 400,
  height: 400,
  margin: { top: 40, right: 20, bottom: 20, left: 20 },
};
const READY: ImageResourceState = Object.freeze({
  kind: 'ready',
  partName: '/word/media/image1.png',
  contentId: 'image1',
  resourceKey: 'k1',
  mime: 'image/png',
  pixelWidth: 100,
  pixelHeight: 100,
  dpiX: 96,
  dpiY: 96,
});
const EMU = 12700;
const HEIGHT_PT = 60;

function picture(
  offsetPt: number,
  wrap: string,
  width: number,
  frame: 'paragraph' | 'margin'
): string {
  return (
    '<w:r><w:drawing>' +
    '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0"' +
    ' allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="${frame}"><wp:posOffset>${offsetPt * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${width * EMU}" cy="${HEIGHT_PT * EMU}"/>${wrap}` +
    '<wp:docPr id="1" name="pic1"/>' +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr>` +
    '<pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext cx="${width * EMU}" cy="${HEIGHT_PT * EMU}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

const cell = (content: string, align?: string): string =>
  `<w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/>${align ? `<w:vAlign w:val="${align}"/>` : ''}</w:tcPr>${content}</w:tc>`;

function load(
  offsetPt: number,
  wrap: string,
  options: {
    before?: string;
    lead?: string;
    align?: string;
    width?: number;
    frame?: 'paragraph' | 'margin';
    previous?: string;
    exact?: boolean;
  } = {}
): OoxmlPart {
  const { before = '', width = 100, frame = 'paragraph', previous = '', exact } = options;
  const row = exact ? '<w:trPr><w:trHeight w:hRule="exact" w:val="800"/></w:trPr>' : '';
  const xml =
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>` +
    (options.lead ?? '') +
    '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>' +
    `<w:tr>${row}${cell(`${previous}<w:p>${before}${picture(offsetPt, wrap, width, frame)}</w:p>`, options.align)}</w:tr>` +
    `<w:tr>${cell('<w:p><w:r><w:t>Next</w:t></w:r></w:p>')}</w:tr>` +
    '</w:tbl><w:p/></w:body></w:document>';
  const result = readOoxmlPart(xml, {
    name: OWNER,
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function context(part: OoxmlPart): InlineDrawingLayoutContext {
  const projections = indexInlineDrawingProjectionsInPart(part);
  return {
    ownerPartName: OWNER,
    projectionForAtom: (atomId) => projections.get(atomId) ?? null,
    project: (node) =>
      projections.get(node.id) ??
      projectDrawing(node, { ownerPartName: OWNER, limits: DEFAULT_DRAWING_PROJECTION_LIMITS }),
    resourceOf: () => READY,
  };
}

function lay(offsetPt: number, wrap: string): SemanticLayout {
  const part = load(offsetPt, wrap);
  return layoutSemanticDocument(part, 1, {
    measurer,
    geometry: GEOMETRY,
    inlineDrawingLayout: context(part),
  });
}

/** The picture's top, and the tops of the two rows, on the first page. */
function geometry(layout: SemanticLayout) {
  const page = layout.pages[0]!;
  const table = page.fragments.find((fragment) => fragment.kind === 'table') as unknown as {
    rows: { box: { y: number; height: number } }[];
  };
  const drawing = anchoredDrawingsOf(page)[0];
  return {
    pictureTop: drawing?.hitBounds.y,
    rowTops: table.rows.map((row) => row.box.y),
    rowHeights: table.rows.map((row) => row.box.height),
  };
}

const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
const NONE = '<wp:wrapNone/>';

function fitMarginPicture(
  room: number,
  { previous = '', wrap = SQUARE, offset = 4, exact = false, mode = 15, align = 'top' } = {}
) {
  const lead = GEOMETRY.height - GEOMETRY.margin.top - GEOMETRY.margin.bottom - room;
  const part = load(offset, wrap, {
    frame: 'margin',
    align,
    lead: `<w:p><w:pPr><w:spacing w:line="${lead * 20}" w:lineRule="exact"/></w:pPr><w:r><w:t>Lead</w:t></w:r></w:p>`,
    before: '<w:r><w:t>Object</w:t></w:r>',
    previous,
    exact,
  });
  return layoutSemanticDocument(part, 1, {
    measurer,
    geometry: GEOMETRY,
    inlineDrawingLayout: context(part),
    compatibilityMode: mode,
  });
}

test('a square at the cell margin takes its line to the next page only if it crosses the bottom', () => {
  const previous = '<w:p><w:r><w:t>Above</w:t></w:r></w:p>';
  for (const preceding of ['', previous]) {
    const moved = fitMarginPicture(63, { previous: preceding });
    expect(moved.pages).toHaveLength(2);
    expect(anchoredDrawingsOf(moved.pages[0]!)).toHaveLength(0);
    expect(anchoredDrawingsOf(moved.pages[1]!)[0]!.hitBounds.y).toBeCloseTo(4, 4);
    const fitted = fitMarginPicture(64, { previous: preceding });
    expect(geometry(fitted).pictureTop).toBeCloseTo(280, 4);
  }
});

test('the row holds the picture once, even after earlier text and vertical alignment', () => {
  for (const align of ['top', 'center', 'bottom']) {
    const previous = '<w:p><w:r><w:t>Above</w:t></w:r></w:p>';
    const layout = fitMarginPicture(120, { align, previous });
    const { pictureTop, rowTops, rowHeights } = geometry(layout);
    expect(pictureTop).toBeCloseTo(rowTops[0]! + 4, 4);
    expect(rowHeights[0]).toBeCloseTo(HEIGHT_PT + 4, 4);
    expect(rowTops[1]).toBeCloseTo(pictureTop! + HEIGHT_PT, 4);
    const table = layout.pages[0]!.fragments.find((block) => block.kind === 'table')!;
    expect(table.rows[0]!.cells[0]!.blocks[0]!.box.y).toBeCloseTo(rowTops[0]!, 4);
  }
});

test('an offset of zero counts the picture height and a legacy row moves as a unit', () => {
  const previous = '<w:p><w:r><w:t>Above</w:t></w:r></w:p>';
  const moved = fitMarginPicture(59, { previous, offset: 0, mode: 14 });
  expect(moved.pages[0]!.fragments.some((f) => f.kind === 'table')).toBe(false);
  expect(anchoredDrawingsOf(moved.pages[1]!)[0]!.hitBounds.y).toBeCloseTo(0, 4);
  expect(geometry(fitMarginPicture(60, { offset: 0 })).rowHeights[0]).toBeCloseTo(60, 4);
});

test('a clipped or nonwrapping picture keeps its row on the page', () => {
  for (const options of [{ exact: true }, { wrap: NONE }]) {
    expect(geometry(fitMarginPicture(50, options)).pictureTop).toBeCloseTo(294, 4);
  }
});

describe('a wrapping picture in a table cell', () => {
  test('a negative offset stops at the cell top and the row holds the picture', () => {
    const placed = geometry(lay(-30, SQUARE));
    expect(placed.pictureTop).toBeGreaterThanOrEqual(placed.rowTops[0]!);
    expect(placed.rowHeights[0]).toBeGreaterThanOrEqual(HEIGHT_PT);
    expect(placed.rowTops[1]).toBeGreaterThanOrEqual(placed.pictureTop! + HEIGHT_PT - 0.001);
  });

  test('a positive offset grows the row by the offset too', () => {
    const lower = geometry(lay(10, SQUARE));
    const clamped = geometry(lay(-30, SQUARE));
    expect(lower.rowTops[1]! - clamped.rowTops[1]!).toBeCloseTo(10, 3);
  });

  test('a picture that does not wrap keeps its offset and its row height', () => {
    const placed = geometry(lay(-30, NONE));
    expect(placed.pictureTop).toBeLessThan(placed.rowTops[0]!);
    expect(placed.rowHeights[0]).toBeLessThan(HEIGHT_PT);
  });
});

test('a square in a cell wraps from the paragraph offset even on a later line', () => {
  const part = load(14, SQUARE, {
    before: '<w:r><w:t>First</w:t><w:br/><w:t>Second</w:t></w:r>',
    width: 300,
  });
  const layout = layoutSemanticDocument(part, 1, {
    measurer,
    geometry: GEOMETRY,
    inlineDrawingLayout: context(part),
  });
  const table = layout.pages[0]!.fragments.find((f) => f.kind === 'table')!;
  const paragraph = table.rows[0]!.cells[0]!.blocks[0]!;
  if (paragraph.kind !== 'paragraph') throw Error('Missing cell paragraph');
  const [first, second] = paragraph.lines;
  expect(geometry(layout).pictureTop).toBeCloseTo(first!.box.y + 14, 3);
  expect(second!.box.y).toBeCloseTo(geometry(layout).pictureTop! + HEIGHT_PT, 3);
  expect(second!.box.x).toBeCloseTo(first!.box.x, 3);
  expect(second!.box.width).toBeCloseTo(first!.box.width, 3);
});

for (const [frame, offset, previous] of [
  ['paragraph', 4, ''],
  ['paragraph', 0, ''],
  ['margin', 4, ''],
  ['margin', 4, '<w:p><w:r><w:t>Lead</w:t></w:r></w:p>'],
] as const) {
  test(`an empty line clears a square at ${offset} pt from the ${frame}${previous ? ' after text' : ''}`, () => {
    const part = load(offset, SQUARE, { width: 300, frame, previous });
    const layout = layoutSemanticDocument(part, 1, {
      measurer,
      geometry: GEOMETRY,
      inlineDrawingLayout: context(part),
    });
    const table = layout.pages[0]!.fragments.find((f) => f.kind === 'table')!;
    const paragraph = table.rows[0]!.cells[0]!.blocks.at(-1)!;
    if (paragraph.kind !== 'paragraph') throw Error('Missing cell paragraph');
    const line = paragraph.lines[0]!.box;
    expect(geometry(layout).pictureTop).toBeCloseTo(offset, 3);
    expect(line.y).toBeCloseTo(offset + HEIGHT_PT, 3);
    expect(geometry(layout).rowTops[1]).toBeCloseTo(line.y + line.height, 3);
  });
}

test('a margin square with space beside it leaves the empty line in place', () => {
  const part = load(4, SQUARE, { frame: 'margin' });
  const layout = layoutSemanticDocument(part, 1, {
    measurer,
    geometry: GEOMETRY,
    inlineDrawingLayout: context(part),
  });
  const table = layout.pages[0]!.fragments.find((f) => f.kind === 'table')!;
  const paragraph = table.rows[0]!.cells[0]!.blocks[0]!;
  if (paragraph.kind !== 'paragraph') throw Error('Missing cell paragraph');
  expect(paragraph.lines[0]!.box.y).toBeCloseTo(0, 3);
});

for (const frame of ['paragraph', 'margin'] as const) {
  test(`a fixed row keeps the picture at the ${frame} when its mark cannot fit below`, () => {
    const part = load(0, SQUARE, { width: 300, frame, exact: true });
    const layout = layoutSemanticDocument(part, 1, {
      measurer,
      geometry: GEOMETRY,
      inlineDrawingLayout: context(part),
    });
    expect(geometry(layout).rowTops[1]).toBeCloseTo(40, 3);
    expect(geometry(layout).pictureTop).toBeCloseTo(0, 3);
    const table = layout.pages[0]!.fragments.find((f) => f.kind === 'table')!;
    const paragraph = table.rows[0]!.cells[0]!.blocks[0]!;
    if (paragraph.kind !== 'paragraph') throw Error('Missing cell paragraph');
    const mark = paragraph.lines[0]!.box;
    expect(mark.y + mark.height).toBeLessThanOrEqual(40.001);
  });
}
