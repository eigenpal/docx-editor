// A top-and-bottom object (`wp:wrapTopAndBottom`, CT_WrapTopBottom, ECMA-376 Part 1 §20.4.2.20)
// that a table cell (`w:tc`, §17.4.65) lays out moves the text of that cell below it. The text
// of the other cells in its row keeps its place.

import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { anchoredDrawingsOf, linesOf } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A 72pt picture anchored at its paragraph, with top-and-bottom wrap. */
const picture = (layoutInCell: '0' | '1') =>
  '<w:r><w:drawing>' +
  '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0"' +
  ` allowOverlap="1" layoutInCell="${layoutInCell}" relativeHeight="1">` +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="914400" cy="914400"/><wp:wrapTopAndBottom/><wp:docPr id="1" name="pic"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>' +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;

/** The top of the first line that holds `text`. */
function lineTop(layoutInCell: '0' | '1', compatibilityMode: number, text: string): number {
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      '<w:body><w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
      cell(`<w:p>${picture(layoutInCell)}</w:p>${paragraph('Below')}`) +
      cell(paragraph('Middle')) +
      cell(paragraph('Right')) +
      '</w:tr></w:tbl><w:p/></w:body></w:document>'
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode,
    inlineDrawingLayout: layoutContext(part),
    geometry: { width: 500, height: 600, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const line = linesOf(layout).find((entry) =>
    entry.spans.some((span) => span.text.includes(text))
  );
  if (!line) throw new Error(`no line holds ${text}`);
  return line.box.y;
}

test('an object a cell lays out moves only the text of its own cell', () => {
  for (const mode of [14, 15]) {
    expect(lineTop('1', mode, 'Below')).toBeGreaterThanOrEqual(72);
    expect(lineTop('1', mode, 'Middle')).toBeLessThan(1);
    expect(lineTop('1', mode, 'Right')).toBeLessThan(1);
  }
  // From mode 15 the cell lays out an object marked `layoutInCell="0"` too.
  expect(lineTop('0', 15, 'Middle')).toBeLessThan(1);
});

test('before mode 15 an object placed against the page moves the whole row', () => {
  expect(lineTop('0', 14, 'Middle')).toBeGreaterThanOrEqual(72);
});

test.each(['top', 'center', 'bottom'])(
  'a margin picture with %s alignment holds its row open and wraps earlier lines',
  (alignment) => {
    const square = picture('1')
      .replace('distB="0"', 'distB="76200"')
      .replace(
        'relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset>',
        `relativeFrom="margin"><wp:align>${alignment}</wp:align>`
      )
      .replace('<wp:wrapTopAndBottom/>', '<wp:wrapSquare wrapText="bothSides"/>');
    const part = load(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
        '<w:body><w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
        cell(paragraph('First') + `<w:p>${square}<w:r><w:t>Anchor</w:t></w:r></w:p>`) +
        cell(paragraph('Neighbor')) +
        '</w:tr><w:tr>' +
        cell(paragraph('Next')) +
        cell(paragraph('Last')) +
        '</w:tr></w:tbl>' +
        '</w:body></w:document>'
    );
    const layout = layoutSemanticDocument(part, 1, {
      measurer: createFixedMeasurer(6, 12),
      compatibilityMode: 15,
      inlineDrawingLayout: layoutContext(part),
      geometry: { width: 500, height: 600, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    });
    const span = (text: string) =>
      linesOf(layout)
        .flatMap((l) => l.spans)
        .find((s) => s.text === text)!;
    expect(span('First').box.x).toBeCloseTo(span('Anchor').box.x, 2);
    expect(span('First').box.x).toBeGreaterThanOrEqual(72);
    expect(span('Neighbor').box.y).toBeCloseTo(span('First').box.y, 2);
    expect(span('Next').box.y).toBeGreaterThanOrEqual(78);
    expect(span('Next').box.x).toBeLessThan(10);
    expect(span('Next').box.y).toBeCloseTo(span('Last').box.y, 2);
  }
);

test.each([
  ['margin', -12, 2],
  ['column', -5, 5],
  ['page', 3, 3],
  ['margin', 4, 14],
] as const)(
  'a square at %s offset %d wraps its own paragraph at its painted edge',
  (frame, offset, left) => {
    const square = picture('1')
      .replace('distR="0"', 'distR="76200"')
      .replace(
        'relativeFrom="column"><wp:posOffset>0',
        `relativeFrom="${frame}"><wp:posOffset>${offset * 12700}`
      )
      .replace(
        '<wp:wrapTopAndBottom/>',
        '<wp:effectExtent l="25400" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/>'
      );
    const part = load(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
        '<w:body><w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
        '<w:tblCellMar><w:left w:w="200" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
        cell(paragraph('Beside')) +
        cell(`<w:p>${square}<w:r><w:t>Label</w:t></w:r></w:p>` + paragraph('Next')) +
        '</w:tr></w:tbl></w:body></w:document>'
    );
    const layout = layoutSemanticDocument(part, 1, {
      measurer: createFixedMeasurer(6, 12),
      compatibilityMode: 15,
      inlineDrawingLayout: layoutContext(part),
      geometry: { width: 500, height: 600, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    });
    const page = layout.pages[0]!;
    const table = page.fragments.find((f) => f.kind === 'table')!;
    const origin = table.rows[0]!.cells[1]!.box.x;
    const drawing = anchoredDrawingsOf(page)[0]!;
    const spans = linesOf(layout).flatMap((line) => line.spans);
    const x = (text: string) => spans.find((span) => span.text === text)!.box.x;
    expect(drawing.x - origin).toBeCloseTo(left, 3);
    expect(x('Next')).toBeCloseTo(drawing.x + 72 + 6, 3);
    expect(x('Label')).toBeCloseTo(x('Next'), 3);
  }
);
