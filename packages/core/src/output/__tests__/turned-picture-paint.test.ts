// A turned picture (`a:xfrm/@rot`, `@flipH`, `@flipV`, CT_Transform2D, ECMA-376 Part 1,
// 20.1.7.6) paints its own extent (`wp:extent`, CT_PositiveSize2D, 20.4.2.7), turned about the
// centre, inside the frame that layout gives it. The transform stage carries the turn as a CSS
// matrix. The paint scale is CSS pixels per point, so the check runs at scales other than 1: a
// translation left in points moves the picture out of its frame, and the frame clips it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_DRAWING_PROJECTION_LIMITS,
  projectDrawing,
} from '../../store/package/drawing-projection.ts';
import { mockReadyImageResource } from '../../store/__tests__/drawing-ready-fixture.ts';
import {
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlDrawingNode,
  type OoxmlElement,
} from '../../store/package/ooxml-tree.ts';
import {
  buildInlineDrawingRecord,
  clipInlineDrawingRecordToRegion,
  emuToPoints,
  shiftInlineDrawingRecord,
  type AnchoredDrawingRecord,
  type InlineDrawingRecord,
} from '../../layout/drawing-layout.ts';
import { DEFAULT_DRAWING_PAINT_STRINGS, paintDrawingRecord } from '../semantic-paint-drawings.ts';
import {
  layOutTurnedFloat,
  type FloatOptions,
} from '../../layout/__tests__/turned-float-fixture.ts';

const READY_PNG = mockReadyImageResource({
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  pixelWidth: 200,
  pixelHeight: 400,
});
const SCALES = [4 / 3, 2] as const;

function paint(drawing: InlineDrawingRecord | AnchoredDrawingRecord, scale: number) {
  const registry = {
    urlForReady: () => 'blob:fake/picture',
    reconcile: () => {},
    revokeAll: () => {},
  };
  return paintDrawingRecord(
    document,
    { ...drawing, resource: READY_PNG } as typeof drawing,
    {
      scale,
      strings: DEFAULT_DRAWING_PAINT_STRINGS,
      imageUrlPort: { create: () => '', revoke() {} },
    },
    registry,
    Object.freeze({ x: 0, y: 0, width: 600, height: 800 })
  )!;
}

type Matrix = readonly [number, number, number, number, number, number];

/** The stage transform as a matrix about the stage's top-left corner. */
function stageMatrix(stage: HTMLElement, width: number, height: number): Matrix {
  const transform = stage.style.transform;
  if (!transform) return [1, 0, 0, 1, 0, 0];
  const matrix = /^matrix\(([^)]*)\)$/.exec(transform);
  if (matrix) {
    expect(stage.style.transformOrigin).toBe('0 0');
    return matrix[1]!.split(',').map(Number) as unknown as Matrix;
  }
  // A group picture: `rotate(Ndeg)` and an optional `scaleX(-1)` about the stage centre.
  const rotate = /rotate\(([-\d.e]+)deg\)/.exec(transform);
  const radians = ((rotate ? Number(rotate[1]) : 0) * Math.PI) / 180;
  const mirror = transform.includes('scaleX(-1)') ? -1 : 1;
  expect(stage.style.transformOrigin).toBe('50% 50%');
  const [a, b, c, d] = [
    Math.cos(radians) * mirror,
    Math.sin(radians) * mirror,
    -Math.sin(radians),
    Math.cos(radians),
  ];
  const cx = width / 2;
  const cy = height / 2;
  return [a, b, c, d, cx - a * cx - c * cy, cy - b * cx - d * cy];
}

const px = (value: string) => Number.parseFloat(value);

/** The bounds, in frame pixels, of the stage's picture after the stage transform. */
function paintedPicture(element: HTMLElement) {
  const frame = element.querySelector<HTMLElement>('.docx-drawing-image-frame')!;
  const stage = element.querySelector<HTMLElement>('.docx-drawing-transform-stage')!;
  const width = px(frame.style.width);
  const height = px(frame.style.height);
  const [a, b, c, d, e, f] = stageMatrix(stage, width, height);
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f] as const);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return {
    frame: { width, height },
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

/** The painted picture fills its frame: no part lies outside it, so no clip cuts it. */
function expectPictureFillsFrame(element: HTMLElement) {
  const picture = paintedPicture(element);
  expect(picture.left).toBeCloseTo(0, 3);
  expect(picture.top).toBeCloseTo(0, 3);
  expect(picture.right).toBeCloseTo(picture.frame.width, 3);
  expect(picture.bottom).toBeCloseTo(picture.frame.height, 3);
}

async function anchored(float: FloatOptions) {
  return (await layOutTurnedFloat({ mode: 15, float: { kind: 'picture', ...float } })).drawing;
}

describe('a turned floating picture paints inside its frame', () => {
  for (const scale of SCALES) {
    test(`a quarter turn at scale ${scale}`, async () => {
      const drawing = await anchored({});
      const element = paint(drawing, scale);
      const stage = element.querySelector<HTMLElement>('.docx-drawing-transform-stage')!;
      // The 108 by 360 pt extent turns into a 360 by 108 pt frame, and the stage turns it back.
      const [a, b, c, d, e, f] = stageMatrix(stage, 0, 0);
      expect(a).toBeCloseTo(0, 6);
      expect(d).toBeCloseTo(0, 6);
      expect(b).toBeCloseTo(108 / 360, 6);
      expect(c).toBeCloseTo(-360 / 108, 6);
      expect(e).toBeCloseTo(360 * scale, 3);
      expect(f).toBeCloseTo(0, 3);
      const picture = paintedPicture(element);
      expect(picture.frame.width).toBeCloseTo(360 * scale, 3);
      expect(picture.frame.height).toBeCloseTo(108 * scale, 3);
      expectPictureFillsFrame(element);
    });
  }

  test('a quarter turn with flips', async () => {
    for (const flips of [{ flipH: true }, { flipV: true }, { flipH: true, flipV: true }])
      expectPictureFillsFrame(paint(await anchored(flips), 4 / 3));
  });

  test('a turn short of a quarter turn', async () => {
    expectPictureFillsFrame(paint(await anchored({ rot: 1_800_000 }), 4 / 3));
  });

  test('a turned picture in a group', async () => {
    // A group member's frame is its unturned box, turned about its centre: in page pixels the
    // painted member covers the turned box, 140 to 500 pt across and 0 to 108 pt down.
    const scale = 4 / 3;
    const element = paint(await anchored({ kind: 'picture-group' }), scale);
    const frame = element.querySelector<HTMLElement>('.docx-drawing-image-frame')!;
    const picture = paintedPicture(element);
    const x = px(element.style.left || '0') + px(frame.style.left || '0');
    const y = px(element.style.top || '0') + px(frame.style.top || '0');
    expect(x + picture.left).toBeCloseTo(140 * scale, 3);
    expect(x + picture.right).toBeCloseTo(500 * scale, 3);
    expect(y + picture.top).toBeCloseTo(0, 3);
    expect(y + picture.bottom).toBeCloseTo(108 * scale, 3);
  });
});

function inlinePicture(
  rot: number,
  extras = '',
  srcRect = '',
  extent = { cx: 457_200, cy: 914_400 },
  keepsExtentRoom = false
): InlineDrawingRecord {
  const xml =
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    '<w:body><w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    `<wp:extent cx="${extent.cx}" cy="${extent.cy}"/>` +
    '<wp:docPr id="1" name="Picture 1"/><wp:cNvGraphicFramePr/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    `<pic:blipFill><a:blip r:embed="rId14"/><a:srcRect ${srcRect}/><a:stretch/></pic:blipFill>` +
    `<pic:spPr><a:xfrm rot="${rot}"${extras}><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>';
  const part = readOoxmlPart(xml, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!part.ok) throw new Error(part.reason);
  const stack: OoxmlElement[] = [part.part.root];
  let node: OoxmlDrawingNode | null = null;
  while (stack.length > 0 && !node) {
    const next = stack.shift()!;
    if (next.kind === 'drawing') node = next;
    else for (const child of next.children) if (child.kind !== 'textValue') stack.push(child);
  }
  const read = projectDrawing(node!, {
    ownerPartName: '/word/document.xml',
    limits: DEFAULT_DRAWING_PROJECTION_LIMITS,
  })!;
  const projection = keepsExtentRoom ? { ...read, turnLayout: 'extent' as const } : read;
  return buildInlineDrawingRecord({
    input: {
      drawingNodeId: projection.drawingNodeId,
      ownerPartName: '/word/document.xml',
      projection,
      resource: READY_PNG,
    },
    paragraphId: 'p1',
    start: 0,
    slotX: 0,
    y: 0,
    baseline: emuToPoints(projection.extentEmu.cy),
    contentLeft: 0,
    contentRight: 600,
    deferHorizontalClip: true,
  });
}

describe('a turned inline picture paints inside its frame', () => {
  for (const scale of SCALES) {
    test(`a quarter turn at scale ${scale}`, () => {
      expectPictureFillsFrame(paint(inlinePicture(5_400_000), scale));
    });
  }

  test('flips and a crop', () => {
    expectPictureFillsFrame(paint(inlinePicture(5_400_000, ' flipH="1" flipV="1"'), 4 / 3));
    expectPictureFillsFrame(
      paint(inlinePicture(16_200_000, '', 'l="10000" t="20000" r="5000" b="0"'), 4 / 3)
    );
  });

  // Layout marks the picture so where the compatibility mode keeps its extent on the line.
  test('a quarter turn that keeps the room of its extent', () => {
    const size = { cx: 914_400, cy: 457_200 };
    const drawing = inlinePicture(5_400_000, '', '', size, true);
    const { contentBounds } = drawing.geometry;
    expect([drawing.width, drawing.height]).toEqual([72, 36]);
    expect([contentBounds.width, contentBounds.height]).toEqual([36, 72]);
    expect(contentBounds.x + 18).toBeCloseTo(drawing.x + 36, 6);
    expect(contentBounds.y + 36).toBeCloseTo(drawing.y + 18, 6);
    const moved = clipInlineDrawingRecordToRegion(
      shiftInlineDrawingRecord(drawing, 100, 100),
      Object.freeze({ x: 0, y: 0, width: 600, height: 800 })
    );
    for (const scale of SCALES) expectPictureFillsFrame(paint(moved, scale));
  });

  // `wp:extent` is the size before the turn, so the turned picture reaches past it on each side.
  for (const degrees of [30, 60, 120, 150, 210, 240, 330]) {
    test(`keeps its shape at ${degrees} degrees`, () => {
      const scale = 4 / 3;
      const size = { cx: 914_400, cy: 457_200 };
      const drawing = inlinePicture(degrees * 60_000, '', '', size);
      const radians = (degrees * Math.PI) / 180;
      const [cos, sin] = [Math.abs(Math.cos(radians)), Math.abs(Math.sin(radians))];
      const { contentBounds } = drawing.geometry;
      expect(contentBounds.width).toBeCloseTo(72 * cos + 36 * sin, 6);
      expect(contentBounds.height).toBeCloseTo(72 * sin + 36 * cos, 6);
      expect(contentBounds.x + contentBounds.width / 2).toBeCloseTo(
        drawing.x + drawing.width / 2,
        6
      );
      expect(contentBounds.y + contentBounds.height / 2).toBeCloseTo(
        drawing.y + drawing.height / 2,
        6
      );
      // Nearer a quarter turn, the line gives the picture its turned box.
      const turned = sin > cos;
      expect([drawing.width, drawing.height]).toEqual(turned ? [36, 72] : [72, 36]);
      // The corners stay square and the sides keep their lengths: nothing squeezes the picture.
      const [a, b, , d] = drawing.geometry.imageTransformCorners!;
      const side = (from: typeof a, to: typeof a) => [to!.x - from!.x, to!.y - from!.y] as const;
      const [ux, uy] = side(a, b);
      const [vx, vy] = side(a, d);
      expect(Math.hypot(ux, uy)).toBeCloseTo(72, 6);
      expect(Math.hypot(vx, vy)).toBeCloseTo(36, 6);
      expect(ux * vx + uy * vy).toBeCloseTo(0, 6);
      // Moving and clipping the record keeps the picture on its extent centre.
      const moved = clipInlineDrawingRecordToRegion(
        shiftInlineDrawingRecord(drawing, 100, 100),
        Object.freeze({ x: 0, y: 0, width: 600, height: 800 })
      );
      expect(moved.geometry.contentBounds.x).toBeCloseTo(contentBounds.x + 100, 6);
      expect(moved.geometry.contentBounds.y).toBeCloseTo(contentBounds.y + 100, 6);
      expect(moved.paintBounds.width).toBeCloseTo(contentBounds.width, 6);
      const painted = paintedPicture(paint(moved, scale));
      expect(painted.frame.width).toBeCloseTo(contentBounds.width * scale, 3);
      expectPictureFillsFrame(paint(moved, scale));
    });
  }
});
