import { strToU8, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);
const EMU = 12_700;

/** The picture is this wide and high, in points. */
export const PICTURE_PT = 30;

/** A floating picture run (wp:anchor, CT_Anchor, ECMA-376 Part 1, 20.4.2.3), offsets in points. */
export function floatingPicture({
  x = 0,
  y = 0,
  relativeToH = 'column',
  relativeToV = 'paragraph',
  align,
}: {
  x?: number;
  y?: number;
  relativeToH?: string;
  relativeToV?: string;
  align?: string;
} = {}): string {
  const size = PICTURE_PT * EMU;
  const across = align
    ? `<wp:align>${align}</wp:align>`
    : `<wp:posOffset>${x * EMU}</wp:posOffset>`;
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1" relativeHeight="1">' +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${relativeToH}">${across}</wp:positionH>` +
    `<wp:positionV relativeFrom="${relativeToV}"><wp:posOffset>${y * EMU}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${size}" cy="${size}"/><wp:wrapNone/><wp:docPr id="1" name="Picture"/>` +
    `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/>` +
    '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/><a:stretch><a:fillRect/>' +
    `</a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="${size}" cy="${size}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

/** A paragraph of `lines` lines, 20 points each. `left` and `right` are its indents, in points. */
export const block = (
  text: string,
  { run = '', lines = 1, sectPr = '', left = 0, right = 0 } = {}
): string =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/>' +
  `<w:ind w:left="${left * 20}" w:right="${right * 20}"/>${sectPr}</w:pPr>${run}` +
  Array.from(
    { length: lines },
    (_, i) => `<w:r>${i > 0 ? '<w:br/>' : ''}<w:t>${text}</w:t></w:r>`
  ).join('') +
  '</w:p>';

export const COLUMN_BREAK = '<w:r><w:br w:type="column"/></w:r>';

/** A 400 point square page. `left` and `right` are its side margins, in points. */
export const section = (inside: string, { left = 40, right = 40 } = {}): string =>
  `<w:sectPr>${inside.includes('<w:type') ? '<w:type w:val="continuous"/>' : ''}` +
  '<w:pgSz w:w="8000" w:h="8000"/>' +
  `<w:pgMar w:top="800" w:left="${left * 20}" w:right="${right * 20}" w:bottom="800" w:header="0" w:footer="0" w:gutter="0"/>` +
  `${inside.replace(/<w:type[^>]*>/, '')}</w:sectPr>`;

/** Two columns of 150 points with a 20 point gap, on the default margins. */
export const TWO_COLUMNS = '<w:cols w:num="2" w:space="400"/>';

/** A document with one picture part that `floatingPicture` shows. `settings` goes first in w:settings. */
export function columnDocument(body: string, settings = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdImg" Type="${R}/image" Target="media/image.png"/>` +
        `<Relationship Id="rIdSet" Type="${R}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}">${settings}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`
    ),
    'word/media/image.png': PNG_1X1,
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:wp="${WP}"><w:body>${body}</w:body></w:document>`
    ),
  });
}
