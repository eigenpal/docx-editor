// A passage narrower than a quarter inch beside a square-wrapped object (`wp:wrapSquare`,
// CT_WrapSquare, ECMA-376 Part 1 §20.4.2.17) holds no text: the line moves below the object,
// in the body and in a table cell (`w:tc`, §17.4.65). In the body the paragraph mark of an
// empty paragraph moves too. The standard gives no minimum; the layout uses a quarter inch, as
// it does beside floating tables.

import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12700;
const HEIGHT = 40;

/** A picture `width` points wide and 40pt high at the left of its column, square wrap. */
const picture = (width: number) =>
  '<w:r><w:drawing>' +
  '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0"' +
  ' allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  `<wp:extent cx="${width * EMU}" cy="${HEIGHT * EMU}"/>` +
  '<wp:wrapSquare wrapText="bothSides" distT="0" distB="0" distL="0" distR="0"/>' +
  '<wp:docPr id="1" name="pic"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext cx="${width * EMU}" cy="${HEIGHT * EMU}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>` +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

/** In a 200pt column, the top of the anchor paragraph's line and of the line after it. */
function tops(passage: number, text: string, inCell: boolean): [number, number] {
  const anchor = `<w:p>${picture(200 - passage)}${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
  const content = `${anchor}<w:p><w:r><w:t>Next</w:t></w:r></w:p>`;
  const body = inCell
    ? '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>' +
      '<w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      `<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl><w:p/>`
    : content;
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      `<w:body>${body}</w:body></w:document>`
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
    inlineDrawingLayout: layoutContext(part),
    geometry: { width: 200, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const lines = linesOf(layout);
  const next = lines.findIndex((line) => line.spans.some((span) => span.text.includes('Next')));
  return [lines[next - 1]!.box.y, lines[next]!.box.y];
}

for (const inCell of [false, true]) {
  const where = inCell ? 'in a table cell' : 'in the body';
  test(`a passage narrower than a quarter inch holds no line ${where}`, () => {
    // A 6pt letter fits a 12pt passage, but the passage is too narrow to hold it.
    expect(tops(12, 'x', inCell)[0]).toBeGreaterThanOrEqual(HEIGHT);
    if (!inCell) expect(tops(12, '', inCell)[0]).toBeGreaterThanOrEqual(HEIGHT);
    expect(tops(17, 'x', inCell)[0]).toBeGreaterThanOrEqual(HEIGHT);
  });

  test(`a passage of a quarter inch or more holds the line ${where}`, () => {
    expect(tops(18, 'x', inCell)[0]).toBeLessThan(1);
    expect(tops(24, 'x', inCell)[0]).toBeLessThan(1);
    expect(tops(24, '', inCell)[0]).toBeLessThan(1);
  });
}
