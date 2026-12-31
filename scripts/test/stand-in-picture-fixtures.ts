// A document with one picture, which can stand in for an object the editor does not draw
// (`mc:Fallback`, ECMA-376 Part 3, 7.7). The React and Vue image dialog tests share it.
import { strToU8, zipSync } from 'fflate';
import {
  validateRasterHeader,
  type DocxEditorInstance,
  type ImageDecodePort,
} from '@docx-editor.dev/core/editor';

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (char) => char.charCodeAt(0)
);

/**
 * Text, a one inch picture, and text. With `standsIn`, the picture comes from `mc:Fallback`.
 * `sizeEmu` is another width and height. With `floating`, the picture is 100 points from the left
 * and 50 points from the top of the page. With `aspectLocked`, its frame holds `noChangeAspect`
 * (`a:graphicFrameLocks`, ECMA-376 Part 1, 20.1.2.2.19).
 */
export function pictureDocument(
  standsIn: boolean,
  sizeEmu = 914_400,
  floating = false,
  aspectLocked = false
): Uint8Array {
  const [start, wrap, end] = floating
    ? [
        '<wp:anchor behindDoc="0" simplePos="0" relativeHeight="1" locked="0" layoutInCell="1" ' +
          'allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
          '<wp:positionH relativeFrom="page"><wp:posOffset>1270000</wp:posOffset></wp:positionH>' +
          '<wp:positionV relativeFrom="page"><wp:posOffset>635000</wp:posOffset></wp:positionV>',
        '<wp:wrapNone/>',
        '</wp:anchor>',
      ]
    : ['<wp:inline>', '', '</wp:inline>'];
  const picture =
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>';
  const graphic = standsIn
    ? '<mc:AlternateContent><mc:Choice Requires="am3d"><am3d:model3d/></mc:Choice>' +
      `<mc:Fallback>${picture}</mc:Fallback></mc:AlternateContent>`
    : picture;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="png" ContentType="image/png"/>` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" ` +
        `Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" ` +
        `Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/media/image1.png': PNG,
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
        `xmlns:wp="${DRAWING}/wordprocessingDrawing" xmlns:a="${DRAWING}/main" ` +
        `xmlns:pic="${DRAWING}/picture" xmlns:r="${OFFICE}" ` +
        'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
        'xmlns:am3d="http://schemas.microsoft.com/office/drawing/2017/model3d"><w:body><w:p>' +
        '<w:r><w:t>before</w:t></w:r><w:r><w:drawing>' +
        `${start}<wp:extent cx="${sizeEmu}" cy="${sizeEmu}"/>${wrap}` +
        '<wp:docPr id="1" name="Picture"/>' +
        (aspectLocked
          ? '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
          : '') +
        `<a:graphic><a:graphicData uri="${DRAWING}/picture">${graphic}</a:graphicData></a:graphic>` +
        `${end}</w:drawing></w:r>` +
        '<w:r><w:t>after</w:t></w:r></w:p></w:body></w:document>'
    ),
  });
}

/** Reads the size from the image header: the test DOM has no image decoder. */
export const headerDecodePort: ImageDecodePort = Object.freeze({
  async decode(bytes: Uint8Array, mime: string) {
    const header = validateRasterHeader(bytes, mime as 'image/png');
    if (!header) throw new Error('invalid image');
    const { pixelWidth, pixelHeight } = header;
    return Object.freeze({ pixelWidth, pixelHeight, dpiX: 96, dpiY: 96 });
  },
});

/** Selects the picture when the editor is ready, and waits for its image. */
export async function selectPicture(current: () => DocxEditorInstance | undefined) {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  for (let attempt = 0; attempt < 50 && !current()?.surface; attempt++) await tick();
  const editor = current()!;
  const at = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 6 };
  editor.surface!.setSelection({ anchor: at, head: at });
  const floating = editor.surface!.layout().pages[0]!.anchoredDrawings?.[0];
  if (floating) editor.surface!.selectDrawing(floating.drawingNodeId, floating.anchorParagraphId);
  for (let attempt = 0; attempt < 50 && !editor.getSelectedImage()?.intrinsic; attempt++) {
    editor.surface!.layout();
    await tick();
  }
}
