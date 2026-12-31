// The ops that change the picture in a drawing (`pic:pic`, CT_Picture, ECMA-376 Part 1, 20.2.2.5)
// write the picture that the page shows, or refuse. None reports a change that the file lacks.

import { describe, expect, test } from 'bun:test';
import { drawingAtomProjection } from '../package/drawing-atom-projection.ts';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  validateOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const PIC_URI = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  `xmlns:pic="${PIC_URI}" ` +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:am3d="http://schemas.microsoft.com/office/drawing/2017/model3d"';

const XFRM = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="200"/></a:xfrm>';
const GEOMETRY = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
const picture = (rel = 'rId1', properties = `<pic:spPr>${XFRM}${GEOMETRY}</pic:spPr>`) =>
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `${properties}</pic:pic>`;
const drawing = (graphic: string, uri = PIC_URI) =>
  '<w:drawing><wp:inline><wp:extent cx="100" cy="200"/><wp:docPr id="1" name="p"/>' +
  `<a:graphic><a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic>` +
  '</wp:inline></w:drawing>';
const alternate = (requires: string, choice: string, fallback: string) =>
  `<mc:AlternateContent><mc:Choice Requires="${requires}">${choice}</mc:Choice>` +
  `<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

/** The part with `markup` in a run, and the id of the drawing atom in it. */
function open(
  markup: string,
  story: 'document' | 'header' = 'document',
  namespaces = NS
): { part: OoxmlPart; id: string } {
  const paragraph = `<w:p><w:r>${markup}</w:r></w:p>`;
  const read = readOoxmlPart(
    story === 'header'
      ? `<w:hdr ${namespaces}>${paragraph}</w:hdr>`
      : `<w:document ${namespaces}><w:body>${paragraph}</w:body></w:document>`,
    {
      name: story === 'header' ? '/word/header1.xml' : '/word/document.xml',
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${
        story === 'header' ? 'header' : 'document.main'
      }+xml`,
    }
  );
  if (!read.ok) throw new Error(read.reason);
  return { part: read.part, id: drawingIds(read.part)[0]! };
}

/** The drawing atoms of `part` in document order; one in an alternate counts with it. */
function drawingIds(part: OoxmlPart): string[] {
  const ids: string[] = [];
  const visit = (node: OoxmlNode, inAtom: boolean): void => {
    if (node.kind === 'textValue') return;
    const inRun = node.localName === 'AlternateContent' || node.localName === 'drawing';
    if (inRun && !inAtom) ids.push(node.id);
    const next = node.localName === 'txbxContent' ? false : inAtom || inRun;
    for (const child of node.children) visit(child, next);
  };
  visit(part.root, false);
  return ids;
}

/** The drawing in the text box of an opened part. */
const inBox = ({ part }: { part: OoxmlPart }) => ({ part, id: drawingIds(part)[1]! });

const CROP = { left: 10_000, top: 0, right: 0, bottom: 20_000 };
const turn = (drawingNodeId: string) =>
  ({ op: 'transformDrawing', drawingNodeId, action: 'rotateCW' }) as const;
const crop = (drawingNodeId: string) => ({ op: 'cropDrawing', drawingNodeId, crop: CROP }) as const;
const replace = (drawingNodeId: string) =>
  ({ op: 'replaceDrawingResource', drawingNodeId, relationshipId: 'rId9' }) as const;
const resize = (drawingNodeId: string) =>
  ({ op: 'resizeDrawing', drawingNodeId, extentEmu: { cx: 300, cy: 400 } }) as const;

function edited(part: OoxmlPart, op: Parameters<typeof applyTreeOp>[1]): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  expect(validateOoxmlPart(result.part).ok).toBe(true);
  return result.part;
}

describe('a picture the page shows', () => {
  const cases = {
    'a plain drawing': drawing(picture()),
    'the choice in the graphic data': drawing(alternate('wps', picture(), picture('rId2'))),
    'the choice around the drawing': alternate('wps', drawing(picture()), drawing(picture('rId2'))),
  };
  for (const [name, markup] of Object.entries(cases)) {
    test(`${name} takes a turn, a crop, and a new image`, () => {
      const { part, id } = open(markup);
      let next = edited(part, turn(id));
      next = edited(next, crop(id));
      next = edited(next, replace(id));
      // The page reads the edit back from the same picture.
      const shown = drawingAtomProjection(next, id)!.picture!;
      expect(shown.transform.rotationDegrees).toBe(90);
      expect(shown.crop).toMatchObject({ left: 0.1, top: 0, right: 0, bottom: 0.2 });
      expect(shown.embeddedRelationshipId).toBe('rId9');
      const xml = serializeOoxmlPart(next);
      expect(xml).toContain(
        '<a:blip r:embed="rId9"/><a:srcRect b="20000" l="10000" r="0" t="0"/><a:stretch>'
      );
      expect(xml).toContain('<a:xfrm rot="5400000"><a:off x="0" y="0"/>');
      // The copy that another application may show is the same picture.
      if (markup.includes('mc:Fallback')) {
        const copy = xml.slice(xml.indexOf('<mc:Fallback>'));
        expect(copy).toContain(
          '<a:blip r:embed="rId9"/><a:srcRect b="20000" l="10000" r="0" t="0"/><a:stretch>'
        );
        expect(copy).toContain('<a:xfrm rot="5400000"><a:off x="0" y="0"/>');
      }
    });
  }

  // An application can fit the proportions of `a:ext` into `wp:extent`, so both sizes change.
  for (const [name, markup] of Object.entries(cases)) {
    test(`${name} takes a new size in its frame and in its own transform`, () => {
      const { part, id } = open(markup);
      const xml = serializeOoxmlPart(edited(part, resize(id)));
      const [shown, copy] = xml.split('<mc:Fallback>');
      expect(shown).toContain('<wp:extent cx="300" cy="400"/>');
      expect(shown).toContain('<a:ext cx="300" cy="400"/>');
      if (copy) expect(copy).toContain('<a:ext cx="300" cy="400"/>');
      if (copy?.includes('<wp:extent')) expect(copy).toContain('<wp:extent cx="300" cy="400"/>');
    });
  }

  test('a new size adds no transform to a picture without one', () => {
    const { part, id } = open(drawing(picture('rId1', `<pic:spPr>${GEOMETRY}</pic:spPr>`)));
    const xml = serializeOoxmlPart(edited(part, resize(id)));
    expect(xml).toContain('<wp:extent cx="300" cy="400"/>');
    expect(xml).not.toContain('<a:xfrm');
  });

  for (const [name, properties] of [
    ['no a:xfrm', `<pic:spPr>${GEOMETRY}</pic:spPr>`],
    ['empty shape properties', '<pic:spPr/>'],
  ] as const) {
    test(`a picture with ${name} gets one at the size of its frame when it turns`, () => {
      const { part, id } = open(drawing(picture('rId1', properties)));
      const turned = edited(part, turn(id));
      // `a:xfrm` is the first child of CT_ShapeProperties (Part 1, 20.2.2.6).
      expect(serializeOoxmlPart(turned)).toContain(
        '<pic:spPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="100" cy="200"/></a:xfrm>'
      );
      expect(drawingAtomProjection(turned, id)!.picture!.transform.rotationDegrees).toBe(90);
      // Three more turns end where the first began.
      const full = [1, 2, 3].reduce((at) => edited(at, turn(id)), turned);
      expect(drawingAtomProjection(full, id)!.picture!.transform.rotationDegrees).toBe(0);
    });
  }

  // `a:graphic` and `pic:pic` can each declare their namespace as the default one. The new element
  // then needs a prefix of its own, or it reads as a picture element.
  test('DrawingML as the default namespace takes a first crop and a first turn', () => {
    const DML_URI = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const markup = drawing(picture('rId1', `<pic:spPr>${GEOMETRY}</pic:spPr>`))
      .replaceAll(/<(\/?)a:/g, '<$1')
      .replaceAll(/<(\/?)pic:/g, '<$1')
      .replace('<graphic>', `<graphic xmlns="${DML_URI}">`)
      .replace('<pic>', `<pic xmlns="${PIC_URI}">`)
      .replaceAll(/<(blip|stretch|prstGeom)\b ?/g, `<$1 xmlns="${DML_URI}" `);
    const namespaces = NS.replace(/xmlns:(a|pic)="[^"]*" /g, '');
    expect(namespaces).not.toContain('xmlns:a=');
    const { part, id } = open(markup, 'document', namespaces);
    const next = edited(edited(part, crop(id)), turn(id));
    const again = readOoxmlPart(serializeOoxmlPart(next), part);
    if (!again.ok) throw new Error(again.reason);
    for (const read of [next, again.part]) {
      const drawingId = read === next ? id : drawingIds(read)[0]!;
      const shown = drawingAtomProjection(read, drawingId)!.picture!;
      expect(shown.crop).toMatchObject({ left: 0.1, bottom: 0.2 });
      expect(shown.transform.rotationDegrees).toBe(90);
    }
  });

  test('a header and a text box take the same edits', () => {
    const inChoice = drawing(alternate('wps', picture(), picture('rId2')));
    const box = drawing(
      `<wps:wsp><wps:spPr/><wps:txbx><w:txbxContent><w:p><w:r>${inChoice}</w:r></w:p>` +
        '</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>',
      'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'
    );
    for (const { part, id } of [
      open(inChoice, 'header'),
      inBox(open(box)),
      inBox(open(box, 'header')),
    ]) {
      const next = edited(edited(part, crop(id)), turn(id));
      const shown = drawingAtomProjection(next, id)!.picture!;
      expect(shown.crop).toMatchObject({ left: 0.1, bottom: 0.2 });
      expect(shown.transform.rotationDegrees).toBe(90);
    }
  });

  test('a turn in the choice of the graphic data reads as the page paints it', () => {
    const turned = picture('rId1').replace('<a:xfrm>', '<a:xfrm rot="10800000" flipH="1">');
    const { part, id } = open(drawing(alternate('wps', turned, picture('rId2'))));
    expect(drawingAtomProjection(part, id)!.picture!.transform).toMatchObject({
      rotationDegrees: 180,
      flipHorizontal: true,
    });
  });
});

describe('a picture with nothing to change', () => {
  const model = '<am3d:model3d/>';
  const cases = {
    'a fallback in the graphic data': drawing(alternate('am3d', model, picture('rId2'))),
    'a fallback drawing': alternate('am3d', drawing(model, 'urn:model'), drawing(picture('rId2'))),
  };
  const nested = alternate('wps', alternate('wps', XFRM, XFRM), alternate('wps', XFRM, XFRM));
  for (const [name, transform] of [
    ['alternate content', alternate('wps', XFRM, XFRM)],
    ['nested alternate content', nested],
  ] as const)
    test(`a transform in ${name} refuses a turn, and the crop still works`, () => {
      const properties = `<pic:spPr>${transform}${GEOMETRY}</pic:spPr>`;
      const { part, id } = open(drawing(picture('rId1', properties)));
      expect(applyTreeOp(part, turn(id))).toMatchObject({
        ok: false,
        reason: 'not-a-picture-drawing',
      });
      expect(serializeOoxmlPart(edited(part, crop(id)))).toContain('<a:srcRect');
    });

  test('alternate content without a transform does not stop a turn', () => {
    const fill = alternate('wps', '<a:noFill/>', '<a:noFill/>');
    for (const own of [XFRM, '']) {
      const properties = `<pic:spPr>${own}${fill}${GEOMETRY}</pic:spPr>`;
      const { part, id } = open(drawing(picture('rId1', properties)));
      const xml = serializeOoxmlPart(edited(part, turn(id)));
      expect(xml.match(/<a:xfrm rot="5400000">/g)).toHaveLength(1);
      expect(xml.indexOf('<a:xfrm')).toBeLessThan(xml.indexOf('<mc:AlternateContent'));
    }
  });

  test('a new image keeps the prefix that the document binds to relationships', () => {
    const markup = drawing(picture().replace('r:embed', 'rel:embed'));
    const namespaces = NS.replace('xmlns:r=', 'xmlns:rel=') + ' xmlns:r="urn:other"';
    const { part, id } = open(markup, 'document', namespaces);
    const xml = serializeOoxmlPart(edited(part, replace(id)));
    expect(xml).toMatch(/<a:blip [^>]*rel:embed="/);
    expect(xml).not.toContain('r:embed="rId1"');
  });

  for (const [name, markup] of Object.entries(cases)) {
    test(`${name} refuses content edits and takes a new size`, () => {
      const { part, id } = open(markup);
      expect(drawingAtomProjection(part, id)?.picture).not.toBeNull();
      for (const op of [turn(id), crop(id), replace(id)])
        expect(applyTreeOp(part, op)).toMatchObject({ ok: false, reason: 'not-a-picture-drawing' });
      expect(serializeOoxmlPart(edited(part, resize(id)))).toContain('cx="300" cy="400"');
    });
  }
});
