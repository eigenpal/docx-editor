// A drawing group whose text box member fits its text (`a:spAutoFit`, CT_TextShapeAutofit,
// ECMA-376 Part 1, 21.1.2.1.4). The member box takes the height of its story, the group's
// displayed size (`wp:extent`, CT_PositiveSize2D, 20.4.2.7) follows its members, and text
// wraps around that size (`wp:wrapTopAndBottom`, CT_WrapTopBottom, 20.4.2.20).

import { describe, expect, test } from 'bun:test';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  type AnchoredDrawingRecord,
  type SemanticLayout,
} from '../index.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { paragraphFragmentsOfBlocks } from '../semantic-record-queries.ts';
import { fitGroupTextboxes } from '../group-textbox-fit.ts';
import { ownParagraphFramedClearZones } from '../text-wrapping-break-clear.ts';
import { textboxLayoutToken } from '../textbox-layout-token.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { displayedTextHeightEmu } from '../../editor/shape-drawings.ts';
import type { TextboxStoryLayout } from '../textbox-story-layout.ts';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
  type DrawingProjection,
} from '../../store/package/drawing-projection.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const NS =
  `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" ` +
  `xmlns:wps="${WPS}" xmlns:wpg="${WPG}" xmlns:pic="${PIC}"`;

const PT = 12_700;
const INSETS = 'lIns="91440" tIns="45720" rIns="91440" bIns="45720"';
/** The top and bottom insets of {@link INSETS} (45720 EMU each), in points. */
const INSET_PT = 3.6;
/** The width of {@link SOLID_OUTLINE} (`a:ln w="9525"`), in points. */
const OUTLINE_PT = 0.75;
/** What a fitted box adds to its text: both vertical insets and the outline, half on each edge. */
const BOX_CHROME_PT = INSET_PT + INSET_PT + OUTLINE_PT;
const FIT = `<wps:bodyPr wrap="square" ${INSETS}><a:spAutoFit/></wps:bodyPr>`;
const NO_FIT = `<wps:bodyPr wrap="square" ${INSETS}><a:noAutofit/></wps:bodyPr>`;

const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** A filled rectangle member with no text, from `y` to `y + cy` points. */
const block = (y: number, cy: number) =>
  '<wps:wsp><wps:cNvPr id="2" name="B"/><wps:cNvSpPr/><wps:spPr>' +
  `<a:xfrm><a:off x="0" y="${y * PT}"/><a:ext cx="${80 * PT}" cy="${cy * PT}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
  '<a:solidFill><a:srgbClr val="808080"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp>';

/** A text box member with a black outline, at x 100pt, from `y` to `y + cy` points. */
const textbox = (y: number, cy: number, lines: number, bodyPr = FIT, id = 3, prst = 'rect') =>
  `<wps:wsp><wps:cNvPr id="${id}" name="T${id}"/><wps:cNvSpPr txBox="1"/><wps:spPr>` +
  `<a:xfrm><a:off x="${100 * PT}" y="${y * PT}"/><a:ext cx="${200 * PT}" cy="${cy * PT}"/></a:xfrm>` +
  `<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>` +
  '<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${Array.from({ length: lines }, (_, i) => para(`line ${i}`)).join('')}` +
  `</w:txbxContent></wps:txbx>${bodyPr}</wps:wsp>`;

/** A group of `members`, `heightPt` tall, anchored at its paragraph with top-and-bottom wrap. */
function group(members: string, heightPt: number, wrap = '<wp:wrapTopAndBottom/>'): string {
  const cx = 300 * PT;
  const cy = heightPt * PT;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0"' +
    ' relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset>' +
    '</wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset>' +
    `</wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `${wrap}<wp:docPr id="1" name="G"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic><a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/>` +
    `<a:chOff x="0" y="0"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm></wpg:grpSpPr>` +
    `${members}</wpg:wgp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`
  );
}

const SOLID_OUTLINE = '<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>';

/** The group of {@link group}, laid out inline on its paragraph's first line. */
function inlineGroup(members: string, heightPt: number): string {
  return group(members, heightPt)
    .replace(
      /<wp:anchor [^>]*>.*?<wp:extent /,
      '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent '
    )
    .replace('<wp:wrapTopAndBottom/>', '')
    .replace('</wp:anchor>', '</wp:inline>');
}

/** A top-level text box, `heightPt` tall, anchored at its paragraph with top-and-bottom wrap. */
function shape(heightPt: number, lines: number, bodyPr = FIT, outline = SOLID_OUTLINE): string {
  const member = textbox(0, heightPt, lines, bodyPr)
    .replace(/<wps:cNvPr [^>]*\/>/, '')
    .replace(`<a:off x="${100 * PT}"`, '<a:off x="0"')
    .replace(SOLID_OUTLINE, outline);
  return group('', heightPt).replace(
    /<a:graphic>.*<\/a:graphic>/,
    `<a:graphic><a:graphicData uri="${WPS}">${member}</a:graphicData></a:graphic>`
  );
}

function documentPart(run: string, next: string): OoxmlPart {
  return bodyPart(`<w:p>${run}<w:r><w:t>Anchor</w:t></w:r></w:p>${para(next)}`);
}

function bodyPart(body: string): OoxmlPart {
  const doc = readOoxmlPart(
    `<w:document ${NS}><w:body>${body}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!doc.ok) throw new Error(doc.reason);
  return doc.part;
}

/** The projection of the one drawing in `run`. */
function projectionOf(run: string): DrawingProjection {
  const [projection] = indexInlineDrawingProjectionsInPart(documentPart(run, 'Next')).values();
  if (!projection) throw new Error('no drawing');
  return projection;
}

function layoutBody(run: string, next = 'Next'): SemanticLayout {
  return layoutPart(documentPart(run, next));
}

function layoutPart(part: OoxmlPart): SemanticLayout {
  return layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    producer: 'test',
    inlineDrawingLayout: drawingContext(part),
  });
}

function drawingContext(part: OoxmlPart): InlineDrawingLayoutContext {
  const atomProjections = indexInlineDrawingProjectionsInPart(part);
  return {
    ownerPartName: part.name,
    projectionForAtom: (atomId) => atomProjections.get(atomId) ?? null,
    project: (node) =>
      atomProjections.get(node.id) ??
      projectDrawing(node, { ownerPartName: part.name, limits: DEFAULT_DRAWING_PROJECTION_LIMITS }),
    resourceOf: () =>
      Object.freeze({
        kind: 'unrenderable' as const,
        partName: null,
        mime: 'unknown' as const,
        reason: 'unsupported-format' as const,
      }),
  };
}

/** The drawing record, the top of each body line by its text, and every line's box. */
function laidOut(
  run: string,
  next?: string
): {
  readonly drawing: AnchoredDrawingRecord;
  readonly lineTop: (text: string) => number;
  readonly lines: readonly { readonly text: string; readonly top: number; readonly x: number }[];
} {
  const page = layoutBody(run, next).pages[0]!;
  const drawing = page.anchoredDrawings?.[0];
  if (!drawing) throw new Error('no anchored drawing');
  const lines = paragraphFragmentsOfBlocks(page.fragments, true).flatMap((fragment) =>
    fragment.lines.map((line) => ({
      text: line.spans.map((span) => span.text).join(''),
      top: line.box.y,
      x: line.box.x + (line.spans[0]?.box.x ?? 0),
    }))
  );
  return {
    drawing,
    lines,
    lineTop: (text) => {
      const line = lines.find((candidate) => candidate.text === text);
      if (!line) throw new Error(`no line ${text}`);
      return line.top;
    },
  };
}

/** The height the member's text gives its box: the text, both insets, and the 0.75pt outline. */
function fittedHeight(drawing: AnchoredDrawingRecord, index = 0): number {
  const story = drawing.groupTextboxStories![index]!.story;
  return story.flowHeight + BOX_CHROME_PT;
}

describe('a group whose text box member fits its text', () => {
  test('shrinks to its members, and the text below wraps under the fitted group', () => {
    const { drawing, lineTop } = laidOut(group(block(0, 20) + textbox(0, 100, 2), 100));
    const fitted = fittedHeight(drawing);
    expect(fitted).toBeLessThan(100);
    expect(drawing.groupTextboxStories![0]!.box.height).toBeCloseTo(fitted, 2);
    expect(drawing.height).toBeCloseTo(fitted, 2);
    expect(lineTop('Anchor')).toBeCloseTo(drawing.y + drawing.height, 2);
    // Two story lines, nothing clipped.
    expect(drawing.groupTextboxStories![0]!.story.fragments.length).toBe(2);
  });

  test('keeps the bottom of a taller member that does not fit its text', () => {
    const { drawing, lineTop } = laidOut(group(block(0, 80) + textbox(0, 100, 1), 100));
    expect(fittedHeight(drawing)).toBeLessThan(80);
    expect(drawing.height).toBeCloseTo(80, 2);
    expect(lineTop('Anchor')).toBeCloseTo(drawing.y + 80, 2);
  });

  test('grows past its extent when the text needs more height', () => {
    const { drawing, lineTop } = laidOut(group(block(0, 20) + textbox(0, 30, 8), 30));
    const fitted = fittedHeight(drawing);
    expect(fitted).toBeGreaterThan(30);
    expect(drawing.height).toBeCloseTo(fitted, 2);
    expect(lineTop('Anchor')).toBeCloseTo(drawing.y + fitted, 2);
  });

  test('follows the lowest of several fitted members, each at its own height', () => {
    const { drawing } = laidOut(
      group(block(0, 20) + textbox(0, 60, 1) + textbox(70, 60, 2, FIT, 4), 130)
    );
    const second = drawing.groupTextboxStories![1]!;
    expect(second.box.y).toBeCloseTo(70, 2);
    expect(second.box.height).toBeCloseTo(fittedHeight(drawing, 1), 2);
    expect(drawing.height).toBeCloseTo(70 + fittedHeight(drawing, 1), 2);
  });

  test('keeps its extent when the member does not fit its text', () => {
    const { drawing, lineTop } = laidOut(group(block(0, 20) + textbox(0, 100, 2, NO_FIT), 100));
    expect(drawing.height).toBe(100);
    expect(drawing.groupTextboxStories![0]!.box.height).toBe(100);
    expect(lineTop('Anchor')).toBeCloseTo(drawing.y + 100, 2);
  });

  test('still fits beside a flipped member, which keeps its box', () => {
    const flipped = block(0, 80).replace('<a:xfrm>', '<a:xfrm flipV="1">');
    const { drawing } = laidOut(group(flipped + textbox(0, 100, 1), 100));
    expect(fittedHeight(drawing)).toBeLessThan(80);
    expect(drawing.height).toBeCloseTo(80, 2);
  });

  test('keeps the space its extent leaves below its members', () => {
    // The members end at 90pt in a 100pt extent: the fitted group keeps the 10pt below them.
    const { drawing } = laidOut(group(block(0, 20) + textbox(0, 90, 1), 100));
    expect(drawing.height).toBeCloseTo(fittedHeight(drawing) + 10, 2);
  });

  test('keeps its extent in a flipped group', () => {
    const flipped = group(block(0, 20) + textbox(0, 100, 1), 100).replace(
      '<wpg:grpSpPr><a:xfrm>',
      '<wpg:grpSpPr><a:xfrm flipV="1">'
    );
    expect(laidOut(flipped).drawing.height).toBe(100);
  });

  test('keeps its extent in a turned group', () => {
    const turned = group(block(0, 20) + textbox(0, 100, 1), 100).replace(
      '<wpg:grpSpPr><a:xfrm>',
      '<wpg:grpSpPr><a:xfrm rot="5400000">'
    );
    expect(laidOut(turned).drawing.height).toBe(100);
  });

  test('keeps its extent when no member changes size', () => {
    // The member's text needs exactly its box, and the block ends above the extent.
    const exact = laidOut(group(block(0, 20) + textbox(0, 100, 1), 100)).drawing;
    const heightEmu = Math.round(fittedHeight(exact) * PT);
    const member = textbox(0, 50, 1).replace(`cy="${50 * PT}"`, `cy="${heightEmu}"`);
    const { drawing } = laidOut(group(block(0, 10) + member, 100));
    expect(drawing.groupTextboxStories![0]!.box.height).toBeCloseTo(heightEmu / PT, 6);
    expect(drawing.height).toBe(100);
  });

  test('counts a vertical text member that does not fit by its own box', () => {
    // A 40pt member with vertical text lays its story out in a box with its sides swapped,
    // which reaches below the member; the group still ends at the member's own bottom.
    const vertical = textbox(0, 40, 1, `<wps:bodyPr vert="vert" ${INSETS}/>`, 4)
      .replace(`<a:off x="${100 * PT}"`, '<a:off x="0"')
      .replace(`cx="${200 * PT}"`, `cx="${90 * PT}"`);
    const fitted = textbox(0, 100, 1)
      .replace(`<a:off x="${100 * PT}"`, `<a:off x="${150 * PT}"`)
      .replace(`cx="${200 * PT}"`, `cx="${150 * PT}"`);
    const { drawing } = laidOut(group(vertical + fitted, 100));
    expect(fittedHeight(drawing, 1)).toBeLessThan(40);
    expect(drawing.height).toBeCloseTo(40, 2);
  });

  test('keeps the authored box of a member that is not a rectangle', () => {
    const { drawing } = laidOut(group(block(0, 20) + textbox(0, 100, 1, FIT, 3, 'roundRect'), 100));
    expect(drawing.height).toBe(100);
    expect(drawing.groupTextboxStories![0]!.box.height).toBe(100);
  });

  test('anchors the text of a fitted member at the top of its fitted box', () => {
    const centered = FIT.replace('wrap="square"', 'wrap="square" anchor="ctr"');
    const { drawing } = laidOut(group(block(0, 20) + textbox(0, 100, 1, centered), 100));
    expect(drawing.groupTextboxStories![0]!.story.contentOffset.y).toBeCloseTo(
      INSET_PT + OUTLINE_PT / 2,
      6
    );
  });

  test('wraps square text beside the fitted group, then under it', () => {
    const square = '<wp:wrapSquare wrapText="bothSides"/>';
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const { drawing, lines } = laidOut(group(block(0, 20) + textbox(0, 100, 1), 100, square), long);
    expect(drawing.height).toBeCloseTo(fittedHeight(drawing), 2);
    const beside = lines.filter((line) => line.x > 250);
    const under = lines.filter((line) => line.x < 1 && line.text.startsWith('word'));
    expect(beside.length).toBeGreaterThan(0);
    // The first full-width line starts under the fitted group, above its authored bottom.
    expect(under[0]!.top).toBeGreaterThanOrEqual(drawing.y + drawing.height - 0.01);
    expect(under[0]!.top).toBeLessThan(drawing.y + 100);
  });

  test('gives an inline group the fitted height on its line', () => {
    const page = layoutBody(inlineGroup(block(0, 20) + textbox(0, 100, 1), 100)).pages[0]!;
    const line = paragraphFragmentsOfBlocks(page.fragments, true)[0]!.lines[0]!;
    const drawing = line.drawings![0]!;
    const story = drawing.groupTextboxStories![0]!.story;
    expect(drawing.height).toBeCloseTo(story.flowHeight + BOX_CHROME_PT, 2);
    // The line holds the fitted group and no more than one text line's height below it.
    expect(line.box.height).toBeGreaterThanOrEqual(drawing.height);
    expect(line.box.height).toBeLessThan(drawing.height + 14);
  });

  test('keeps a picture clip ring in place when the group fits', () => {
    const projection = projectionOf(group(block(0, 20) + textbox(0, 100, 1), 100));
    // A ring over the top fifth of the saved extent: the picture's 20pt.
    const ring = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 0.2 },
    ];
    const withRing = {
      ...projection,
      groupPicture: { clipUnit: ring } as unknown as DrawingProjection['groupPicture'],
    };
    const fitted = fitGroupTextboxes(withRing, () => ({ extentHeight: 40 }) as TextboxStoryLayout);
    const cy = fitted.extentEmu.cy;
    expect(cy).toBe(40 * PT);
    const ys = fitted.groupPicture!.clipUnit!.map((point) => (point.y * cy) / PT);
    expect(ys).toEqual([0, 0, expect.closeTo(20, 6)]);
  });

  test('paints the fitted member outline at its fitted box', () => {
    const { drawing } = laidOut(group(block(0, 20) + textbox(0, 100, 2), 100));
    const vector = drawing.vectorShape!;
    expect(vector.extentEmu.cy).toBe(Math.round(drawing.height * PT));
    const outline = vector.components.find((component) => component.strokeHex === '000000')!;
    const ys = outline.subpathsEmu.flat().map((point) => point.y);
    expect(Math.max(...ys) / PT).toBeCloseTo(fittedHeight(drawing), 2);
    // The member with no text keeps its box.
    const filled = vector.components.find((component) => component.fillHex === '808080')!;
    expect(Math.max(...filled.subpathsEmu.flat().map((point) => point.y)) / PT).toBeCloseTo(20, 2);
  });
});

describe('a fitted group in other stories and structures', () => {
  test('fits in a header story, and paints the member at its fitted box', () => {
    const doc = readOoxmlPart(
      `<w:hdr ${NS}><w:p>${group(block(0, 20) + textbox(0, 100, 1), 100)}` +
        `<w:r><w:t>Anchor</w:t></w:r></w:p>${para('Next')}</w:hdr>`,
      { name: '/word/header1.xml', contentType: 'app/xml' }
    );
    if (!doc.ok) throw new Error(doc.reason);
    const header = layoutHeaderFooterStory(
      doc.part,
      468,
      createFixedMeasurer(6, 14),
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      drawingContext(doc.part)
    );
    const drawing = header.anchoredDrawings![0]!;
    const fitted = fittedHeight(drawing);
    expect(fitted).toBeLessThan(100);
    expect(drawing.height).toBeCloseTo(fitted, 2);
    const outline = drawing.vectorShape!.components.find(
      (component) => component.strokeHex === '000000'
    )!;
    expect(Math.max(...outline.subpathsEmu.flat().map((point) => point.y)) / PT).toBeCloseTo(
      fitted,
      2
    );
  });

  test('reports its fitted height to selection, also when no member paints', () => {
    const unpainted = textbox(0, 100, 1).replace(
      SOLID_OUTLINE,
      '<a:noFill/><a:ln><a:noFill/></a:ln>'
    );
    for (const run of [group(block(0, 20) + textbox(0, 100, 1), 100), group(unpainted, 100)]) {
      const { drawing } = laidOut(run);
      expect(drawing.height).toBeLessThan(100);
      expect(displayedTextHeightEmu(drawing, projectionOf(run))).toBe(
        Math.round(drawing.height * PT)
      );
    }
    expect(laidOut(group(unpainted, 100)).drawing.vectorShape).toBeFalsy();
    // A group that does not fit reports nothing, so selection keeps its saved extent.
    const fixed = group(block(0, 20) + textbox(0, 100, 1, NO_FIT), 100);
    expect(displayedTextHeightEmu(laidOut(fixed).drawing, projectionOf(fixed))).toBeNull();
  });

  test('fits a text box member of a nested group, and only that member stretches', () => {
    const nested =
      '<wpg:grpSp><wpg:cNvGrpSpPr/><wpg:grpSpPr>' +
      `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${300 * PT}" cy="${100 * PT}"/>` +
      `<a:chOff x="0" y="0"/><a:chExt cx="${300 * PT}" cy="${100 * PT}"/></a:xfrm></wpg:grpSpPr>` +
      `${textbox(0, 100, 2)}</wpg:grpSp>`;
    const { drawing, lineTop } = laidOut(group(block(0, 20) + nested, 100));
    const fitted = fittedHeight(drawing);
    expect(fitted).toBeLessThan(100);
    expect(drawing.height).toBeCloseTo(fitted, 2);
    expect(lineTop('Anchor')).toBeCloseTo(drawing.y + drawing.height, 2);
    const components = drawing.vectorShape!.components;
    const bottomOf = (hex: string) =>
      Math.max(
        ...components
          .find((component) => component.fillHex === hex || component.strokeHex === hex)!
          .subpathsEmu.flat()
          .map((point) => point.y)
      ) / PT;
    expect(bottomOf('000000')).toBeCloseTo(fitted, 2);
    expect(bottomOf('808080')).toBeCloseTo(20, 2);
  });

  test('stretches the fitted member, not a hidden or plain member drawn before it', () => {
    const hidden = block(0, 60)
      .replace('name="B"/>', 'name="H" hidden="1"/>')
      .replace('808080', 'FF0000');
    const { drawing } = laidOut(group(hidden + block(0, 20) + textbox(0, 100, 2), 100));
    const fitted = fittedHeight(drawing);
    expect(drawing.height).toBeCloseTo(fitted, 2);
    const components = drawing.vectorShape!.components;
    const outline = components.find((component) => component.strokeHex === '000000')!;
    expect(Math.max(...outline.subpathsEmu.flat().map((point) => point.y)) / PT).toBeCloseTo(
      fitted,
      2
    );
    const plain = components.find((component) => component.fillHex === '808080')!;
    expect(Math.max(...plain.subpathsEmu.flat().map((point) => point.y)) / PT).toBeCloseTo(20, 2);
  });
});

describe('a fitted drawing anchored in a table cell', () => {
  /** The anchored drawing and the top of the paragraph after a one-cell table that holds it. */
  function inCell(run: string): {
    readonly drawing: AnchoredDrawingRecord;
    readonly after: number;
  } {
    const cell =
      '<w:tc><w:tcPr><w:tcW w:w="8000" w:type="dxa"/></w:tcPr>' +
      `<w:p>${run}<w:r><w:t>Anchor</w:t></w:r></w:p></w:tc>`;
    const page = layoutPart(
      bodyPart(
        '<w:tbl><w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid>' +
          `<w:tr>${cell}</w:tr></w:tbl>${para('After')}`
      )
    ).pages[0]!;
    const after = paragraphFragmentsOfBlocks(page.fragments, true)
      .flatMap((fragment) => fragment.lines)
      .find((line) => line.spans.map((span) => span.text).join('') === 'After');
    if (!after) throw new Error('no line After');
    return { drawing: page.anchoredDrawings![0]!, after: after.box.y };
  }
  const square = '<wp:wrapSquare wrapText="bothSides"/>';

  test('grows the cell only to the fitted bottom of a group', () => {
    const { drawing, after } = inCell(group(block(0, 20) + textbox(0, 100, 1), 100, square));
    expect(drawing.height).toBeLessThan(100);
    expect(after).toBeCloseTo(drawing.y + drawing.height, 2);
  });

  test('grows the cell only to the fitted bottom of a top-level text box', () => {
    const fitted = shape(100, 1).replace('<wp:wrapTopAndBottom/>', square);
    const { drawing, after } = inCell(fitted);
    expect(drawing.height).toBeLessThan(100);
    expect(after).toBeCloseTo(drawing.y + drawing.height, 2);
  });

  test('grows the cell to the extent of a group that does not fit its text', () => {
    const { drawing, after } = inCell(
      group(block(0, 20) + textbox(0, 100, 1, NO_FIT), 100, square)
    );
    expect(drawing.height).toBe(100);
    expect(after).toBeCloseTo(drawing.y + 100, 2);
  });
});

describe('a fitted drawing and a clearing break in its own paragraph', () => {
  test('clears the fitted height of a box or group placed from the paragraph top', () => {
    const square = '<wp:wrapSquare wrapText="bothSides"/>';
    for (const run of [
      shape(100, 1).replace('<wp:wrapTopAndBottom/>', square),
      group(block(0, 20) + textbox(0, 100, 1), 100, square),
    ]) {
      const part = documentPart(run, 'Next');
      const paragraph = part.root.children
        .flatMap((child) => ('children' in child ? child.children : []))
        .find((child) => child.kind === 'paragraph');
      if (!paragraph) throw new Error('no paragraph');
      const own = (layoutTextboxStory?: () => TextboxStoryLayout) =>
        ownParagraphFramedClearZones({
          paragraph,
          paragraphId: paragraph.id,
          drawingLayout: drawingContext(part),
          contentLeft: 0,
          contentRight: 468,
          paragraphTop: 0,
          displayMode: 'proposed',
          ...(layoutTextboxStory ? { layoutTextboxStory } : {}),
        })[0]!.verticalBand.height;
      expect(own()).toBeCloseTo(100, 2);
      expect(own(() => ({ extentHeight: 40 }) as TextboxStoryLayout)).toBeCloseTo(40, 2);
    }
  });
});

describe('a top-level text box that fits its text', () => {
  test('wraps top-and-bottom text under its fitted box, shrunk or grown', () => {
    for (const [height, lines] of [
      [100, 1],
      [20, 8],
    ] as const) {
      const { drawing, lineTop } = laidOut(shape(height, lines));
      expect(drawing.height).toBeCloseTo(drawing.textboxStory!.flowHeight + BOX_CHROME_PT, 2);
      expect(lineTop('Anchor')).toBeCloseTo(drawing.y + drawing.height, 2);
    }
  });

  test('keeps its extent when it does not fit its text', () => {
    const { drawing, lineTop } = laidOut(shape(100, 1, NO_FIT));
    expect(drawing.height).toBe(100);
    expect(lineTop('Anchor')).toBeCloseTo(drawing.y + 100, 2);
  });
});

describe('a text box outline with no fill', () => {
  /** The outline width these tests use: 25400 EMU. */
  const WIDE_EMU = 25_400;
  const WIDE_PT = WIDE_EMU / PT;
  /** A painted outline `widthEmu` wide. */
  const solidOutline = (widthEmu: number) =>
    `<a:ln w="${widthEmu}"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>`;
  /** An outline with no fill; `attributes` replaces its width. */
  const unfilledOutline = (attributes = `w="${WIDE_EMU}"`) =>
    `<a:ln ${attributes}><a:noFill/></a:ln>`;
  const fittedBox = (outline: string) => laidOut(shape(100, 1, FIT, outline)).drawing;

  test('insets the text and fits the box by its width, as a painted outline does', () => {
    const painted = fittedBox(solidOutline(WIDE_EMU));
    const unpainted = fittedBox(unfilledOutline());
    const none = fittedBox('');
    expect(unpainted.height).toBeCloseTo(painted.height, 6);
    expect(unpainted.height).toBeCloseTo(none.height + WIDE_PT, 6);
    expect(unpainted.textboxStory!.contentOffset).toEqual(painted.textboxStory!.contentOffset);
    expect(unpainted.textboxStory!.contentOffset.y).toBeCloseTo(INSET_PT + WIDE_PT / 2, 6);
  });

  test('fits a group member whose outline has no fill by the outline width', () => {
    const member = textbox(0, 100, 1).replace(SOLID_OUTLINE, unfilledOutline());
    const { drawing } = laidOut(group(block(0, 20) + member, 100));
    const story = drawing.groupTextboxStories![0]!.story;
    expect(drawing.height).toBeCloseTo(story.flowHeight + INSET_PT + INSET_PT + WIDE_PT, 2);
  });

  test('changes the layout token of the story, so a cached layout is not reused', () => {
    const story = projectionOf(shape(100, 1, FIT, unfilledOutline())).textboxStory!;
    const { unpaintedStrokeWidthEmu, ...withoutWidth } = story;
    expect(unpaintedStrokeWidthEmu).toBe(WIDE_EMU);
    expect(textboxLayoutToken(story)).not.toBe(textboxLayoutToken(withoutWidth));
  });

  test.each([
    ['an inset outline', `w="${WIDE_EMU}" algn="in"`],
    ['an outline with no width', ''],
    ['a width out of range', 'w="99999999"'],
  ])('keeps the unmodeled zero inset for %s', (_name, attributes) => {
    const none = fittedBox('');
    const drawing = fittedBox(unfilledOutline(attributes));
    expect(drawing.height).toBeCloseTo(none.height, 6);
    expect(drawing.textboxStory!.contentOffset).toEqual(none.textboxStory!.contentOffset);
  });
});
