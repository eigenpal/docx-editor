// A centered or right tab aligns the whole segment after it, inline pictures included.

import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { indexInlineDrawingProjectionsInPart } from '../../store/package/drawing-projection.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { anchorLineStartsByModelOffset } from '../anchor-line-probe.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = `xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${DML}" xmlns:pic="${PIC}" xmlns:r="${REL}"`;
const resource = Object.freeze({
  kind: 'ready' as const,
  partName: '/word/media/example.png',
  contentId: 'example',
  resourceKey: 'example',
  mime: 'image/png',
  pixelWidth: 800,
  pixelHeight: 100,
  dpiX: 96,
  dpiY: 96,
});

/** An inline picture 60pt wide and 20pt tall. */
const picture =
  '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
  `<wp:extent cx="${60 * 12700}" cy="${20 * 12700}"/><wp:docPr id="1" name="p"/><wp:cNvGraphicFramePr/>` +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"/>` +
  '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="example"/></pic:blipFill><pic:spPr>' +
  `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${60 * 12700}" cy="${20 * 12700}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData>' +
  '</a:graphic></wp:inline></w:drawing></w:r>';

function paragraphLines(body: string, width = 400, mode?: number) {
  const parsed = readOoxmlPart(`<w:document ${NS}><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!parsed.ok) throw Error(parsed.reason);
  const projections = indexInlineDrawingProjectionsInPart(parsed.part);
  const layout = layoutSemanticDocument(parsed.part, 1, {
    measurer: createFixedMeasurer(6, 14),
    ...(mode !== undefined && { compatibilityMode: mode }),
    geometry: { width, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    inlineDrawingLayout: {
      ownerPartName: parsed.part.name,
      projectionForAtom: (id) => projections.get(id) ?? null,
      project: (node) => projections.get(node.id) ?? null,
      resourceOf: () => resource,
    },
  });
  return linesOf(layout);
}

/** Where the text after the tab starts, and its own width. */
function textBox(
  alignment: 'center' | 'right' | 'decimal',
  text = 'AB'
): { x: number; width: number } {
  const body =
    `<w:p><w:pPr><w:tabs><w:tab w:val="${alignment}" w:pos="4000"/></w:tabs></w:pPr>` +
    `<w:r><w:tab/><w:t>${text}</w:t></w:r>${picture}</w:p>`;
  return paragraphLines(body)[0]!.spans.find((span) => span.text.startsWith(text.slice(0, 2)))!.box;
}

test('a floating picture takes no space between an aligned tab and its text', () => {
  const floating = picture
    .replace(
      /<wp:inline [^>]+>/,
      '<wp:anchor simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
        '<wp:simplePos x="0" y="0"/>' +
        '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
        '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>'
    )
    .replace('</wp:inline>', '</wp:anchor>')
    .replace('<wp:docPr', '<wp:wrapNone/><wp:docPr');
  for (const alignment of ['center', 'right', 'decimal']) {
    const line = (object: string) =>
      paragraphLines(
        `<w:p><w:pPr><w:tabs><w:tab w:val="${alignment}" w:pos="4000"/></w:tabs></w:pPr>` +
          `<w:r><w:tab/></w:r>${object}<w:r><w:t>12.50</w:t></w:r></w:p>`
      )[0]!;
    const control = line('');
    const actual = line(floating);
    expect(actual.spans.map((span) => span.box)).toEqual(control.spans.map((span) => span.box));
    expect(actual.range.end).toBe(control.range.end + 1);
  }
});

test('a floating picture at a full line edge stays on its text line', () => {
  const base = { props: [], style: DEFAULT_RUN_STYLE };
  const starts = anchorLineStartsByModelOffset({
    pieces: [
      { ...base, text: 'AB', start: 0, end: 2 },
      { ...base, text: '\uFFFC', start: 2, end: 3, projected: true, anchoredAtom: true },
    ],
    measurer: createFixedMeasurer(6, 14),
    available: 12,
    firstLineOffset: 0,
    anchorStarts: [2],
    equationLayoutOf: () => null,
  });
  expect(starts.get(2)).toBe(0);
});

test('the segment after a centered or right tab includes its inline picture', () => {
  // The segment is the text and the 60pt picture, aligned on the stop at 200pt.
  const center = textBox('center');
  expect(center.x).toBeCloseTo(200 - (center.width + 60) / 2, 5);
  const right = textBox('right');
  expect(right.x).toBeCloseTo(200 - (right.width + 60), 5);
});

test('text with an inline picture that is too long for the line aligns as a whole', () => {
  // Twelve words and the 60pt picture do not fit in the 400pt line. A picture is not measured
  // as a word that stays on the line, so the tab width comes from the whole segment: it has
  // none, and the text starts at the pen.
  const words = Array.from({ length: 11 }, () => 'wwwww').join(' ');
  expect(textBox('center', `AB ${words}`).x).toBe(0);
});

test('an inline picture after a number ends the number that a decimal stop aligns', () => {
  // The number "12" ends before the picture, so its end and not the picture's lands on 200pt.
  const number = textBox('decimal', '12');
  expect(number.x + number.width).toBeCloseTo(200, 5);
});

test('a tab after a full-width inline picture opens a line even at a custom edge stop', () => {
  const atEdge = (width: number, afterPicture = '') =>
    `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="${width * 20}"/></w:tabs></w:pPr>` +
    picture +
    afterPicture +
    '<w:r><w:tab/><w:tab/></w:r></w:p>';
  for (const mode of [14, 15]) {
    const lines = paragraphLines(atEdge(60), 60, mode);
    expect(lines[0]!.drawings).toHaveLength(1);
    // Modern modes also wrap the second tab once the first one reaches the stop.
    expect(lines.slice(1).map((line) => line.spans.map((s) => s.text).join(''))).toEqual(
      mode === 14 ? ['\t\t'] : ['\t', '\t']
    );
  }
  // Once text reaches the stop, the legacy exception for trailing tabs still applies.
  const withText = atEdge(72, '<w:r><w:t>AB</w:t></w:r>');
  expect(paragraphLines(withText, 72, 14)).toHaveLength(1);
  expect(paragraphLines(withText, 72, 15)).toHaveLength(2);
});
