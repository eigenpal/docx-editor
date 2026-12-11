// A side-wrapping float anchored in the middle of its paragraph, positioned from the paragraph.
//
// `wp:positionV relativeFrom="paragraph"` (ECMA-376 Part 1 §20.4.2.11, ST_RelFromV §20.4.3.5)
// places the object at an offset below the top of its anchor paragraph. The lines before the
// anchor character do not move that top, so the object wraps them too, on both of its sides
// (§20.4.2.17 wrapSquare). A `line` position follows the anchor line, so only the lines from
// the anchor on wrap.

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
/** Characters are 6pt wide and lines 10pt tall; the column is 468pt wide. */
const measurer = createFixedMeasurer(6, 11);

/** A 200pt by 60pt square-wrapped float `left` points from the column, 4pt below its frame. */
function float(frame: 'paragraph' | 'line', left: number): string {
  const extent = `cx="${200 * EMU}" cy="${60 * EMU}"`;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>${left * EMU}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="${frame}"><wp:posOffset>${4 * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent ${extent}/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="pic"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>'
  );
}

const WORDS = 'aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn oooo pppp ';
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;

/** Per line of the anchor paragraph: its top, its right end, and a test for its words. */
function lines(frame: 'paragraph' | 'line', left: number) {
  const body =
    `<w:p>${text('Top')}</w:p>` +
    `<w:p>${text(WORDS.repeat(3))}${float(frame, left)}${text(WORDS)}</w:p>`;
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
  return paragraphFragmentsOf(layout.pages[0]!)[1]!.lines.map((line) => ({
    y: line.box.y,
    right: Math.max(...line.spans.map((span) => span.box.x + span.box.width)),
    /** Whether a word starts or ends between `from` and `to`. */
    crosses: (from: number, to: number) =>
      line.spans.some(
        (span) => span.text.trim() && span.box.x < to && span.box.x + span.box.width > from
      ),
  }));
}

describe('a square-wrapped float anchored in the middle of its paragraph', () => {
  test('wraps the lines before its anchor when the paragraph positions it', () => {
    // The float covers 268pt to 468pt from the line top +4pt to +64pt. The first line crosses it.
    const [first] = lines('paragraph', 268);
    expect(first!.right).toBeLessThanOrEqual(268);
  });

  test('takes the passage on its far side for the lines before its anchor', () => {
    // The float covers 120pt to 320pt; 148pt are left on its right.
    const [first] = lines('paragraph', 120);
    expect(first!.right).toBeGreaterThan(320);
    expect(first!.crosses(120, 320)).toBe(false);
  });

  test('leaves the lines before its anchor line when the line positions it', () => {
    const [first, second] = lines('line', 268);
    expect(first!.right).toBeGreaterThan(268);
    expect(second!.right).toBeGreaterThan(268);
  });
});
