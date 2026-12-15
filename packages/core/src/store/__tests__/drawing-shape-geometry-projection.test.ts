// Shape projection over the DrawingML geometry engine: preset and custom geometry, per-path
// fill modes, turned group members, gradient fills, and drawing canvases.

import { describe, expect, test } from 'bun:test';
import { PIC_NAMESPACE_URI, RELATIONSHIPS_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import { readOoxmlPackage, readOoxmlPart, WML_NAMESPACE_URI } from '../index.ts';
import {
  indexInlineDrawingProjectionsInPart,
  projectDrawingsInPackage,
  projectDrawingsInPart,
} from '../package/drawing-projection.ts';
import type { VectorShapeProjection } from '../package/drawing-shape-projection.ts';
import { IMAGE_RELATIONSHIP_TYPE } from '../package/relationships.ts';
import { PNG, zipDoc } from './canonical-primitive-journal-coverage-support.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const WPC = 'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const V = 'urn:schemas-microsoft-com:vml';

function parsePart(body: string) {
  const xml =
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" ` +
    `xmlns:wps="${WPS}" xmlns:wpg="${WPG}" xmlns:wpc="${WPC}" xmlns:mc="${MC}" xmlns:v="${V}">` +
    `<w:body>${body}</w:body></w:document>`;
  const parsed = readOoxmlPart(xml, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

function inline(cx: number, cy: number, uri: string, payload: string): string {
  return (
    `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Shape 1"/>` +
    `<a:graphic><a:graphicData uri="${uri}">${payload}</a:graphicData></a:graphic>` +
    `</wp:inline></w:drawing></w:r></w:p>`
  );
}

function shape(spPr: string, extra = ''): string {
  return `<wps:wsp><wps:cNvSpPr/><wps:spPr>${spPr}</wps:spPr>${extra}<wps:bodyPr/></wps:wsp>`;
}

function onlyVector(body: string): VectorShapeProjection {
  const [projection] = projectDrawingsInPart(parsePart(body));
  expect(projection?.vectorShape).toBeTruthy();
  return projection!.vectorShape!;
}

const XFRM = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></a:xfrm>';
const FILL = '<a:solidFill><a:srgbClr val="336699"/></a:solidFill>';

function bounds(points: readonly Readonly<{ x: number; y: number }>[]) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

describe('preset geometry through the geometry engine', () => {
  test('a rounded rectangle keeps its box and rounds its corners', () => {
    const vector = onlyVector(
      inline(
        1000000,
        500000,
        WPS,
        shape(`${XFRM}<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>${FILL}`)
      )
    );
    const points = vector.components[0]!.subpathsEmu[0]!;
    const [minX, minY, maxX, maxY] = bounds(points);
    expect(minX).toBeCloseTo(0, 3);
    expect(minY).toBeCloseTo(0, 3);
    expect(maxX).toBeCloseTo(1000000, 3);
    expect(maxY).toBeCloseTo(500000, 3);
    // No vertex sits on a corner: the default radius is a sixth of the short side.
    expect(points.some((point) => point.x < 1 && point.y < 1)).toBe(false);
    expect(points.length).toBeGreaterThan(8);
  });

  test('an adjust override changes the preset outline', () => {
    const square = onlyVector(
      inline(
        1000000,
        500000,
        WPS,
        shape(
          `${XFRM}<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 0"/></a:avLst></a:prstGeom>${FILL}`
        )
      )
    );
    expect(square.components[0]!.subpathsEmu[0]).toContainEqual({ x: 0, y: 0 });
  });

  test('an unknown preset leaves the shape unprojected', () => {
    const [projection] = projectDrawingsInPart(
      parsePart(inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="notAShape"/>${FILL}`)))
    );
    expect(projection?.vectorShape ?? null).toBeNull();
  });

  test('a quadratic curve in a custom path flattens and paints', () => {
    const custom =
      '<a:custGeom><a:pathLst><a:path w="100" h="100">' +
      '<a:moveTo><a:pt x="0" y="0"/></a:moveTo>' +
      '<a:quadBezTo><a:pt x="100" y="0"/><a:pt x="100" y="100"/></a:quadBezTo>' +
      '<a:close/></a:path></a:pathLst></a:custGeom>';
    const vector = onlyVector(inline(1000000, 1000000, WPS, shape(`${XFRM}${custom}${FILL}`)));
    const points = vector.components[0]!.subpathsEmu[0]!;
    expect(points.length).toBeGreaterThan(4);
    expect(points).toContainEqual({ x: 1000000, y: 1000000 });
  });

  test('a cube paints its darkened and lightened faces as separate components', () => {
    const vector = onlyVector(
      inline(
        1000000,
        500000,
        WPS,
        shape(`${XFRM}<a:prstGeom prst="cube"><a:avLst/></a:prstGeom>${FILL}`)
      )
    );
    const fills = new Set(vector.components.map((component) => component.fillHex));
    expect(fills.size).toBeGreaterThan(1);
    expect(fills.has('336699')).toBe(true);
  });

  test('a turned top-level shape turns about its extent centre and paints past it', () => {
    const [projection] = projectDrawingsInPart(
      parsePart(
        inline(
          1000000,
          500000,
          WPS,
          shape(
            '<a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></a:xfrm>' +
              `<a:prstGeom prst="rect"/>${FILL}`
          )
        )
      )
    );
    const vector = projection!.vectorShape!;
    expect(vector.rotationDegrees).toBe(90);
    expect(vector.overflowVisible).toBe(true);
    // A quarter turn about (500000, 250000): the top-left corner lands at (750000, -250000).
    const [first] = vector.components[0]!.subpathsEmu[0]!;
    expect(first!.x).toBeCloseTo(750000, 3);
    expect(first!.y).toBeCloseTo(-250000, 3);
  });
});

describe('gradient fills', () => {
  const gradient = (shade: string) =>
    '<a:gradFill><a:gsLst>' +
    '<a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>' +
    '<a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs>' +
    `</a:gsLst>${shade}</a:gradFill>`;

  test('a linear gradient spans the box along its angle and keeps a mean fill colour', () => {
    const vector = onlyVector(
      inline(
        1000000,
        500000,
        WPS,
        shape(`${XFRM}<a:prstGeom prst="rect"/>${gradient('<a:lin ang="5400000" scaled="0"/>')}`)
      )
    );
    const component = vector.components[0]!;
    expect(component.fillHex).toBe('800080');
    const fill = component.fillGradient!;
    expect(fill.kind).toBe('linear');
    expect(fill.stops.map((stop) => stop.hex)).toEqual(['FF0000', '0000FF']);
    // 90 degrees runs top to bottom through the box centre.
    const [x1, y1, x2, y2] = fill.coords;
    expect(x1).toBeCloseTo(500000, 3);
    expect(y1).toBeCloseTo(0, 3);
    expect(x2).toBeCloseTo(500000, 3);
    expect(y2).toBeCloseTo(500000, 3);
  });

  test('a path gradient grows from the focus rectangle to the farthest corner', () => {
    const vector = onlyVector(
      inline(
        1000000,
        500000,
        WPS,
        shape(
          `${XFRM}<a:prstGeom prst="rect"/>` +
            gradient(
              '<a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'
            )
        )
      )
    );
    const fill = vector.components[0]!.fillGradient!;
    expect(fill.kind).toBe('radial');
    expect(fill.coords[0]).toBeCloseTo(0.5, 6);
    expect(fill.coords[1]).toBeCloseTo(0.5, 6);
    expect(fill.coords[2]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(fill.matrix).toEqual([1000000, 0, 0, 500000, 0, 0]);
  });

  test('an unresolvable stop leaves the gradient unpainted rather than guessed', () => {
    const [projection] = projectDrawingsInPart(
      parsePart(
        inline(
          1000000,
          500000,
          WPS,
          shape(
            `${XFRM}<a:prstGeom prst="rect"/><a:gradFill><a:gsLst>` +
              '<a:gs pos="0"><a:srgbClr val="FF0000"><a:lumMod val="abc"/></a:srgbClr></a:gs>' +
              '<a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs>' +
              '</a:gsLst></a:gradFill>'
          )
        )
      )
    );
    expect(projection?.vectorShape ?? null).toBeNull();
  });
});

describe('outer shadows', () => {
  test('without an effects renderer, other effects paint as an empty effect list', () => {
    const effects =
      '<a:effectLst><a:glow rad="127000"><a:srgbClr val="FFC000"/></a:glow>' +
      '<a:innerShdw blurRad="63500" dist="50800" dir="13500000"><a:prstClr val="black"/>' +
      '</a:innerShdw></a:effectLst><a:sp3d prstMaterial="dkEdge"><a:bevelT w="8200"/></a:sp3d>';
    const vector = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="rect"/>${FILL}${effects}`))
    );
    const plain = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="rect"/>${FILL}`))
    );
    expect(vector.components).toEqual(plain.components);
  });

  test('a direct outer shadow offsets along its direction in its colour', () => {
    const effect =
      '<a:effectLst><a:outerShdw blurRad="40000" dist="20000" dir="5400000">' +
      '<a:srgbClr val="000000"><a:alpha val="38000"/></a:srgbClr></a:outerShdw></a:effectLst>';
    const vector = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="rect"/>${FILL}${effect}`))
    );
    const shadow = vector.components[0]!.shadow!;
    expect(shadow.dxEmu).toBeCloseTo(0, 6);
    expect(shadow.dyEmu).toBeCloseTo(20000, 6);
    expect(shadow.blurEmu).toBe(40000);
    expect(shadow.hex).toBe('000000');
    expect(shadow.alpha).toBeCloseTo(0.38, 6);
  });

  test('an empty direct effect list replaces any theme shadow, and none paints by default', () => {
    const empty = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="rect"/>${FILL}<a:effectLst/>`))
    );
    expect(empty.components[0]!.shadow).toBeUndefined();
    const plain = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="rect"/>${FILL}`))
    );
    expect(plain.components[0]!.shadow).toBeUndefined();
  });

  test('a shape of several paths casts one silhouette shadow before its paths', () => {
    const effect =
      '<a:effectLst><a:outerShdw blurRad="0" dist="12700" dir="5400000">' +
      '<a:srgbClr val="000000"/></a:outerShdw></a:effectLst>';
    const vector = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="cube"/>${FILL}${effect}`))
    );
    const [first, ...rest] = vector.components;
    expect(first!.shadowOnly).toBe(true);
    expect(first!.shadow!.dyEmu).toBeCloseTo(12700, 6);
    expect(rest.length).toBeGreaterThan(1);
    expect(rest.every((component) => component.shadow === undefined)).toBe(true);
  });

  test('a hostile shadow distance is clamped', () => {
    const effect =
      '<a:effectLst><a:outerShdw blurRad="9999999999" dist="9999999999" dir="0">' +
      '<a:srgbClr val="000000"/></a:outerShdw></a:effectLst>';
    const vector = onlyVector(
      inline(1000000, 500000, WPS, shape(`${XFRM}<a:prstGeom prst="rect"/>${FILL}${effect}`))
    );
    const shadow = vector.components[0]!.shadow!;
    expect(shadow.dxEmu).toBeLessThanOrEqual(1_270_000);
    expect(shadow.blurEmu).toBeLessThanOrEqual(1_270_000);
  });
});

describe('inner shadows', () => {
  test('preset colours resolve by name and short form', () => {
    const vector = onlyVector(
      inline(
        1000000,
        500000,
        WPS,
        shape(
          `${XFRM}<a:prstGeom prst="rect"/><a:solidFill><a:prstClr val="dkSlateBlue"/></a:solidFill>`
        )
      )
    );
    expect(vector.components[0]!.fillHex).toBe('483D8B');
  });
});

describe('drawing canvases', () => {
  const box = (id: number, x: number, text: string) =>
    `<wps:wsp><wps:cNvPr id="${id}" name="Box ${id}"/><wps:cNvSpPr/><wps:spPr>` +
    `<a:xfrm><a:off x="${x}" y="100000"/><a:ext cx="1400000" cy="600000"/></a:xfrm>` +
    '<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DCE6F2"/></a:solidFill>' +
    '<a:ln w="12700"><a:solidFill><a:srgbClr val="1F3864"/></a:solidFill></a:ln></wps:spPr>' +
    `<wps:txbx><w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent></wps:txbx>` +
    '<wps:bodyPr anchor="ctr"/></wps:wsp>';
  const arrow = (id: number, x: number) =>
    `<wps:wsp><wps:cNvPr id="${id}" name="Arrow ${id}"/><wps:cNvCnPr/><wps:spPr>` +
    `<a:xfrm><a:off x="${x}" y="400000"/><a:ext cx="900000" cy="0"/></a:xfrm>` +
    '<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom>' +
    '<a:ln w="19050"><a:solidFill><a:srgbClr val="1F3864"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>' +
    '</wps:spPr><wps:bodyPr/></wps:wsp>';
  const canvas = (members: string, chrome = '<wpc:bg/><wpc:whole/>') =>
    inline(6000000, 800000, WPC, `<wpc:wpc>${chrome}${members}</wpc:wpc>`);

  test('members paint at their canvas offsets and their stories lay out as member text', () => {
    const [projection] = projectDrawingsInPart(
      parsePart(canvas(box(2, 0, 'Start') + arrow(3, 1400000) + box(4, 2300000, 'End')))
    );
    expect(projection?.diagnostics).toEqual([]);
    const vector = projection!.vectorShape!;
    expect(vector.components.length).toBe(3);
    const [, , maxX] = bounds(vector.components[2]!.subpathsEmu[0]!);
    expect(maxX).toBeCloseTo(3700000, 3);
    expect(vector.components[1]!.arrowheadsEmu?.length).toBe(1);
    const texts = projection!.groupTextboxes!;
    expect(texts.map((member) => member.frameEmu.x)).toEqual([0, 2300000]);
    // The shape paints as a vector component; the story paints text only. It keeps the
    // outline, whose inner half insets the text, the text rectangle of the geometry, and the
    // fill that automatic text takes its colour from.
    expect(texts[0]!.story.fillHex).toBe('DCE6F2');
    expect(texts[0]!.story.strokeHex).toBe('1F3864');
    expect(texts[0]!.story.strokeWidthEmu).toBe(12700);
    expect(texts[0]!.story.insetsEmu.left).toBeGreaterThan(91440);
    expect(texts[0]!.story.verticalAnchor).toBe('center');
  });

  test('the canvas background and outline paint first', () => {
    const [projection] = projectDrawingsInPart(
      parsePart(
        canvas(
          box(2, 0, 'Start'),
          '<wpc:bg><a:solidFill><a:srgbClr val="FFFFCC"/></a:solidFill></wpc:bg>' +
            '<wpc:whole><a:ln w="6350"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wpc:whole>'
        )
      )
    );
    const first = projection!.vectorShape!.components[0]!;
    expect(first.fillHex).toBe('FFFFCC');
    expect(first.strokeHex).toBe('000000');
    expect(first.strokeWidthEmu).toBe(6350);
  });

  const picture = (id: number, x: number) =>
    `<pic:pic xmlns:pic="${PIC_NAMESPACE_URI}" xmlns:r="${RELATIONSHIPS_NAMESPACE_URI}">` +
    `<pic:nvPicPr><pic:cNvPr id="${id}" name="Photo"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch/></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="${x}" y="50000"/><a:ext cx="500000" cy="200000"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>';

  test('a picture alone occupies its own canvas rectangle', () => {
    const [item] = projectDrawingsInPart(parsePart(canvas(picture(2, 4100000))));
    expect(item?.diagnostics).toEqual([]);
    expect(item?.groupPicture?.embeddedRelationshipId).toBe('rId2');
    expect(item?.groupPicture?.frameEmu).toEqual({ x: 4100000, y: 50000, cx: 500000, cy: 200000 });
    expect(item?.vectorShape).toBeNull();
  });

  test('canvas pictures preserve text and the order of the surrounding shapes', () => {
    const members =
      box(2, 0, 'First') +
      picture(3, 1500000) +
      arrow(4, 2100000) +
      picture(5, 3100000) +
      box(6, 3700000, 'Last');
    const [item] = projectDrawingsInPart(parsePart(canvas(members)));
    expect(item?.diagnostics).toEqual([]);
    expect(item?.groupPicture?.embeddedRelationshipId).toBe('rId3');
    expect(item?.groupPictureLayers?.map((p) => p.embeddedRelationshipId)).toEqual(['rId5']);
    expect(item?.vectorShape?.components.map((c) => c.picturesBelow)).toEqual([0, 1, undefined]);
    expect(item?.groupTextboxes?.map((m) => m.frameEmu.x)).toEqual([0, 3700000]);
  });

  const cropped = (edges: string, stretch = '<a:stretch/>') =>
    picture(2, 0).replace('<a:stretch/>', `<a:srcRect ${edges}/>${stretch}`);

  test('canvas source outsets leave space in the frame and compose with stretching', () => {
    const project = (edges: string, stretch?: string) =>
      projectDrawingsInPart(parsePart(canvas(cropped(edges, stretch))))[0]!.groupPicture!;
    for (const left of ['-25%', '-25000']) {
      const photo = project(`l="${left}"`);
      expect(photo.frameEmu).toEqual({ x: 100000, y: 50000, cx: 400000, cy: 200000 });
      expect(photo.crop).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    }
    const inset = project('l="25%" r="-25%" t="-50%" b="-50%"');
    expect(inset.frameEmu).toEqual({ x: 0, y: 100000, cx: 375000, cy: 100000 });
    expect(inset.crop.left).toBe(0.25);
    const stretched = project('l="-25%"', '<a:stretch><a:fillRect r="50%"/></a:stretch>');
    expect(stretched.frameEmu).toEqual({ x: 50000, y: 50000, cx: 200000, cy: 200000 });
    expect(project('l="25000"').crop.left).toBe(0.25);
  });

  function alternateBody(content: string) {
    const drawing = content.slice('<w:p><w:r>'.length, -'</w:r></w:p>'.length);
    return (
      `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wpc">${drawing}</mc:Choice>` +
      '<mc:Fallback><w:pict><v:shape type="#_x0000_t75" style="width:480pt;height:64pt">' +
      `<v:imagedata xmlns:r="${RELATIONSHIPS_NAMESPACE_URI}" r:id="rRaster"/>` +
      '</v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>'
    );
  }

  function withAlternate(content: string) {
    const [item] = indexInlineDrawingProjectionsInPart(parsePart(alternateBody(content)), {
      resolveRelationship: (id) =>
        id === 'missing' ? null : { target: 'media/photo.png', external: id === 'outside' },
    }).values();
    return item!;
  }

  test('invalid or empty canvas rectangles keep the saved alternate picture', () => {
    for (const edges of ['l="bad"', 't="60%" b="40%"', 'l="100000" r="-50%"', 'l="30%" r="70%"']) {
      expect(withAlternate(canvas(cropped(edges))).picture?.embeddedRelationshipId).toBe('rRaster');
    }
    for (const split of ['l="30%" r="70%"', 't="70000" b="30000"']) {
      const empty = cropped('l="0"', `<a:stretch><a:fillRect ${split}/></a:stretch>`);
      expect(withAlternate(canvas(empty)).picture?.embeddedRelationshipId).toBe('rRaster');
    }
  });

  test('a canvas requires each embedded picture to resolve locally when a resolver is available', () => {
    const photo = picture(2, 0);
    for (const id of ['missing', 'outside']) {
      expect(withAlternate(canvas(photo.replace('rId2', id))).picture?.embeddedRelationshipId).toBe(
        'rRaster'
      );
    }
    expect(withAlternate(canvas(photo)).groupPicture?.embeddedRelationshipId).toBe('rId2');
  });

  test('a canvas label cannot displace the alternate without a local image part', () => {
    const body = alternateBody(canvas(picture(2, 0) + box(3, 1500000, 'Label')));
    const project = (type: string, bytes?: Uint8Array, mime = 'image/png') => {
      const pkg = readOoxmlPackage(
        zipDoc({
          body,
          extraXmlns: `xmlns:mc="${MC}" xmlns:v="${V}" xmlns:wpc="${WPC}" xmlns:wps="${WPS}"`,
          overrides: `<Override PartName="/word/media/part.png" ContentType="${mime}"/>`,
          rels:
            `<Relationship Id="rRaster" Type="${IMAGE_RELATIONSHIP_TYPE}" Target="media/saved.png"/>` +
            `<Relationship Id="rId2" Type="${type}" Target="media/part.png"/>`,
          extraBytes: {
            'word/media/saved.png': PNG,
            ...(bytes && { 'word/media/part.png': bytes }),
          },
        })
      );
      if (!pkg.ok) throw new Error(pkg.reason);
      return projectDrawingsInPackage(pkg.package)[0]!;
    };
    expect(project(IMAGE_RELATIONSHIP_TYPE).picture?.embeddedRelationshipId).toBe('rRaster');
    expect(project(IMAGE_RELATIONSHIP_TYPE, new Uint8Array()).picture?.embeddedRelationshipId).toBe(
      'rRaster'
    );
    expect(project('urn:other', PNG).picture?.embeddedRelationshipId).toBe('rRaster');
    expect(
      project(IMAGE_RELATIONSHIP_TYPE, PNG, 'text/plain').picture?.embeddedRelationshipId
    ).toBe('rRaster');
    expect(project(IMAGE_RELATIONSHIP_TYPE, PNG).groupPicture?.embeddedRelationshipId).toBe('rId2');
  });

  test('a canvas keeps its alternate when the image renderer cannot apply every effect', () => {
    const project = (effects: string) =>
      withAlternate(
        canvas(
          picture(2, 0).replace(
            '<a:blip r:embed="rId2"/>',
            `<a:blip r:embed="rId2">${effects}</a:blip>`
          )
        )
      );
    const transparent = '<a:alphaModFix amt="0%"/>';
    for (const effects of [
      '<a:alphaRepl a="0%"/>',
      '<a:alphaModFix amt="200%"/>',
      transparent + '<a:alphaModFix amt="50%"/>',
      '<a:lum bright="-50%"/><a:lum contrast="20%"/>',
      '<a:biLevel thresh="30%"/><a:lum bright="20%"/>',
      '<a:extLst><a:ext uri="urn:effects"><fx:imgProps xmlns:fx="urn:example"/></a:ext></a:extLst>',
    ])
      expect(project(effects).picture?.embeddedRelationshipId).toBe('rRaster');
    expect(project(transparent).groupPicture?.effects?.opacity).toBe(0);
    expect(project('<a:alphaModFix/>').groupPicture?.embeddedRelationshipId).toBe('rId2');
    expect(
      project(
        '<a:extLst><a:ext uri="urn:metadata"><x:useLocalDpi xmlns:x="urn:example" val="0"/></a:ext></a:extLst>'
      ).groupPicture?.embeddedRelationshipId
    ).toBe('rId2');
    expect(project('<a:grayscl/><a:alphaModFix amt="50%"/>').groupPicture?.effects).toMatchObject({
      opacity: 0.5,
      grayscale: true,
    });
    expect(project('<a:lum bright="5%"/>').groupPicture?.effects?.brightness).toBe(5);
    expect(project('<a:biLevel thresh="30%"/>').groupPicture?.effects?.bilevel).toBe(0.3);
  });

  test('a canvas picture can stay upright while its frame turns', () => {
    const project = (flag: string, turn = ' rot="5400000"') => {
      const member = picture(2, 0)
        .replace('<pic:blipFill>', `<pic:blipFill${flag}>`)
        .replace('<a:xfrm>', `<a:xfrm${turn}>`);
      return projectDrawingsInPart(parsePart(canvas(member)))[0]!.groupPicture!;
    };
    for (const flag of ['0', 'false']) {
      const photo = project(` rotWithShape="${flag}"`);
      expect(photo.rotationDegrees).toBeUndefined();
      expect(photo.frameEmu.x).toBeCloseTo(150000);
      expect(photo.frameEmu.y).toBeCloseTo(-100000);
      expect(photo.frameEmu.cx).toBeCloseTo(200000);
      expect(photo.frameEmu.cy).toBeCloseTo(500000);
    }
    expect(project(' rotWithShape="0"', '').memberClipUnit).toBeUndefined();
    expect(project(' rotWithShape="1"').rotationDegrees).toBe(90);
    expect(project('').rotationDegrees).toBe(90);
  });

  const nested = (member: string, fill = '', hidden = false) =>
    '<wpg:wgp>' +
    (hidden ? '<wpg:cNvPr id="9" name="Group" hidden="1"/><wpg:cNvGrpSpPr/>' : '') +
    '<wpg:grpSpPr><a:xfrm>' +
    '<a:off x="1000000" y="50000"/><a:ext cx="2000000" cy="600000"/>' +
    '<a:chOff x="50000" y="25000"/><a:chExt cx="1000000" cy="300000"/>' +
    `</a:xfrm>${fill}</wpg:grpSpPr>${member}</wpg:wgp>`;

  test('a canvas never drops a second picture fill or frame effect to show its first picture', () => {
    const fill = `<a:blipFill><a:blip xmlns:r="${RELATIONSHIPS_NAMESPACE_URI}" r:embed="rImage"/><a:stretch/></a:blipFill>`;
    const photo = picture(2, 2000000);
    const frame = (part: string) => photo.replace('</pic:spPr>', part + '</pic:spPr>');
    const label = box(3, 0, 'Label').replace(
      '<a:solidFill><a:srgbClr val="DCE6F2"/></a:solidFill>',
      fill
    );
    for (const drawing of [
      canvas(frame(fill)),
      canvas(label + photo),
      canvas(photo + label),
      canvas(photo, `<wpc:bg>${fill}</wpc:bg><wpc:whole/>`),
      canvas(nested(picture(2, 100000).replace('</pic:spPr>', '<a:grpFill/></pic:spPr>'), fill)),
      canvas(frame('<a:effectLst><a:softEdge rad="200000"/></a:effectLst>')),
      canvas(photo.replace('<pic:spPr>', '<pic:spPr bwMode="hidden">')),
    ])
      expect(withAlternate(drawing).picture?.embeddedRelationshipId).toBe('rRaster');
  });

  test('a canvas keeps its alternate for visible group, background, and whole-canvas effects', () => {
    const photo = picture(2, 100000);
    const effect = '<a:effectLst><a:softEdge rad="200000"/></a:effectLst>';
    for (const drawing of [
      canvas(nested(photo, effect)),
      canvas(nested(photo).replace('<wpg:grpSpPr>', '<wpg:grpSpPr bwMode="hidden">')),
      canvas(photo, `<wpc:bg>${FILL}${effect}</wpc:bg><wpc:whole/>`),
      canvas(photo, `<wpc:bg/><wpc:whole>${effect}</wpc:whole>`),
      canvas(photo, '<wpc:bg/><wpc:whole><a:effectDag/></wpc:whole>'),
    ])
      expect(withAlternate(drawing).picture?.embeddedRelationshipId).toBe('rRaster');
    for (const drawing of [
      canvas(nested(photo, '<a:effectLst/>')),
      canvas(nested(picture(3, 0), effect, true) + photo),
      canvas(photo, '<wpc:bg/><wpc:whole><a:effectLst/></wpc:whole>'),
    ])
      expect(withAlternate(drawing).groupPicture?.embeddedRelationshipId).toBe('rId2');
  });

  test('a canvas keeps its alternate for patterned and gradient outlines', () => {
    const photo = picture(2, 0);
    for (const fill of [
      '<a:pattFill prst="pct50"><a:fgClr><a:srgbClr val="000000"/></a:fgClr>' +
        '<a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>',
      '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="000000"/></a:gs>' +
        '<a:gs pos="100000"><a:srgbClr val="FFFF00"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>',
    ]) {
      const line = `<a:ln w="50800">${fill}</a:ln>`;
      const framed = photo.replace('</pic:spPr>', line + '</pic:spPr>');
      const outlined = canvas(photo, `<wpc:bg/><wpc:whole>${line}</wpc:whole>`);
      expect(withAlternate(canvas(framed)).picture?.embeddedRelationshipId).toBe('rRaster');
      expect(withAlternate(outlined).picture?.embeddedRelationshipId).toBe('rRaster');
    }
  });

  test('a picture callout can reach earlier text beyond its nominal box', () => {
    const photo = picture(2, 1600000)
      .replace('y="50000"', 'y="300000"')
      .replace(
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
        '<a:prstGeom prst="wedgeRectCallout"><a:avLst><a:gd name="adj1" fmla="val -360000"/>' +
          '<a:gd name="adj2" fmla="val 0"/></a:avLst></a:prstGeom>' +
          '<a:solidFill><a:srgbClr val="000000"/></a:solidFill>'
      );
    const label = box(3, 0, 'Label');
    expect(withAlternate(canvas(label + photo)).picture?.embeddedRelationshipId).toBe('rRaster');
    expect(withAlternate(canvas(photo + label)).groupPicture?.embeddedRelationshipId).toBe('rId2');
  });

  test('a later shape cannot cover earlier text in a mixed canvas', () => {
    const photo = picture(2, 2000000);
    const label = box(3, 0, 'Label');
    const cover = box(4, 0, '').replace(/<wps:txbx>.*?<\/wps:txbx>/, '');
    expect(withAlternate(canvas(photo + label + cover)).picture?.embeddedRelationshipId).toBe(
      'rRaster'
    );
    expect(withAlternate(canvas(photo + cover + label)).groupPicture?.embeddedRelationshipId).toBe(
      'rId2'
    );
  });

  test('a picture in a nested group maps from child space to canvas space once', () => {
    const [item] = projectDrawingsInPart(parsePart(canvas(nested(picture(2, 100000)))));
    expect(item?.groupPicture?.frameEmu).toEqual({
      x: 1100000,
      y: 100000,
      cx: 1000000,
      cy: 400000,
    });
  });

  test('a canvas picture inherits a group fill only when it requests one', () => {
    const fill = '<a:solidFill><a:srgbClr val="123456"/></a:solidFill>';
    const under = (style: string) => {
      const photo = picture(2, 100000).replace('</pic:spPr>', style + '</pic:spPr>');
      const [item] = projectDrawingsInPart(parsePart(canvas(nested(photo, fill))));
      expect(item?.groupPicture?.embeddedRelationshipId).toBe('rId2');
      return item?.vectorShape?.components[0];
    };
    expect(under('<a:grpFill/>')).toMatchObject({ picturesBelow: 0, fillHex: '123456' });
    expect(under('<a:noFill/>')).toBeUndefined();
    expect(under('')).toBeUndefined();
  });

  test('an uneven group scale keeps a rounded picture clip on its outline', () => {
    const photo = picture(3, 50000)
      .replace('prst="rect"', 'prst="roundRect"')
      .replace(
        '</pic:spPr>',
        '<a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></pic:spPr>'
      );
    const group = nested(photo).replace('cx="2000000" cy="600000"', 'cx="4000000" cy="300000"');
    const [item] = projectDrawingsInPart(parsePart(canvas(group)));
    const pictureLayer = item!.groupPicture!;
    const frame = pictureLayer.frameEmu;
    const clip = pictureLayer.memberClipUnit!;
    const outline = item!.vectorShape!.components.at(-1)!.subpathsEmu[0]!;
    expect(clip.length).toBeGreaterThan(3);
    expect(clip).toHaveLength(outline.length);
    for (const [i, point] of clip.entries()) {
      expect(frame.x + point.x * frame.cx).toBeCloseTo(outline[i]!.x, 3);
      expect(frame.y + point.y * frame.cy).toBeCloseTo(outline[i]!.y, 3);
    }
  });

  test('a hidden canvas group omits its members and keeps visible siblings', () => {
    const group = nested(picture(2, 100000) + box(3, 0, 'Hidden'), '', true);
    const [item] = projectDrawingsInPart(parsePart(canvas(group + box(4, 3200000, 'Visible'))));
    expect(item?.diagnostics).toEqual([]);
    expect(item?.groupPicture).toBeNull();
    expect(item?.groupTextboxes?.map((text) => text.frameEmu.x)).toEqual([3200000]);
  });

  test('a picture over earlier canvas text keeps the placeholder, including after a transform', () => {
    const label = box(2, 0, 'Label');
    const cover = picture(3, 0);
    const turned = picture(3, 1100000)
      .replace('<a:xfrm>', '<a:xfrm rot="5400000">')
      .replace('y="50000"', 'y="710000"');
    for (const later of [cover, nested(picture(3, 100000)), turned]) {
      const [item] = projectDrawingsInPart(parsePart(canvas(label + later)));
      expect(item?.groupPicture).toBeNull();
      expect(item?.groupTextboxes).toBeUndefined();
      expect(item?.vectorShape).toBeNull();
    }
    for (const members of [cover + label, label + picture(3, 1400000)]) {
      const [item] = projectDrawingsInPart(parsePart(canvas(members)));
      expect(item?.groupPicture?.embeddedRelationshipId).toBe('rId3');
      expect(item?.groupTextboxes).toHaveLength(1);
    }
  });

  test('a canvas picture places its fill below the raster and its outline above it', () => {
    const framed = picture(2, 0).replace(
      '</pic:spPr>',
      '<a:solidFill><a:srgbClr val="123456"/></a:solidFill>' +
        '<a:ln w="12700"><a:solidFill><a:srgbClr val="001122"/></a:solidFill></a:ln></pic:spPr>'
    );
    const [item] = projectDrawingsInPart(parsePart(canvas(framed)));
    const [under, over] = item?.vectorShape?.components ?? [];
    expect(under).toMatchObject({ picturesBelow: 0, fillHex: '123456', strokeHex: null });
    expect(over).toMatchObject({ fillHex: null, strokeHex: '001122' });
    expect(over?.picturesBelow).toBeUndefined();
  });

  test('only the outside half of a centered outline can cover earlier text', () => {
    const label = box(2, 0, 'Label');
    const project = (x: number, alignment: 'ctr' | 'in', compound = 'sng', width = 254000) => {
      const line = `<a:ln w="${width}" algn="${alignment}" cmpd="${compound}"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>`;
      const photo = picture(3, x).replace('</pic:spPr>', line + '</pic:spPr>');
      return projectDrawingsInPart(parsePart(canvas(label + photo)))[0]!;
    };
    expect(project(1400000, 'ctr').groupPicture).toBeNull();
    expect(project(1400000, 'in').groupPicture?.embeddedRelationshipId).toBe('rId3');
    expect(project(1527000, 'ctr').groupPicture?.embeddedRelationshipId).toBe('rId3');
    for (const style of ['dbl', 'tri', 'thickThin', 'thinThick']) {
      expect(project(1500000, 'ctr', style, 508000).groupPicture).toBeNull();
      expect(project(1654000, 'ctr', style, 508000).groupPicture?.embeddedRelationshipId).toBe(
        'rId3'
      );
    }
  });

  test('a hidden picture does not hide a visible canvas label', () => {
    const hidden = picture(2, 0).replace('name="Photo"', 'name="Photo" hidden="1"');
    const [item] = projectDrawingsInPart(parsePart(canvas(hidden + box(3, 0, 'Label'))));
    expect(item?.groupPicture).toBeNull();
    expect(item?.groupTextboxes).toHaveLength(1);
  });

  test('unsupported canvas pictures keep the fallback for the whole drawing', () => {
    for (const invalid of [
      picture(2, 0).replace('r:embed="rId2"', ''),
      picture(2, 0).replace('a:stretch', 'a:tile'),
      picture(2, 0).replace('r:embed', 'r:link'),
      picture(2, 900000000),
    ]) {
      const [item] = projectDrawingsInPart(parsePart(canvas(box(3, 0, 'Story') + invalid)));
      expect(item?.groupPicture).toBeNull();
      expect(item?.vectorShape).toBeNull();
      expect(item?.groupTextboxes).toBeUndefined();
    }
  });

  test('a canvas with a member outside the subset keeps its placeholder', () => {
    const [projection] = projectDrawingsInPart(
      parsePart(canvas(box(2, 0, 'Start') + '<pic:pic xmlns:pic="urn:example"/>'))
    );
    expect(projection?.vectorShape ?? null).toBeNull();
    expect(projection?.groupTextboxes).toBeUndefined();
  });

  test('a canvas wrapped for compatibility uses its modern branch', () => {
    const body =
      '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wpc">' +
      canvas(box(2, 0, 'Start')).slice('<w:p><w:r>'.length, -'</w:r></w:p>'.length) +
      '</mc:Choice><mc:Fallback><w:pict><v:group id="g"/></w:pict></mc:Fallback>' +
      '</mc:AlternateContent></w:r></w:p>';
    const atoms = [...indexInlineDrawingProjectionsInPart(parsePart(body)).values()];
    expect(atoms).toHaveLength(1);
    expect(atoms[0]!.vectorShape?.components.length).toBe(1);
  });
});

describe('group fills inside a drawing canvas', () => {
  const member =
    '<wps:wsp><wps:cNvPr id="5" name="Member"/><wps:cNvSpPr/><wps:spPr>' +
    '<a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:grpFill/>' +
    '<a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr>' +
    '<wps:bodyPr/></wps:wsp>';
  const canvasWithGroup = (fill: string) =>
    inline(
      6000000,
      800000,
      WPC,
      '<wpc:wpc><wpc:bg/><wpc:whole/><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr>' +
        '<a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/>' +
        '<a:chOff x="0" y="0"/><a:chExt cx="1000000" cy="500000"/></a:xfrm>' +
        `${fill}</wpg:grpSpPr>${member}</wpg:wgp></wpc:wpc>`
    );
  const vectorOf = (fill: string) =>
    projectDrawingsInPart(parsePart(canvasWithGroup(fill)))[0]?.vectorShape ?? null;

  test('a member paints a solid group fill', () => {
    const vector = vectorOf('<a:solidFill><a:srgbClr val="C00000"/></a:solidFill>');
    expect(vector?.components.map((c) => c.fillHex)).toEqual(['C00000']);
  });

  // Outside a canvas, a group gradient spans the group box. Here each member paints it across
  // its own box.
  test('a member paints a gradient group fill across its own box', () => {
    const vector = vectorOf(
      '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>' +
        '<a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>'
    );
    expect(vector?.components).toHaveLength(1);
    expect(vector?.components[0]!.fillGradient?.stops.map((stop) => stop.hex)).toEqual([
      'FF0000',
      '0000FF',
    ]);
  });

  test('a member paints a pattern group fill', () => {
    const vector = vectorOf(
      '<a:pattFill prst="pct50"><a:fgClr><a:srgbClr val="FF0000"/></a:fgClr>' +
        '<a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>'
    );
    expect(vector?.components).toHaveLength(1);
    expect(vector?.components[0]!.fillPattern).toBeDefined();
  });

  // A picture group fill has no per-member paint.
  test('a member that takes a picture group fill keeps the placeholder', () => {
    expect(
      vectorOf(
        '<a:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
          'r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>'
      )
    ).toBeNull();
  });
});
