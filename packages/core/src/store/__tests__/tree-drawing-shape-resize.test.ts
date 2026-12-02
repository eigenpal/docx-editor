// A resize of a DrawingML shape, line, group, or text box writes every place that stores its size:
// `wp:extent` (ECMA-376 Part 1, 20.4.2.7), the shape's or group's own `a:xfrm/a:ext` (20.1.7.6,
// 20.1.7.5, 20.1.7.3), and the VML copy in `mc:Fallback` (Part 3, 7.7) when that copy gives a
// `width` and a `height`. A group keeps `a:chOff` and `a:chExt` (20.1.7.2, 20.1.7.1), so its
// members scale with it. A turned shape refuses the resize.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, validateOoxmlPart, type OoxmlNode, type OoxmlPart } from '../index.ts';
import type { OoxmlElement } from '../package/ooxml-tree.ts';
import { serializeOoxmlPart } from '../package/ooxml-serialize.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const V = 'urn:schemas-microsoft-com:vml';
const O = 'urn:schemas-microsoft-com:office:office';

const metadata = {
  name: '/word/document.xml',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
};

const xfrm = (cx: number, cy: number, attributes = '') =>
  `<a:xfrm${attributes}><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const wsp = (geometry: string, cx: number, cy: number, attributes = '', body = '<wps:bodyPr/>') =>
  `<wps:wsp><wps:cNvSpPr/><wps:spPr>${xfrm(cx, cy, attributes)}` +
  `<a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom></wps:spPr>${body}</wps:wsp>`;
const shapeData = (inner: string) => `<a:graphicData uri="${WPS}">${inner}</a:graphicData>`;
const groupData = (cx: number, cy: number) =>
  `<a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm>` +
  `<a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/>` +
  `<a:chOff x="0" y="0"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm></wpg:grpSpPr>` +
  wsp('ellipse', cx / 2, cy) +
  wsp('triangle', cx / 2, cy).replace('<a:off x="0" y="0"/>', `<a:off x="${cx / 2}" y="0"/>`) +
  '</wpg:wgp></a:graphicData>';
const TEXTBOX_BODY =
  '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Inside</w:t></w:r></w:p></w:txbxContent></wps:txbx>' +
  '<wps:bodyPr/>';

function anchored(data: string, cx: number, cy: number) {
  return (
    '<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:wrapSquare wrapText="bothSides"/>` +
    '<wp:docPr id="7" name="Shape"/><wp:cNvGraphicFramePr/>' +
    `<a:graphic>${data}</a:graphic></wp:anchor></w:drawing>`
  );
}

/** A drawing in `mc:AlternateContent`, with `fallback` as its VML copy. */
const alternate = (drawing: string, fallback: string) =>
  `<mc:AlternateContent><mc:Choice Requires="wps">${drawing}</mc:Choice>` +
  `<mc:Fallback><w:pict>${fallback}</w:pict></mc:Fallback></mc:AlternateContent>`;

function documentWith(run: string): OoxmlPart {
  const xml =
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}" ` +
    `xmlns:wpg="${WPG}" xmlns:mc="${MC}" xmlns:v="${V}" xmlns:o="${O}">` +
    `<w:body><w:p><w:r>${run}</w:r><w:r><w:t>Text</w:t></w:r></w:p></w:body></w:document>`;
  const result = readOoxmlPart(xml, metadata);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function find(node: OoxmlNode, match: (node: OoxmlElement) => boolean): OoxmlElement | null {
  if (node.kind === 'textValue') return null;
  if (match(node)) return node;
  for (const child of node.children) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}

/** The id an editor addresses: the `mc:AlternateContent` when there is one, else the drawing. */
const targetOf = (part: OoxmlPart) =>
  (find(part.root, (node) => node.localName === 'AlternateContent') ??
    find(part.root, (node) => node.localName === 'drawing'))!.id;

function resized(part: OoxmlPart, cx: number, cy: number): string {
  const result = applyTreeOp(part, {
    op: 'resizeDrawing',
    drawingNodeId: targetOf(part),
    extentEmu: { cx, cy },
  });
  if (!result.ok) throw new Error(result.reason);
  expect(validateOoxmlPart(result.part).ok).toBe(true);
  return serializeOoxmlPart(result.part);
}

function refusal(part: OoxmlPart, cx: number, cy: number): string | null {
  const result = applyTreeOp(part, {
    op: 'resizeDrawing',
    drawingNodeId: targetOf(part),
    extentEmu: { cx, cy },
  });
  return result.ok ? null : result.reason;
}

const EMU = 12700;

describe('a shape resize', () => {
  test('writes the new size to the extent and to the shape geometry', () => {
    const part = documentWith(anchored(shapeData(wsp('rect', 1270000, 635000)), 1270000, 635000));
    const xml = resized(part, 2540000, 952500);
    expect(xml).toContain('<wp:extent cx="2540000" cy="952500"/>');
    expect(xml).toContain('<a:ext cx="2540000" cy="952500"/>');
    expect(xml).not.toContain('cx="1270000"');
  });

  test('writes an inline shape too', () => {
    const inline =
      '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${100 * EMU}" cy="${50 * EMU}"/><wp:docPr id="8" name="Inline"/>` +
      `<wp:cNvGraphicFramePr/><a:graphic>${shapeData(wsp('ellipse', 100 * EMU, 50 * EMU))}` +
      '</a:graphic></wp:inline></w:drawing>';
    const xml = resized(documentWith(inline), 40 * EMU, 20 * EMU);
    expect(xml).toContain(`<wp:extent cx="${40 * EMU}" cy="${20 * EMU}"/>`);
    expect(xml).toContain(`<a:ext cx="${40 * EMU}" cy="${20 * EMU}"/>`);
  });

  test('keeps a group child extents, so its members scale with it', () => {
    const part = documentWith(anchored(groupData(2032000, 1016000), 2032000, 1016000));
    const xml = resized(part, 4064000, 1016000);
    expect(xml).toContain('<wp:extent cx="4064000" cy="1016000"/>');
    // The group's own extent changes; the child frame and the members stay.
    expect(xml).toContain('<a:ext cx="4064000" cy="1016000"/><a:chOff x="0" y="0"/>');
    expect(xml).toContain('<a:chExt cx="2032000" cy="1016000"/>');
    expect(xml.match(/<a:ext cx="1016000" cy="1016000"\/>/g)).toHaveLength(2);
  });

  test('resizes the VML fallback copy in step, keeping its other style entries', () => {
    const fallback =
      '<v:rect id="Shape 1" o:spid="_x0000_s1026" style="position:absolute;margin-left:0;' +
      'margin-top:0;width:100pt;height:50pt;z-index:1" fillcolor="#4472c4"/>';
    const drawing = anchored(shapeData(wsp('rect', 100 * EMU, 50 * EMU)), 100 * EMU, 50 * EMU);
    const xml = resized(documentWith(alternate(drawing, fallback)), 200 * EMU, 75 * EMU);
    expect(xml).toContain(`<wp:extent cx="${200 * EMU}" cy="${75 * EMU}"/>`);
    expect(xml).toContain(`<a:ext cx="${200 * EMU}" cy="${75 * EMU}"/>`);
    expect(xml).toContain(
      'style="position:absolute;margin-left:0;margin-top:0;width:200pt;height:75pt;z-index:1"'
    );
    expect(xml).toContain('fillcolor="#4472c4"');
  });

  test('leaves a fallback copy without a style size as it is', () => {
    const fallback = '<v:line id="Line 1" from="0,0" to="100pt,0" strokecolor="#000000"/>';
    const drawing = anchored(shapeData(wsp('line', 100 * EMU, 0)), 100 * EMU, 0);
    const xml = resized(documentWith(alternate(drawing, fallback)), 150 * EMU, 0);
    expect(xml).toContain(`<wp:extent cx="${150 * EMU}" cy="0"/>`);
    expect(xml).toContain('<v:line from="0,0" id="Line 1" strokecolor="#000000" to="100pt,0"/>');
  });

  test('keeps the flat axis of a line at 0, and refuses 0 on any other axis', () => {
    const line = documentWith(anchored(shapeData(wsp('line', 100 * EMU, 0)), 100 * EMU, 0));
    expect(refusal(line, 150 * EMU, 0)).toBeNull();
    expect(refusal(line, 0, 0)).toBe('invalid-drawing-value');
    // A flat axis takes no other size: the line keeps its direction.
    expect(refusal(line, 150 * EMU, 20 * EMU)).toBe('invalid-drawing-value');
    const upright = documentWith(anchored(shapeData(wsp('line', 0, 100 * EMU)), 0, 100 * EMU));
    expect(refusal(upright, 0, 150 * EMU)).toBeNull();
    expect(refusal(upright, 10 * EMU, 150 * EMU)).toBe('invalid-drawing-value');
    const rect = documentWith(
      anchored(shapeData(wsp('rect', 100 * EMU, 50 * EMU)), 100 * EMU, 50 * EMU)
    );
    expect(refusal(rect, 100 * EMU, 0)).toBe('invalid-drawing-value');
    expect(refusal(rect, -1, 50 * EMU)).toBe('invalid-drawing-value');
  });

  test('refuses a turned shape, and a shape that a resize lock holds', () => {
    const turned = documentWith(
      anchored(shapeData(wsp('rect', 100 * EMU, 50 * EMU, ' rot="1800000"')), 100 * EMU, 50 * EMU)
    );
    expect(refusal(turned, 200 * EMU, 50 * EMU)).toBe('unsupported-property');
    // A full turn is no turn.
    const fullTurn = documentWith(
      anchored(shapeData(wsp('rect', 100 * EMU, 50 * EMU, ' rot="21600000"')), 100 * EMU, 50 * EMU)
    );
    expect(refusal(fullTurn, 200 * EMU, 50 * EMU)).toBeNull();
    const locked = documentWith(
      anchored(
        shapeData(
          wsp('rect', 100 * EMU, 50 * EMU).replace(
            '<wps:cNvSpPr/>',
            '<wps:cNvSpPr><a:spLocks noResize="1"/></wps:cNvSpPr>'
          )
        ),
        100 * EMU,
        50 * EMU
      )
    );
    expect(refusal(locked, 200 * EMU, 50 * EMU)).toBe('drawing-locked');
  });
});

describe('a text box resize', () => {
  test('writes its shape geometry and its VML fallback size too', () => {
    const fallback =
      '<v:shape id="Text Box 1" style="position:absolute;width:100pt;height:50pt">' +
      '<v:textbox><w:txbxContent><w:p><w:r><w:t>Inside</w:t></w:r></w:p></w:txbxContent>' +
      '</v:textbox></v:shape>';
    const drawing = anchored(
      shapeData(wsp('rect', 100 * EMU, 50 * EMU, '', TEXTBOX_BODY)),
      100 * EMU,
      50 * EMU
    );
    const xml = resized(documentWith(alternate(drawing, fallback)), 160 * EMU, 80 * EMU);
    expect(xml).toContain(`<wp:extent cx="${160 * EMU}" cy="${80 * EMU}"/>`);
    expect(xml).toContain(`<a:ext cx="${160 * EMU}" cy="${80 * EMU}"/>`);
    expect(xml).toContain('style="position:absolute;width:160pt;height:80pt"');
  });

  test('releases its fit to text and resizes its VML fallback copy in one edit', () => {
    const fallback =
      '<v:shape id="Text Box 1" style="position:absolute;width:100pt;height:50pt">' +
      '<v:textbox><w:txbxContent><w:p><w:r><w:t>Inside</w:t></w:r></w:p></w:txbxContent>' +
      '</v:textbox></v:shape>';
    const body = TEXTBOX_BODY.replace('<wps:bodyPr/>', '<wps:bodyPr><a:spAutoFit/></wps:bodyPr>');
    const drawing = anchored(
      shapeData(wsp('rect', 100 * EMU, 50 * EMU, '', body)),
      100 * EMU,
      50 * EMU
    );
    const part = documentWith(alternate(drawing, fallback));
    const result = applyTreeOp(part, {
      op: 'resizeDrawing',
      drawingNodeId: targetOf(part),
      extentEmu: { cx: 100 * EMU, cy: 90 * EMU },
      textFit: 'release',
    });
    if (!result.ok) throw new Error(result.reason);
    const xml = serializeOoxmlPart(result.part);
    expect(xml).toContain('<a:noAutofit/>');
    expect(xml).not.toContain('<a:spAutoFit/>');
    expect(xml).toContain(`<a:ext cx="${100 * EMU}" cy="${90 * EMU}"/>`);
    expect(xml).toContain('style="position:absolute;width:100pt;height:90pt"');
  });

  test('takes a resize when it is turned, as before', () => {
    const part = documentWith(
      anchored(
        shapeData(wsp('rect', 100 * EMU, 50 * EMU, ' rot="1800000"', TEXTBOX_BODY)),
        100 * EMU,
        50 * EMU
      )
    );
    expect(refusal(part, 160 * EMU, 80 * EMU)).toBeNull();
  });
});
