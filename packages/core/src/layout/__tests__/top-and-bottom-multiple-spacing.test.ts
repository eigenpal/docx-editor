// A top-and-bottom picture below the top of its own paragraph, under multiple line spacing.
//
// `wp:wrapTopAndBottom` (ECMA-376 Part 1 §20.4.2.20, CT_WrapTopBottom) moves a line that
// crosses the band of the picture below it. A modern compatibility mode (§17.15.3.4
// compatSetting) tests only the content of the line against the band, not the extra space that
// an `auto` line-spacing multiple adds (`w:spacing w:lineRule="auto"`, §17.3.1.33, CT_Spacing).
// Exact and at-least spacing (ST_LineSpacingRule, §17.18.48) test the whole line.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12_700;
/** Single-spaced lines are 10pt. */
const measurer = createFixedMeasurer(6, 11);

/** A 64pt top-and-bottom picture `offset` points below the top of its paragraph. */
function picture(offset: number): string {
  const extent = `cx="${84 * EMU}" cy="${64 * EMU}"`;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${offset * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${extent}/><wp:wrapTopAndBottom/><wp:docPr id="1" name="pic"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>'
  );
}

const text = (value: string) => (value ? `<w:r><w:t>${value}</w:t></w:r>` : '');

/** The line tops of `Before`, the anchor paragraph, and `After`. */
function lineTops(spacing: string, offset: number, own: string): readonly number[] {
  const body =
    `<w:p>${text('Before')}</w:p>` +
    `<w:p><w:pPr><w:spacing ${spacing}/></w:pPr>${picture(offset)}${text(own)}</w:p>` +
    `<w:p>${text('After')}</w:p>`;
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>${body}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>'
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer,
    inlineDrawingLayout: layoutContext(part),
    compatibilityMode: 15,
  });
  return paragraphFragmentsOf(layout.pages[0]!).flatMap((fragment) =>
    fragment.lines.map((line) => line.box.y)
  );
}

const DOUBLE = 'w:line="480" w:lineRule="auto"';
const EXACT = 'w:line="600" w:lineRule="exact"';

describe('a top-and-bottom picture below the top of its paragraph', () => {
  test.each(['', 'Same'])('leaves a double-spaced line whose text ends above it (%p)', (own) => {
    // The picture is 24pt to 88pt. The line is 10pt to 30pt, and its text ends at 20pt.
    expect(lineTops(DOUBLE, 14, own)).toEqual([0, 10, 88]);
  });

  test('moves a double-spaced line whose text crosses it', () => {
    expect(lineTops(DOUBLE, 6, 'Same')).toEqual([0, 80, 100]);
  });

  test('moves an exactly spaced line that crosses it', () => {
    expect(lineTops(EXACT, 14, 'Same')).toEqual([0, 88, 118]);
  });
});
