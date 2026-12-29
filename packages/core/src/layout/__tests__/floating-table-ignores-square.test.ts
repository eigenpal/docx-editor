// The cells of a floating table (`w:tblpPr`, `CT_TblPPr`, ECMA-376 Part 1 §17.4.57) ignore a
// square (`wp:wrapSquare`, `CT_WrapSquare`, §20.4.2.17) anchored before the table (`wp:anchor`,
// `CT_Anchor`, §20.4.2.3), in compatibility modes 14 and 15.

import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import type { PageRecord, TableFragmentRecord } from '../semantic-records.ts';
import { isOutOfFlowTableFragment } from '../table-float-position.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12700;

const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
const NONE = '<wp:wrapNone/>';
const TOP_AND_BOTTOM = '<wp:wrapTopAndBottom/>';
const TIGHT =
  '<wp:wrapTight wrapText="bothSides"><wp:wrapPolygon edited="0"><wp:start x="0" y="0"/>' +
  '<wp:lineTo x="21600" y="0"/><wp:lineTo x="21600" y="21600"/><wp:lineTo x="0" y="21600"/>' +
  '<wp:lineTo x="0" y="0"/></wp:wrapPolygon></wp:wrapTight>';

interface PictureOptions {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly allowOverlap?: 0 | 1;
}
const picture = (
  wrap: string,
  { x = 114, y = 14, width = 80, height = 85, allowOverlap = 1 }: PictureOptions = {}
) =>
  `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="${9 * EMU}" distR="${9 * EMU}"` +
  ` simplePos="0" behindDoc="0" locked="0" allowOverlap="${allowOverlap}" layoutInCell="1" relativeHeight="1">` +
  '<wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="column"><wp:posOffset>${x * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${y * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${width * EMU}" cy="${height * EMU}"/>${wrap}<wp:docPr id="1" name="pic1"/>` +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr>` +
  '<pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext cx="${width * EMU}" cy="${height * EMU}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
  '</wp:anchor></w:drawing></w:r>';

const p = (text: string, content = '', jc = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="exact"/>' +
  `${jc}</w:pPr>${content}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const TEXT = 'w:vertAnchor="text" w:tblpY="400"';
const PAGE = 'w:vertAnchor="page" w:tblpY="2140"';
const float = (anchor: string) =>
  `<w:tblpPr w:horzAnchor="margin" w:tblpXSpec="center" ${anchor}/>`;

/** Three 150pt columns; `first` is extra content of the first cell. */
const table = (position: string, rows = 6, first = '') =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:w="9000" w:type="dxa"/><w:jc w:val="center"/>` +
  '<w:tblLayout w:type="fixed"/></w:tblPr>' +
  `<w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>` +
  Array.from(
    { length: rows },
    (_, row) =>
      '<w:tr><w:trPr><w:trHeight w:val="510" w:hRule="atLeast"/></w:trPr>' +
      Array.from(
        { length: 3 },
        (_, column) =>
          '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>' +
          p(
            `X${row}${column} vector sample text`,
            row + column === 0 ? first : '',
            '<w:jc w:val="center"/>'
          ) +
          '</w:tc>'
      ).join('') +
      '</w:tr>'
  ).join('') +
  '</w:tbl>';

const documentOf = (body: string) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      `<w:body>${body}</w:body></w:document>`
  );

const optionsOf = (part: ReturnType<typeof load>, compatibilityMode: number | undefined) => ({
  measurer: createFixedMeasurer(5, 12),
  geometry: { width: 612, height: 792, margin: { top: 72, right: 72, bottom: 72, left: 72 } },
  inlineDrawingLayout: layoutContext(part),
  compatibilityMode,
});

function render(body: string, mode: number | undefined) {
  const part = documentOf(body);
  const options = optionsOf(part, mode);
  const { pages } = layoutSemanticDocument(part, 0, options);
  // An incremental pass over the same input agrees with a full layout.
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...options, session }).pages).toEqual(pages);
  return pages;
}

const tableOf = (page: PageRecord): TableFragmentRecord =>
  page.fragments.find((f): f is TableFragmentRecord => f.kind === 'table')!;

/** The rows' boxes, and each cell line's place and text. */
const cellGeometry = (placed: TableFragmentRecord) => ({
  box: placed.box,
  rows: placed.rows.map((row) => ({
    height: row.box.height,
    lines: row.cells.flatMap((cell) =>
      cell.blocks.flatMap((block) =>
        block.kind === 'paragraph'
          ? block.lines.map((line) => [
              line.spans[0]?.box.x,
              line.box.y,
              line.spans.map((span) => span.text).join(''),
            ])
          : []
      )
    ),
  })),
});

const lineTop = (pages: readonly PageRecord[], text: string): number => {
  for (const page of pages)
    for (const block of page.fragments)
      if (block.kind === 'paragraph')
        for (const line of block.lines)
          if (line.spans.some((span) => span.text.includes(text))) return line.box.y;
  throw new Error(`Missing ${text}`);
};

const body = (content: string, position: string, rows?: number) =>
  p('Start', content) + table(position, rows) + p('End');

for (const mode of [14, 15])
  for (const [name, anchor] of [
    ['text', TEXT],
    ['page', PAGE],
  ] as const) {
    test(`mode ${mode}: the cells of a ${name}-anchored table ignore an earlier square`, () => {
      const pages = render(body(picture(SQUARE), float(anchor)), mode);
      const placed = tableOf(pages[0]!);
      expect(isOutOfFlowTableFragment(placed)).toBe(true);
      for (const row of placed.rows) expect(row.box.height).toBeCloseTo(25.5, 5);
      for (const other of ['', picture(NONE)])
        expect(cellGeometry(placed)).toEqual(
          cellGeometry(tableOf(render(body(other, float(anchor)), mode)[0]!))
        );
    });

    test(`mode ${mode}: a ${name}-anchored table that may not overlap keeps its cells whole`, () => {
      const never = float(anchor) + '<w:tblOverlap w:val="never"/>';
      for (const [content, position] of [
        [picture(SQUARE, { allowOverlap: 0 }), float(anchor)],
        [picture(SQUARE), never],
      ] as const) {
        const placed = tableOf(render(body(content, position), mode)[0]!);
        for (const row of placed.rows) expect(row.box.height).toBeCloseTo(25.5, 5);
      }
    });
  }

test('text after a text-anchored table starts beside the picture, not below the table', () => {
  for (const mode of [14, 15]) {
    // `End` anchors the table 20pt below its own top, and the table covers no line above it.
    const pages = render(body(picture(SQUARE), float(TEXT)), mode);
    const placed = tableOf(pages[0]!);
    expect(placed.box.y).toBeCloseTo(35, 5);
    expect(lineTop(pages, 'End')).toBeCloseTo(15, 5);
  }
});

test('a square anchored before the table is ignored on a page that the rows continue on', () => {
  for (const mode of [14, 15]) {
    const long = (content: string) =>
      cellGeometry(tableOf(render(body(content, float(TEXT), 40), mode)[0]!));
    expect(long(picture(SQUARE))).toEqual(long(''));
  }
});

test('modes that were not measured keep the row flow', () => {
  for (const mode of [undefined, 11, 12]) {
    const placed = tableOf(render(body(picture(SQUARE), float(TEXT)), mode)[0]!);
    expect(isOutOfFlowTableFragment(placed)).toBe(false);
    expect(Math.max(...placed.rows.map((row) => row.box.height))).toBeGreaterThan(25.5);
  }
});

test('contour and one-sided wraps keep the row flow', () => {
  for (const wrap of [TIGHT, SQUARE.replace('bothSides', 'left')]) {
    const placed = tableOf(render(body(picture(wrap), float(TEXT)), 15)[0]!);
    expect([wrap, isOutOfFlowTableFragment(placed)]).toEqual([wrap, false]);
  }
});

test('a top-and-bottom picture still moves the table below it with its anchor', () => {
  for (const mode of [14, 15]) {
    const placed = tableOf(render(body(picture(TOP_AND_BOTTOM), float(TEXT)), mode)[0]!);
    // The picture ends at 14 + 85.
    expect(placed.box.y).toBeGreaterThanOrEqual(99);
  }
});

test('an in-flow table still clears an earlier square', () => {
  for (const mode of [14, 15]) {
    const plain = tableOf(render(body('', ''), mode)[0]!);
    const placed = tableOf(render(body(picture(SQUARE), ''), mode)[0]!);
    expect(plain.box.y).toBeCloseTo(15, 5);
    // The picture ends at 14 + 85.
    expect(placed.box.y).toBeGreaterThanOrEqual(99);
  }
});

test('a square anchored in a cell of the floating table still wraps that cell', () => {
  const own = picture(SQUARE, { x: 0, y: 0, width: 100, height: 40 });
  for (const mode of [14, 15]) {
    const withOwn = (content: string) =>
      tableOf(render(p('Start', content) + table(float(TEXT), 6, own) + p('End'), mode)[0]!);
    const placed = withOwn(picture(SQUARE));
    expect(placed.rows[0]!.box.height).toBeGreaterThan(25.5);
    expect(cellGeometry(placed)).toEqual(cellGeometry(withOwn('')));
  }
});

test('an edit that moves the picture over the cells gives the same pages as a full layout', () => {
  for (const mode of [14, 15]) {
    const session = createLayoutSession();
    const xs = [0, 114, 300, 114];
    for (const [revision, x] of xs.entries()) {
      const part = documentOf(body(picture(SQUARE, { x }), float(TEXT)));
      const options = optionsOf(part, mode);
      const edited = layoutSemanticDocument(part, revision, { ...options, session });
      expect(edited.pages).toEqual(layoutSemanticDocument(part, revision, options).pages);
    }
  }
});
