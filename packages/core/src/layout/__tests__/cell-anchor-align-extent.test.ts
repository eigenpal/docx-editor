// A centred or bottom-aligned cell aligns its text together with the drawings it lays out.
//
// `w:vAlign` (ECMA-376 Part 1 §17.4.83, `CT_VerticalJc`) moves a cell's content; a
// `wp:anchor` (§20.4.2.3) with `@layoutInCell` and a `wp:positionV` (§20.4.2.11) offset
// from its paragraph or line (`ST_RelFromV` §20.4.3.5) extends the aligned box down to the
// drawing's bottom edge. An offset above the paragraph does not extend it upward.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12_700;
const ROW_PT = 72;
const SHAPE_PT = 10;

const measurer = createFixedMeasurer(6, 14);

function cellDocument(
  vAlign: string,
  offsetPt: number,
  relativeFrom = 'paragraph',
  deleted = false
): string {
  const extent = `cx="${20 * EMU}" cy="${SHAPE_PT * EMU}"`;
  const anchor =
    '<w:r><w:drawing>' +
    '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1" relativeHeight="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    `<wp:positionH relativeFrom="column"><wp:posOffset>${30 * EMU}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${relativeFrom}"><wp:posOffset>${offsetPt * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${extent}/><wp:wrapNone/><wp:docPr id="3" name="mark"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rId14"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>';
  const run = deleted
    ? `<w:del w:id="9" w:author="Reviewer" w:date="2026-01-01T00:00:00Z">${anchor}</w:del>`
    : anchor;
  return (
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>` +
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr><w:trPr><w:trHeight w:val="${ROW_PT * 20}" w:hRule="exact"/></w:trPr>` +
    `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:vAlign w:val="${vAlign}"/></w:tcPr>` +
    `<w:p>${run}<w:r><w:t>Xg</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/></w:body></w:document>`
  );
}

/** The cell's top, its paragraph's top, and the drawing's top and bottom, in page points. */
function placement(vAlign: string, offsetPt: number, relativeFrom?: string) {
  const page = layoutPage(cellDocument(vAlign, offsetPt, relativeFrom));
  const drawing = page.anchoredDrawings![0]!;
  return {
    ...textPlacement(page),
    drawingTop: drawing.y,
    drawingBottom: drawing.y + drawing.height,
  };
}

function layoutPage(xml: string, displayMode?: 'proposed' | 'original') {
  const part = load(xml);
  return layoutSemanticDocument(part, 1, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    ...(displayMode ? { displayMode } : {}),
  }).pages[0]!;
}

function textPlacement(page: ReturnType<typeof layoutPage>) {
  const table = page.fragments.find((block) => block.kind === 'table') as TableFragmentRecord;
  const cell = table.rows[0]!.cells[0]!;
  const paragraph = cell.blocks[0]!;
  return {
    cellTop: cell.box.y,
    cellBottom: cell.box.y + cell.box.height,
    paragraphTop: paragraph.box.y,
    paragraphHeight: paragraph.box.height,
  };
}

describe('cell vertical alignment with drawings laid out in the cell', () => {
  test('a bottom-aligned cell ends the drawing, not the text, at the cell bottom', () => {
    const at = placement('bottom', 30);
    expect(at.drawingBottom).toBeCloseTo(at.cellBottom, 3);
    expect(at.paragraphTop).toBeCloseTo(at.cellBottom - 30 - SHAPE_PT, 3);
  });

  test('a centred cell centres the text and the drawing together', () => {
    const at = placement('center', 30);
    const aligned = 30 + SHAPE_PT;
    expect(at.paragraphTop - at.cellTop).toBeCloseTo((ROW_PT - aligned) / 2, 3);
    expect(at.drawingTop - at.paragraphTop).toBeCloseTo(30, 3);
  });

  test('an offset from the anchor line extends the aligned box too', () => {
    const at = placement('bottom', 30, 'line');
    expect(at.drawingBottom).toBeCloseTo(at.cellBottom, 3);
  });

  test('a drawing within the text, or above it, leaves the alignment to the text', () => {
    for (const offsetPt of [0, -20]) {
      const at = placement('bottom', offsetPt);
      expect(at.paragraphTop + at.paragraphHeight).toBeCloseTo(at.cellBottom, 3);
      expect(at.drawingTop - at.paragraphTop).toBeCloseTo(offsetPt, 3);
    }
  });

  test('a top-aligned cell keeps its text at the top and lets the drawing run below', () => {
    const at = placement('top', 70);
    expect(at.paragraphTop).toBeCloseTo(at.cellTop, 3);
    expect(at.drawingBottom).toBeGreaterThan(at.cellBottom);
  });

  test('a drawing the display mode hides leaves the alignment to the text', () => {
    // A tracked deletion (`w:del`, §17.13.5.14) hides the drawing in the proposed view only.
    const xml = cellDocument('bottom', 30, 'paragraph', true);
    const hidden = textPlacement(layoutPage(xml, 'proposed'));
    expect(hidden.paragraphTop + hidden.paragraphHeight).toBeCloseTo(hidden.cellBottom, 3);
    const shown = textPlacement(layoutPage(xml, 'original'));
    expect(shown.paragraphTop).toBeCloseTo(shown.cellBottom - 30 - SHAPE_PT, 3);
  });
});
