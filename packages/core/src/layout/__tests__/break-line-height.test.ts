// The line box a line break (`w:br`, CT_Br, ECMA-376 17.3.3.1) gives the line it ends.
//
// The break sizes only a line that nothing else has sized. A line of text keeps the box of its
// text when a larger run holds the break, and a line that holds an inline picture keeps the
// picture's box: the break adds no text descent below it. A line that holds only the break,
// or the break after spaces, takes the box of the break's run.

import { describe, expect, test } from 'bun:test';
import {
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlPart,
} from '../../store/package/ooxml-tree.ts';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import type { ImageResourceState } from '../../store/package/image-resources.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type TextMeasurer } from '../semantic-records.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OWNER = '/word/document.xml';

/** Size-aware metrics: line height 1.15em, baseline 0.9em, so the descent is 0.25em. */
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.15, baseline: style.fontSizePt * 0.9 }),
};
const line = (sizePt: number) => sizePt * 1.15;

const READY: ImageResourceState = Object.freeze({
  kind: 'ready',
  partName: '/word/media/image1.png',
  contentId: 'image1',
  resourceKey: 'k1',
  mime: 'image/png',
  pixelWidth: 100,
  pixelHeight: 100,
  dpiX: 96,
  dpiY: 96,
});

const PICTURE_PT = 100;
const run = (content: string, sz = 24) =>
  `<w:r><w:rPr><w:sz w:val="${sz}"/></w:rPr>${content}</w:r>`;
const text = (value: string, sz = 24) => run(`<w:t xml:space="preserve">${value}</w:t>`, sz);
const br = (sz = 24) => run('<w:br/>', sz);
const picture = (sz = 24) => {
  const emu = PICTURE_PT * 12700;
  return run(
    '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${emu}" cy="${emu}"/><wp:docPr id="1" name="picture"/>` +
      `<a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
      '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      `<pic:spPr><a:xfrm><a:ext cx="${emu}" cy="${emu}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>',
    sz
  );
};

function documentOf(paragraph: string): OoxmlPart {
  const xml =
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
    `<w:body><w:p>${paragraph}</w:p></w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: OWNER, contentType: 'application/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function paragraphLines(paragraph: string) {
  const part = documentOf(paragraph);
  const atoms = indexInlineDrawingProjectionsInPart(part);
  const inlineDrawingLayout: InlineDrawingLayoutContext = {
    ownerPartName: OWNER,
    projectionForAtom: (atomId) => atoms.get(atomId) ?? null,
    project: (node) =>
      atoms.get(node.id) ??
      projectDrawing(node, { ownerPartName: OWNER, limits: DEFAULT_DRAWING_PROJECTION_LIMITS }),
    resourceOf: () => READY,
  };
  const layout = layoutSemanticDocument(part, 1, { measurer, inlineDrawingLayout });
  return paragraphFragmentsOf(layout.pages[0]!)[0]!.lines;
}
const lineHeights = (paragraph: string) => paragraphLines(paragraph).map((l) => l.box.height);

describe('the line box of a line break', () => {
  test('a picture line ended by a break keeps the picture height', () => {
    const [pictureLine, next] = lineHeights(picture() + br() + text('After'));
    expect(pictureLine).toBeCloseTo(PICTURE_PT, 6);
    expect(next).toBeCloseTo(line(12), 6);
    // Two pictures and a break: the taller picture alone.
    expect(lineHeights(picture() + picture() + br() + text('After'))[0]).toBeCloseTo(PICTURE_PT, 6);
  });

  test('a larger run that holds the break does not raise a line of text', () => {
    const heights = lineHeights(text('Before', 24) + br(48) + text('After', 24));
    expect(heights).toEqual([line(12), line(12)]);
    // The same paragraph with a break of the text size.
    expect(lineHeights(text('Before', 24) + br(24) + text('After', 24))).toEqual(heights);
  });

  test('a larger break span is no taller than the line it ends', () => {
    // Paint reads span heights for the glyph band, so the break span keeps the text height.
    const [first] = paragraphLines(text('Before', 24) + br(48) + text('After', 24));
    const breakSpan = first!.spans.find((span) => span.text === '\n')!;
    expect(breakSpan.box.height).toBeCloseTo(line(12), 6);
    // A picture line keeps a text-height break span, not the picture height.
    const [pictureLine] = paragraphLines(picture() + br() + text('After'));
    expect(pictureLine!.spans.find((span) => span.text === '\n')!.box.height).toBeCloseTo(
      line(12),
      6
    );
  });

  test('a line that holds only the break takes the break run box', () => {
    // Two empty lines from 24pt breaks, then 12pt text.
    expect(lineHeights(br(48) + br(48) + text('After', 24))).toEqual([
      line(24),
      line(24),
      line(12),
    ]);
    // Spaces before the break draw no ink, so the break still sizes the line.
    expect(lineHeights(text('   ', 24) + br(48) + text('After', 24))[0]).toBeCloseTo(line(24), 6);
  });
});
