// `w:keepNext` (CT_OnOff, ECMA-376 Part 1, 17.3.1.15) prices the line that holds a floating
// object (`wp:anchor`, CT_Anchor, 20.4.2.3) that wraps text (`wp:wrapSquare`, CT_WrapSquare,
// 20.4.2.17) by the room the object needs below the line top. A turned object (`a:xfrm/@rot`,
// CT_Transform2D, 20.1.7.6) that lays out by its turned box needs the room of that box: it keeps
// the extent centre, so below an extent at offset 0 (`wp:posOffset`, 20.4.2.12) it ends half the
// extent height and half the turned height down.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  indexInlineDrawingProjectionsInPart,
  projectDrawing,
  type DrawingProjection,
} from '../../store/package/drawing-projection.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { linesWithOwnAnchorNeeds } from '../paragraph-own-anchors.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OWNER = '/word/document.xml';
const EMU = 12_700;

const AT_OFFSET_0 = '<wp:posOffset>0</wp:posOffset>';

/** A paragraph with a 200 pt wide, 40 pt high picture turned 90 degrees, at `vertical`. */
function paragraphPart(vertical: string): OoxmlPart {
  const cx = 200 * EMU;
  const cy = 40 * EMU;
  const xmlns = `xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}"`;
  const result = readOoxmlPart(
    `<w:document ${xmlns}><w:body><w:p><w:r><w:drawing>` +
      '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" locked="0" ' +
      'allowOverlap="1" layoutInCell="1" relativeHeight="1"><wp:simplePos x="0" y="0"/>' +
      '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
      `<wp:positionV relativeFrom="paragraph">${vertical}</wp:positionV>` +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:wrapSquare wrapText="bothSides"/>` +
      '<wp:docPr id="1" name="picture"/>' +
      `<a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
      '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      `<pic:spPr><a:xfrm rot="5400000"><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>' +
      '<w:r><w:t>text</w:t></w:r></w:p></w:body></w:document>',
    {
      name: OWNER,
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function needOfFirstLine(
  mark: (projection: DrawingProjection) => DrawingProjection,
  vertical = AT_OFFSET_0
): number {
  const part = paragraphPart(vertical);
  const projections = indexInlineDrawingProjectionsInPart(part);
  const drawingLayout = {
    ownerPartName: OWNER,
    projectionForAtom: (id: string) => {
      const projection = projections.get(id);
      return projection ? mark(projection) : null;
    },
    project: (node: Parameters<InlineDrawingLayoutContext['project']>[0]) =>
      projectDrawing(node, { ownerPartName: OWNER, limits: DEFAULT_DRAWING_PROJECTION_LIMITS }),
  } as unknown as InlineDrawingLayoutContext;
  const paragraph = (part.root.children[0] as { children: readonly OoxmlPart['root'][] })
    .children[0]!;
  const lines = linesWithOwnAnchorNeeds(paragraph, [{ start: 0, end: 5, height: 14 }], {
    drawingLayout,
    displayMode: 'markup',
    revisionAuthorFilter: undefined,
    layoutTextboxStory: undefined,
    modern: () => true,
    opening: () => 0,
  });
  return lines[0]!.height;
}

test('a turned float prices its line by its turned box', () => {
  const turned = needOfFirstLine((projection) => ({
    ...projection,
    turnLayout: 'turned',
    layoutTurn: { rotationDegrees: 90, flipH: false, flipV: false },
  }));
  // The turned box is 200 pt high about the 40 pt extent's centre: it ends 120 pt down.
  expect(turned).toBeCloseTo(120, 6);
});

test('a float that keeps its extent prices its line by the extent', () => {
  expect(needOfFirstLine((projection) => ({ ...projection, turnLayout: 'extent' }))).toBeCloseTo(
    40,
    6
  );
  expect(needOfFirstLine((projection) => projection)).toBeCloseTo(40, 6);
});

test('an aligned turned float prices its line by the turned box height', () => {
  // `wp:align` (20.4.2.2) aligns the turned box itself, so the box ends 200 pt below its top.
  const turned = needOfFirstLine(
    (projection) => ({
      ...projection,
      turnLayout: 'turned',
      layoutTurn: { rotationDegrees: 90, flipH: false, flipV: false },
    }),
    '<wp:align>top</wp:align>'
  );
  expect(turned).toBeCloseTo(200, 6);
});
