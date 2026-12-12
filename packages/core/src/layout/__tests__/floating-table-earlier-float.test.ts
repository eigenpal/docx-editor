// A floating table (`w:tblpPr`, `CT_TblPPr`, ECMA-376 Part 1, 17.4.57) after a wrapping picture
// anchored earlier on the page (`wp:anchor`, 20.4.2.3). A wrap band (`wp:wrapSquare` 20.4.2.17,
// `wp:wrapTight` 20.4.2.19, `wp:wrapTopAndBottom` 20.4.2.20) that ends above the table's cells
// never wraps them: the table floats, and the text after it wraps beside it.

import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { caretAt } from '../semantic-interaction.ts';
import type { ParagraphFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';
import { isOutOfFlowTableFragment } from '../table-float-position.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12700;

/** A `width` x `height` picture, `x` from the column and `y` below its paragraph's top. */
const picture = (wrap: string, x: number, y: number, width: number, height: number) =>
  '<w:r><w:drawing>' +
  '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0"' +
  ' allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="column"><wp:posOffset>${x * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${y * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${width * EMU}" cy="${height * EMU}"/>${wrap}` +
  '<wp:docPr id="1" name="pic1"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr>` +
  '<pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext cx="${width * EMU}" cy="${height * EMU}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
  '</wp:anchor></w:drawing></w:r>';
const SQUARE = '<wp:wrapSquare wrapText="bothSides"/>';
const TOP_AND_BOTTOM = '<wp:wrapTopAndBottom/>';
const TIGHT =
  '<wp:wrapTight wrapText="bothSides"><wp:wrapPolygon edited="0"><wp:start x="0" y="0"/>' +
  '<wp:lineTo x="21600" y="0"/><wp:lineTo x="21600" y="21600"/><wp:lineTo x="0" y="21600"/>' +
  '<wp:lineTo x="0" y="0"/></wp:wrapPolygon></wp:wrapTight>';
const THROUGH = TIGHT.replaceAll('wrapTight', 'wrapThrough');

const p = (text: string, content = '') =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${content}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

// By default a 100pt table, 2pt below the top of the paragraph after it (`w:tblpY` in twips).
const table = (y = 40, width = 2000, x = 0, vertAnchor = 'text') =>
  '<w:tbl><w:tblPr><w:tblpPr' +
  ` w:leftFromText="120" w:rightFromText="120" w:vertAnchor="${vertAnchor}"` +
  ` w:horzAnchor="margin" w:tblpX="${x}" w:tblpY="${y}"/><w:tblW w:w="${width}" w:type="dxa"/>` +
  `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
  '<w:tr><w:trPr><w:trHeight w:val="1200"/></w:trPr>' +
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${p('Cell')}</w:tc></w:tr></w:tbl>`;

const documentOf = (lead: string, section = '', tableXml = table()) =>
  load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>` +
      `${lead}${p('Top')}${tableXml}${p('Side text')}${p('Tail')}${section}</w:body></w:document>`
  );

const optionsOf = (part: ReturnType<typeof load>) => ({
  measurer: createFixedMeasurer(6, 12),
  geometry: { width: 400, height: 400, margin: { top: 20, right: 20, bottom: 20, left: 20 } },
  inlineDrawingLayout: layoutContext(part),
});

function render(lead: string, section = '', tableXml = table()) {
  const part = documentOf(lead, section, tableXml);
  const options = optionsOf(part);
  const layout = layoutSemanticDocument(part, 0, options);
  // An incremental pass over the same input agrees with a full layout.
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...options, session }).pages).toEqual(
      layout.pages
    );
  const fragments = layout.pages[0]!.fragments;
  const floated = fragments.findLast((f): f is TableFragmentRecord => f.kind === 'table')!;
  const paragraphs = fragments.filter((f): f is ParagraphFragmentRecord => f.kind === 'paragraph');
  const side = paragraphs.find((f) => f.lines[0]?.spans[0]?.text.startsWith('Side'))!;
  return { layout, floated, side, measurer: options.measurer };
}

const expectBesideTable = (floated: TableFragmentRecord, side: ParagraphFragmentRecord) => {
  expect(isOutOfFlowTableFragment(floated)).toBe(true);
  const line = side.lines[0]!;
  expect(Math.abs(line.box.y + 2 - floated.box.y)).toBeLessThan(0.1);
  expect(line.spans[0]!.box.x).toBeGreaterThanOrEqual(floated.box.x + floated.box.width);
};

test('a floating table below a top-and-bottom picture wraps the next paragraph', () => {
  const { layout, floated, side, measurer } = render(
    p('', picture(TOP_AND_BOTTOM, 150, 0, 60, 40))
  );
  expectBesideTable(floated, side);
  // The caret stands beside the table, on the line it shares with it.
  const line = side.lines[0]!;
  const caret = caretAt(layout, { paragraphId: side.paragraphId, offset: 2 }, measurer)!;
  const span = line.spans[0]!;
  expect(caret.x).toBeGreaterThan(span.box.x);
  expect(caret.x).toBeLessThan(span.box.x + span.box.width);
  expect(caret.y).toBeCloseTo(line.box.y, 6);
});

test('a floating table below a square picture wraps the next paragraph', () => {
  const { floated, side } = render(p('Lead', picture(SQUARE, 150, 0, 60, 20)));
  expectBesideTable(floated, side);
});

test('a floating table below a contour picture wraps the next paragraph', () => {
  for (const wrap of [TIGHT, THROUGH]) {
    const { floated, side } = render(p('Lead', picture(wrap, 150, 0, 60, 20)));
    expectBesideTable(floated, side);
  }
});

test('a margin-anchored table goes to the page of its anchor below an earlier picture', () => {
  // The anchor paragraph opens the next page (`w:pageBreakBefore`), and the table goes with it,
  // as it does without the picture.
  const xml = (lead: string) =>
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>` +
    `${lead}${p('Top')}${table(2400, 2000, 0, 'margin')}` +
    '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Anchor</w:t></w:r></w:p></w:body></w:document>';
  const pageOfTable = (lead: string) => {
    const part = load(xml(lead));
    const pages = layoutSemanticDocument(part, 0, optionsOf(part)).pages;
    return pages.findIndex((page) => page.fragments.some((f) => f.kind === 'table'));
  };
  expect(pageOfTable(p('Lead'))).toBe(1);
  expect(pageOfTable(p('', picture(TOP_AND_BOTTOM, 150, 0, 60, 40)))).toBe(1);
});

const expectRowFlow = (floated: TableFragmentRecord, side: ParagraphFragmentRecord) => {
  expect(isOutOfFlowTableFragment(floated)).toBe(false);
  expect(side.lines[0]!.box.y).toBeGreaterThanOrEqual(floated.box.y + floated.box.height);
};

test('a page-fixed square beside the table leaves the passage open', () => {
  const square = picture(SQUARE, 300, 20, 60, 80).replace(
    'relativeFrom="paragraph"',
    'relativeFrom="page"'
  );
  const { floated, side } = render(p('Lead', square));
  expectBesideTable(floated, side);
  const last = side.lines[0]!.spans.at(-1)!;
  expect(last.box.x + last.box.width).toBeLessThanOrEqual(300);
});

test('a page-fixed square over the cells still needs row placement', () => {
  const square = picture(SQUARE, 50, 20, 60, 80).replace(
    'relativeFrom="paragraph"',
    'relativeFrom="page"'
  );
  const { floated, side } = render(p('Lead', square));
  expectRowFlow(floated, side);
});

test('a square picture that reaches down beside the cells keeps the table in the row flow', () => {
  // The band ends 38pt below the top of the cells, right of the table.
  const { floated, side } = render(p('Lead', picture(SQUARE, 300, 0, 60, 80)));
  expectRowFlow(floated, side);
});

test('a top-and-bottom picture beside the cells keeps the table in the row flow', () => {
  // The band starts below the top line, beside the cells; it blocks the whole line there.
  const { floated, side } = render(p('Lead', picture(TOP_AND_BOTTOM, 300, 40, 60, 20)));
  expectRowFlow(floated, side);
});

test('a two-column flow keeps the row flow below an earlier top-and-bottom picture', () => {
  // The anchor can reach the next column, whose top is above the cursor: no reach is read.
  const columns = '<w:sectPr><w:cols w:num="2" w:space="20"/></w:sectPr>';
  const { floated, side } = render(p('', picture(TOP_AND_BOTTOM, 20, 0, 60, 40)), columns);
  expectRowFlow(floated, side);
});

test('tables that share an anchor keep the row flow below an earlier picture', () => {
  // A table in the row flow sets the shared anchor at its own top, and the others follow it
  // there. So no table of the group reads its top before placement, in either order.
  const picture80 = p('Lead', picture(SQUARE, 250, 0, 60, 80));
  const picture30 = p('Lead', picture(SQUARE, 300, 0, 60, 30));
  for (const [lead, tables] of [
    // The first table reaches the band; the second, right of it, would not.
    [picture80, table() + table(40, 1600, 4400)],
    // The first table starts below the band; the second reaches it.
    [picture30, table(600) + table(0)],
  ] as const) {
    const { layout } = render(lead, '', tables);
    const placed = layout.pages[0]!.fragments.filter(
      (f): f is TableFragmentRecord => f.kind === 'table'
    );
    expect(placed.map(isOutOfFlowTableFragment)).toEqual([false, false]);
    const [first, second] = placed.map((f) => f.box);
    // Neither table stands on the other.
    expect(
      first!.y + first!.height <= second!.y + 0.1 || first!.x + first!.width <= second!.x + 0.1
    ).toBe(true);
  }
});

test('a raised table keeps the row flow when it could push an earlier picture down', () => {
  // A full-width table 30pt above its anchor would push the lines it covers below it, and with
  // them the picture placed above one of those lines, which could then reach the cells.
  const raised = table(-600, 7200);
  const lead = p('Lead line') + p('Above', picture(TOP_AND_BOTTOM, 150, -40, 60, 10));
  const { layout, floated } = render(lead, '', raised);
  expect(isOutOfFlowTableFragment(floated)).toBe(false);
  // The earlier lines and the picture keep their places: nothing pushes them down.
  const lines = layout.pages[0]!.fragments.flatMap((f) => (f.kind === 'paragraph' ? f.lines : []));
  const [leadLine, above] = lines;
  expect(above!.box.y).toBeCloseTo(leadLine!.box.y + leadLine!.box.height, 6);
  expect(layout.pages[0]!.anchoredDrawings![0]!.y).toBeCloseTo(above!.box.y - 40, 6);
});

test('an edit that makes an earlier picture reach the cells gives the same pages as a full layout', () => {
  // The picture grows down into the cells and back: the table goes to the row flow and floats
  // again. Each incremental pass after the edit agrees with a fresh layout.
  const session = createLayoutSession();
  const heights = [20, 80, 20];
  const floats: boolean[] = [];
  heights.forEach((height, revision) => {
    const part = documentOf(p('Lead', picture(SQUARE, 150, 0, 60, height)));
    const options = optionsOf(part);
    const incremental = layoutSemanticDocument(part, revision, { ...options, session });
    const fresh = layoutSemanticDocument(part, revision, options);
    expect(incremental.pages).toEqual(fresh.pages);
    const floated = fresh.pages[0]!.fragments.findLast(
      (f): f is TableFragmentRecord => f.kind === 'table'
    )!;
    floats.push(isOutOfFlowTableFragment(floated));
  });
  expect(floats).toEqual([true, false, true]);
});
