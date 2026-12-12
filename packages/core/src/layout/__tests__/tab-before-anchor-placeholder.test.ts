// An anchored drawing (`wp:anchor`, CT_Anchor, ECMA-376 Part 1 §20.4.2.3) takes no room on the
// line of its anchor. A tab (`w:tab`, §17.3.3.32) that reaches the text edge before it keeps its
// line, as a tab at the paragraph end does. Text after the same tab still opens the next line.

import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A 72pt picture anchored at the paragraph, with no text wrapping. */
const anchored =
  '<w:r><w:drawing>' +
  '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="914400" cy="914400"/><wp:wrapNone/><wp:docPr id="1" name="pic"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>' +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
const tabs = (count: number) => `<w:r>${'<w:tab/>'.repeat(count)}</w:r>`;

/** The text of each line, on a 432pt line with the default 36pt tab grid. */
function lineTexts(runs: string): string[] {
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
      `<w:body><w:p>${runs}</w:p></w:body></w:document>`
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 12),
    inlineDrawingLayout: layoutContext(part),
    geometry: { width: 432, height: 600, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  return linesOf(layout).map((line) =>
    line.spans
      .map((span) => span.text)
      .join('')
      .replace(/￼/g, '')
  );
}

test('a tab that reaches the text edge keeps its line before an anchored drawing', () => {
  expect(lineTexts(tabs(12) + anchored)).toEqual(['\t'.repeat(12)]);
  expect(lineTexts(tabs(6) + anchored + tabs(6))).toEqual(['\t'.repeat(12)]);
});

test('text after the anchored drawing still moves the last tab to the next line', () => {
  expect(lineTexts(tabs(12) + anchored + '<w:r><w:t>x</w:t></w:r>')).toEqual([
    '\t'.repeat(11),
    '\tx',
  ]);
});
