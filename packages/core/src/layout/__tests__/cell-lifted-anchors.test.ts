// A top-and-bottom object that a negative offset lifts above its own paragraph in a table cell
// moves the earlier lines of the cell that its band crosses below it, and keeps its own place.
// The text after it then starts where it does for the same object at offset zero.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const measurer = createFixedMeasurer(6, 14);
const PICTURE_PT = 64;

function anchor(offsetPt: number): string {
  const extent = PICTURE_PT * 12_700;
  return (
    '<w:r><w:drawing>' +
    `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">` +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${offsetPt * 12_700}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="914400" cy="${extent}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    '<wp:wrapTopAndBottom/><wp:docPr id="1" name="band"/>' +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:ext cx="914400" cy="${extent}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>'
  );
}

function layoutOf(offsetPt: number): SemanticLayout {
  const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const cell = '<w:p/>' + `<w:p>${anchor(offsetPt)}</w:p>` + text('After one') + text('After two');
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>` +
      '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>' +
      cell +
      '</w:tc></w:tr></w:tbl>' +
      text('Below') +
      '</w:body></w:document>'
  );
  return layoutSemanticDocument(part, 1, { measurer, inlineDrawingLayout: layoutContext(part) });
}

/** The first line top of each paragraph, cell paragraphs included, in flow order. */
function paragraphTops(layout: SemanticLayout): number[] {
  const tops: number[] = [];
  const walk = (blocks: readonly BlockFragmentRecord[]) => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') tops.push(block.lines[0]!.box.y);
      else for (const row of block.rows) for (const cell of row.cells) walk(cell.blocks);
    }
  };
  walk(layout.pages[0]!.fragments);
  return tops;
}

describe('a top-and-bottom object lifted above its paragraph in a table cell', () => {
  test('moves the earlier empty line below its band', () => {
    const lifted = paragraphTops(layoutOf(-16));
    const level = paragraphTops(layoutOf(0));
    const [empty, anchorLine, afterOne, afterTwo, below] = lifted;
    // The band runs from the cell top to 64 pt; the empty line moves below it.
    expect(empty).toBeCloseTo(PICTURE_PT, 3);
    expect(anchorLine).toBeGreaterThan(empty!);
    // The text after the object starts where it does at offset zero.
    expect(afterOne).toBeCloseTo(level[2]!, 3);
    expect(afterTwo).toBeCloseTo(level[3]!, 3);
    // The object keeps its place, so the row ends where the text does.
    expect(below).toBeCloseTo(level[4]!, 3);
  });

  test('leaves the earlier lines in place for an object at offset zero', () => {
    const [empty] = paragraphTops(layoutOf(0));
    expect(empty).toBeCloseTo(0, 3);
  });
});
