// `mc:Choice` and `mc:Fallback` (ECMA-376 Part 3, 7.6 and 7.7) can hold the same picture, each in
// a `w:drawing` (Part 1, 17.3.3.9). An edit of the shown picture leaves both the same picture.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  validateOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';

type Picture = { crop?: string; xfrm?: string };
const graphic = ({ crop = '', xfrm = '' }: Picture = {}) =>
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip r:embed="rId1"/>${crop}<a:stretch><a:fillRect/></a:stretch>` +
  `</pic:blipFill><pic:spPr><a:xfrm${xfrm}><a:off x="0" y="0"/><a:ext cx="100" cy="200"/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>';
const inline = (picture?: Picture) =>
  '<w:drawing><wp:inline><wp:extent cx="100" cy="200"/><wp:docPr id="1" name="p"/>' +
  `${graphic(picture)}</wp:inline></w:drawing>`;
const floating = (picture?: Picture) =>
  '<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="page"><wp:posOffset>1000</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="page"><wp:posOffset>2000</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="100" cy="200"/><wp:wrapNone/><wp:docPr id="1" name="p"/>' +
  `${graphic(picture)}</wp:anchor></w:drawing>`;
const alternate = (choice: string, fallback: string) =>
  `<mc:AlternateContent><mc:Choice Requires="wps">${choice}</mc:Choice>` +
  `<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

function open(markup: string): { part: OoxmlPart; id: string } {
  const read = readOoxmlPart(
    `<w:document ${NS}><w:body><w:p><w:r><w:t>A</w:t></w:r><w:r>${markup}</w:r></w:p></w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!read.ok) throw new Error(read.reason);
  let id = '';
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || id) return;
    if (node.localName === 'AlternateContent') id = node.id;
    else node.children.forEach(visit);
  };
  visit(read.part.root);
  return { part: read.part, id };
}

type Op = Parameters<typeof applyTreeOp>[1];
const crop = (drawingNodeId: string): Op => ({
  op: 'cropDrawing',
  drawingNodeId,
  crop: { left: 10_000, top: 0, right: 0, bottom: 20_000 },
});
const resize = (drawingNodeId: string): Op => ({
  op: 'resizeDrawing',
  drawingNodeId,
  extentEmu: { cx: 300, cy: 400 },
});
const turn = (drawingNodeId: string): Op => ({
  op: 'transformDrawing',
  drawingNodeId,
  action: 'rotateCW',
});
const wrap = (drawingNodeId: string, target: 'inline' | 'square'): Op => ({
  op: 'setDrawingWrap',
  drawingNodeId,
  wrap: target,
});
const move = (drawingNodeId: string): Op => ({
  op: 'positionDrawing',
  drawingNodeId,
  position: { horizontalEmu: 5000, verticalEmu: 6000 },
});

/** The markup of the two branches after `ops`. */
function branches(part: OoxmlPart, ops: readonly Op[]): [string, string] {
  const next = ops.reduce((current, op) => {
    const result = applyTreeOp(current, op);
    if (!result.ok) throw new Error(`${op.op}: ${result.reason}`);
    expect(validateOoxmlPart(result.part).ok).toBe(true);
    return result.part;
  }, part);
  const xml = serializeOoxmlPart(next);
  // A saved file opens again with the same markup.
  const again = readOoxmlPart(xml, next);
  if (!again.ok) throw new Error(again.reason);
  expect(serializeOoxmlPart(again.part)).toBe(xml);
  return [
    /<mc:Choice[^>]*>(.*)<\/mc:Choice>/.exec(xml)?.[1] ?? '',
    /<mc:Fallback>(.*)<\/mc:Fallback>/.exec(xml)?.[1] ?? '',
  ];
}

describe('the copy of a picture in mc:Fallback', () => {
  const edits: Record<string, (id: string) => Op[]> = {
    'a crop with its new size': (id) => [crop(id), resize(id)],
    'a turn': (id) => [turn(id)],
    'a new position': (id) => [move(id)],
    'a wrap that needs new elements': (id) => [wrap(id, 'square')],
    'a move into the line': (id) => [wrap(id, 'inline')],
    'all of them': (id) => [crop(id), turn(id), resize(id), move(id), wrap(id, 'square')],
  };
  for (const [name, ops] of Object.entries(edits)) {
    test(`takes ${name}`, () => {
      const { part, id } = open(alternate(floating(), floating()));
      const before = branches(part, [])[0];
      const [shown, copy] = branches(part, ops(id));
      expect(shown).not.toBe(before);
      expect(copy).toBe(shown);
    });
  }

  test('of a picture in the line takes a wrap', () => {
    const { part, id } = open(alternate(inline(), inline()));
    const [shown, copy] = branches(part, [wrap(id, 'square')]);
    expect(shown).toContain('<wp:anchor');
    expect(copy).toBe(shown);
  });

  test('that is in the line takes a crop, and no position', () => {
    const { part, id } = open(alternate(floating(), inline()));
    const [shown, copy] = branches(part, [crop(id), move(id)]);
    expect(shown).toContain('<wp:posOffset>5000</wp:posOffset>');
    expect(copy).toContain('<a:srcRect b="20000" l="10000" r="0" t="0"/>');
    expect(copy).toContain('<wp:inline');
  });

  // The file can store an image that is cut already as the copy. A second cut makes it wrong.
  for (const [name, other] of [
    ['crop', { crop: '<a:srcRect l="5000"/>' }],
    ['negative crop', { crop: '<a:srcRect l="-5000"/>' }],
    ['turn', { xfrm: ' rot="5400000"' }],
    ['flip', { xfrm: ' flipH="1"' }],
  ] as const)
    test(`stays as it is when it has another ${name}`, () => {
      const { part, id } = open(alternate(floating(), floating(other)));
      const before = branches(part, [])[1];
      const [shown, copy] = branches(part, [crop(id), turn(id), move(id)]);
      expect(shown).toContain('<a:srcRect');
      expect(copy).toBe(before);
    });

  test('takes an edit when it writes the default values and the shown picture does not', () => {
    const same = { crop: '<a:srcRect l="0" b="0"/>', xfrm: ' rot="0" flipH="false"' };
    const { part, id } = open(alternate(floating(), floating(same)));
    expect(branches(part, [crop(id)])[1]).toContain('l="10000"');
  });

  test('takes an edit when it writes the same view in another notation', () => {
    const shown = { crop: '<a:srcRect l="5000"/>', xfrm: ' rot="16200000"' };
    const same = { crop: '<a:srcRect l="5%"/>', xfrm: ' rot="-5400000"' };
    const { part, id } = open(alternate(floating(shown), floating(same)));
    expect(branches(part, [crop(id)])[1]).toContain('l="10000"');
  });

  test('stays as it is when the fallback holds more than the picture', () => {
    const { part, id } = open(alternate(floating(), `${floating()}<w:t>note</w:t>`));
    const before = branches(part, [])[1];
    expect(branches(part, [crop(id)])[1]).toBe(before);
  });

  test('takes a new title and description, and keeps its own name', () => {
    const { part, id } = open(alternate(floating(), floating()));
    const metadata: Op = {
      op: 'setDrawingMetadata',
      drawingNodeId: id,
      title: 'Plan',
      description: 'A plan of the house',
    };
    const [shown, copy] = branches(part, [metadata]);
    expect(shown).toContain('descr="A plan of the house"');
    expect(copy).toBe(shown);
  });

  test('that is in the line does not float to 0, 0 when a floating picture gets a wrap', () => {
    const { part, id } = open(alternate(floating(), inline()));
    const before = branches(part, [])[1];
    const [shown, copy] = branches(part, [wrap(id, 'square')]);
    expect(shown).toContain('<wp:wrapSquare');
    expect(copy).toBe(before);
  });

  test('stays as it is when its own lock refuses the edit', () => {
    const lock =
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks noResize="1"/></wp:cNvGraphicFramePr><a:graphic>';
    const { part, id } = open(alternate(floating(), floating().replace('<a:graphic>', lock)));
    const before = branches(part, [])[1];
    const [shown, copy] = branches(part, [resize(id)]);
    expect(shown).toContain('<wp:extent cx="300" cy="400"/>');
    expect(copy).toBe(before);
  });

  test('takes an edit when the page does not show the first choice', () => {
    const { part, id } = open(
      alternate(floating(), floating()).replace(
        '<mc:Choice',
        '<mc:Choice xmlns:x="urn:not-known" Requires="x"><w:t>new</w:t></mc:Choice><mc:Choice'
      )
    );
    const result = applyTreeOp(part, crop(id));
    if (!result.ok) throw new Error(result.reason);
    const xml = serializeOoxmlPart(result.part);
    expect(xml).toContain('<w:t>new</w:t>');
    expect(xml.match(/<a:srcRect /g)).toHaveLength(2);
  });

  test('in VML stays as it is, and a delete removes it', () => {
    const { part, id } = open(alternate(floating(), '<w:pict/>'));
    expect(branches(part, [crop(id)])[1]).toBe('<w:pict/>');
    const result = applyTreeOp(part, { op: 'deleteDrawing', drawingNodeId: id });
    if (!result.ok) throw new Error(result.reason);
    expect(serializeOoxmlPart(result.part)).not.toContain('w:pict');
  });

  test('goes with the picture that a delete removes', () => {
    const { part, id } = open(alternate(floating(), floating()));
    const result = applyTreeOp(part, { op: 'deleteDrawing', drawingNodeId: id });
    if (!result.ok) throw new Error(result.reason);
    expect(validateOoxmlPart(result.part).ok).toBe(true);
    const xml = serializeOoxmlPart(result.part);
    expect(xml).not.toContain('AlternateContent');
    expect(xml).not.toContain('pic:pic');
    expect(xml).toContain('<w:t>A</w:t>');
  });
});
