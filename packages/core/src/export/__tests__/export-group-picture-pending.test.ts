// A `wpg:wgp` group can hold several picture members. Each member's `a:blip` (CT_Blip,
// ECMA-376 Part 1, 20.1.8.13) resolves as its own layer resource. An export layout waits
// until the group's own resource and every layer resource settle, so it never paints the
// group with a layer still pending.

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openDocumentForExport } from '../export-session.ts';
import { forEachSemanticDrawing } from '../../layout/semantic-record-queries.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  ),
  (char) => char.charCodeAt(0)
);
// A vector picture: the export sizes a raster from its header during layout, but an SVG
// picture settles only after an asynchronous read.
const SVG = strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');

function member(id: number, relationshipId: string, x: number): string {
  return (
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${relationshipId}"/><a:stretch/></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
  );
}

function groupDrawing(): string {
  return (
    '<w:drawing><wp:inline><wp:extent cx="1828800" cy="914400"/><wp:docPr id="1" name="Group 1"/>' +
    `<a:graphic><a:graphicData uri="${WPG}"><wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr>` +
    '<a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/>' +
    '<a:chOff x="0" y="0"/><a:chExt cx="2000" cy="1000"/></a:xfrm></wpg:grpSpPr>' +
    `${member(2, 'rFast', 0)}${member(3, 'rSlow', 1000)}</wpg:wgp></a:graphicData></a:graphic>` +
    '</wp:inline></w:drawing>'
  );
}

const NAMESPACES =
  `xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" ` +
  `xmlns:r="${R}" xmlns:wpg="${WPG}"`;
const IMAGE_RELATIONSHIPS =
  `<Relationship Id="rFast" Type="${R}/image" Target="media/fast.png"/>` +
  `<Relationship Id="rSlow" Type="${R}/image" Target="media/slow.svg"/>`;

function groupDocx(): Uint8Array {
  const group = groupDrawing();
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Default Extension="svg" ContentType="image/svg+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rDoc" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">${IMAGE_RELATIONSHIPS}</Relationships>`
    ),
    'word/media/fast.png': PNG_1X1,
    'word/media/slow.svg': SVG,
    'word/document.xml': strToU8(
      `<w:document ${NAMESPACES}><w:body><w:p><w:r>${group}</w:r></w:p>` +
        '<w:p><w:r><w:t>After the group</w:t></w:r></w:p></w:body></w:document>'
    ),
  });
}

/** The same group in the default header (`w:headerReference`, CT_HdrFtrRef, 17.10.5). */
function headerGroupDocx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Default Extension="svg" ContentType="image/svg+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rDoc" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/_rels/header1.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">${IMAGE_RELATIONSHIPS}</Relationships>`
    ),
    'word/media/fast.png': PNG_1X1,
    'word/media/slow.svg': SVG,
    'word/header1.xml': strToU8(
      `<w:hdr ${NAMESPACES}><w:p><w:r>${groupDrawing()}</w:r></w:p></w:hdr>`
    ),
    'word/document.xml': strToU8(
      `<w:document ${NAMESPACES}><w:body><w:p><w:r><w:t>Body text</w:t></w:r></w:p>` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rHeader"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
  });
}

test('a header group shows a picture layer that settles after its own picture', async () => {
  // The header story is laid out again only when its drawing token moves. The group's own
  // picture is ready in the first layout, so only the layer's settlement moves the token.
  const opened = openDocumentForExport(headerGroupDocx());
  if (!opened.ok) throw new Error(String(opened.reason));
  try {
    const layout = await opened.session.layout();
    const groups: { resource: string; layers: string[] }[] = [];
    forEachSemanticDrawing(layout, ({ drawing }) => {
      if (!drawing.groupPictureLayers) return;
      groups.push({
        resource: drawing.resource.kind,
        layers: drawing.groupPictureLayers.map((layer) => layer.resource.kind),
      });
    });
    expect(groups).toEqual([{ resource: 'ready', layers: ['ready'] }]);
  } finally {
    opened.session.dispose();
  }
});

test('an export waits for every picture layer of a group', async () => {
  // The first layout finds the group's own picture, a raster, ready and its vector layer
  // still pending.
  const opened = openDocumentForExport(groupDocx());
  if (!opened.ok) throw new Error(String(opened.reason));
  try {
    const layout = await opened.session.layout();
    const groups: { resource: string; layers: string[] }[] = [];
    forEachSemanticDrawing(layout, ({ drawing }) => {
      if (!drawing.groupPictureLayers) return;
      groups.push({
        resource: drawing.resource.kind,
        layers: drawing.groupPictureLayers.map((layer) => layer.resource.kind),
      });
    });
    // The group shows its first picture; the second is its layer.
    expect(groups).toEqual([{ resource: 'ready', layers: ['ready'] }]);
  } finally {
    opened.session.dispose();
  }
});
