// A body paragraph that anchors one text box whose story is: a paragraph, a 2x2 table, and a
// paragraph. The box is a DrawingML shape (`wps:txbx`) or a VML shape (`v:textbox`); both hold
// the same `w:txbxContent` (CT_TxbxContent, ECMA-376 Part 1, 20.4.2.38).

import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const V = 'urn:schemas-microsoft-com:vml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const EMU = 12700;

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;

/** The story; cell texts are `XA1`, `XB1`, `XA2`, `XB2`, around `XBefore` and `XAfter`. */
export function boxStory(): string {
  return (
    p('XBefore') +
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `<w:tr>${tc('XA1')}${tc('XB1')}</w:tr><w:tr>${tc('XA2')}${tc('XB2')}</w:tr></w:tbl>` +
    p('XAfter')
  );
}

export function drawingBoxRun(story = boxStory(), bodyProperties = '<wps:bodyPr/>'): string {
  return (
    `<w:r><w:drawing xmlns:wp="${WP}" xmlns:a="${A}"><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    `<wp:positionV relativeFrom="margin"><wp:posOffset>${100 * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${300 * EMU}" cy="${200 * EMU}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
    `<wp:docPr id="7" name="Box"/><a:graphic><a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr txBox="1"/>` +
    `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${300 * EMU}" cy="${200 * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>` +
    `<wps:txbx><w:txbxContent>${story}</w:txbxContent></wps:txbx>${bodyProperties}</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`
  );
}

export function vmlBoxRun(story = boxStory()): string {
  return (
    `<w:r><w:pict><v:rect xmlns:v="${V}" style="position:absolute;margin-left:200pt;margin-top:0;width:300pt;` +
    'height:200pt;z-index:1;mso-position-horizontal-relative:page" fillcolor="#ccecff">' +
    `<v:textbox><w:txbxContent>${story}</w:txbxContent></v:textbox></v:rect></w:pict></w:r>`
  );
}

/** `run` goes in the first body paragraph; `after` follows it in the body. */
export function boxTableDocx(run: string, after = p('Body two')): Uint8Array {
  const ns = `xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}" xmlns:v="${V}"`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document ${ns}><w:body><w:p><w:r><w:t>body</w:t></w:r>${run}</w:p>${after}</w:body></w:document>`
    ),
  });
}
