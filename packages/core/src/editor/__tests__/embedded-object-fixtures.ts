// Fixtures for the embedded object editor tests (issue 2249): synthetic DOCX packages that hold
// `w:object` markup (ECMA-376 Part 1, 17.3.3.19) and plain pictures.
import { strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { validateRasterHeader, type ImageDecodePort } from '../../store/package/image-resources.ts';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { stubReviewModule } from './review-test-module.ts';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const NS =
  `xmlns:w="${W}" xmlns:r="${R}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
  'xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

// 1x1 and 2x1 PNGs.
export const PNG_A = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);
export const PNG_B = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAAAAAA7ezzkAAAADElEQVR4nGNgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'
  ),
  (c) => c.charCodeAt(0)
);
export const compoundFile = (fill: number) => {
  const bytes = new Uint8Array(1024).fill(fill);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return bytes;
};
export const OLD_DATA = compoundFile(1);
export const NEW_DATA = compoundFile(2);

export const decodePort: ImageDecodePort = Object.freeze({
  async decode(bytes, mime) {
    const header = validateRasterHeader(bytes, mime);
    if (!header) throw new Error('invalid image');
    return { pixelWidth: header.pixelWidth, pixelHeight: header.pixelHeight, dpiX: 96, dpiY: 96 };
  },
});

export const vmlObject = (preview = 'rPrev', data = 'rOle', type = 'Embed') =>
  '<w:object w:dxaOrig="2400" w:dyaOrig="1200">' +
  '<v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:120pt;height:60pt" o:ole="" alt="Figures">' +
  `<v:imagedata r:id="${preview}" o:title="Report"/></v:shape>` +
  `<o:OLEObject Type="${type}" ProgID="Package" ShapeID="_x0000_i1025" DrawAspect="Icon" ObjectID="_1000000001" r:id="${data}"/>` +
  '</w:object>';
export const drawingObject =
  '<w:object w:dxaOrig="2400" w:dyaOrig="1200"><w:drawing><wp:inline>' +
  '<wp:extent cx="1524000" cy="762000"/><wp:docPr id="7" name="Object" descr="Drawn"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rPrev"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="1524000" cy="762000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>' +
  '<w:objectEmbed w:drawAspect="content" r:id="rOle" w:progId="Package" w:shapeId="7"/></w:object>';
export const picture =
  '<w:drawing><wp:inline><wp:extent cx="1524000" cy="762000"/><wp:docPr id="9" name="Picture"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rPrev"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="1524000" cy="762000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';

export const run = (inner: string) => `<w:r>${inner}</w:r>`;
export const text = (value: string) => run(`<w:t xml:space="preserve">${value}</w:t>`);

export interface DocxOptions {
  readonly link?: boolean;
  readonly extraRels?: string;
  /** The data relationship in place of the default Embedded Object part. */
  readonly ole?: string;
  /** More `[Content_Types].xml` entries. */
  readonly types?: string;
  /** More package parts, or `undefined` to leave a default one out. */
  readonly parts?: Record<string, Uint8Array | undefined>;
  /** Runs of a default header, whose relationships mirror the document's. */
  readonly header?: readonly string[];
  /** Leave out the text around the runs, so they start and end the paragraph. */
  readonly bare?: boolean;
  /** Put the paragraph in a one-cell table. */
  readonly table?: boolean;
  /** More body paragraphs after the first one. */
  readonly paragraphs?: string;
}

export function docx(runs: readonly string[], options: DocxOptions = {}) {
  const sectPr = options.header
    ? '<w:sectPr><w:headerReference w:type="default" r:id="rHdr"/></w:sectPr>'
    : '';
  const inner = options.bare
    ? runs.map(run).join('')
    : `${text('Before ')}${runs.map(run).join('')}${text(' after')}`;
  const paragraph = `<w:p>${inner}</w:p>`;
  const body =
    (options.table
      ? '<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>' +
        `${paragraph}</w:tc></w:tr></w:tbl><w:p/>`
      : paragraph) +
    (options.paragraphs ?? '') +
    sectPr;
  const ole =
    options.ole ??
    (options.link
      ? `<Relationship Id="rOle" Type="${R}/oleObject" Target="file:///C:/book.bin" TargetMode="External"/>`
      : `<Relationship Id="rOle" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/>`);
  const mediaRels = `<Relationship Id="rPrev" Type="${R}/image" Target="media/image1.png"/>${ole}`;
  const header = options.header
    ? {
        'word/header1.xml': strToU8(
          `<w:hdr ${NS}><w:p>${options.header.map(run).join('')}</w:p></w:hdr>`
        ),
        'word/_rels/header1.xml.rels': strToU8(
          `<Relationships xmlns="${REL}">${mediaRels}</Relationships>`
        ),
      }
    : {};
  const files: Record<string, Uint8Array | undefined> = {
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
        '<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>' +
        (options.header
          ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
          : '') +
        (options.types ?? '') +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(`<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">${mediaRels}${
        options.header ? `<Relationship Id="rHdr" Type="${R}/header" Target="header1.xml"/>` : ''
      }${options.extraRels ?? ''}</Relationships>`
    ),
    'word/media/image1.png': PNG_A,
    ...(options.link ? {} : { 'word/embeddings/oleObject1.bin': OLD_DATA }),
    ...header,
    ...options.parts,
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(files).filter((entry): entry is [string, Uint8Array] => !!entry[1])
    )
  );
}

export const open = (bytes: Uint8Array, config: { fieldResults?: 'editable' } = {}) =>
  createDocxEditor({
    container: document.createElement('div'),
    document: bytes,
    imageDecodePort: decodePort,
    author: 'Reviewer',
    modules: [stubReviewModule()],
    ...config,
  });

export const replacement = (overrides: Record<string, unknown> = {}) =>
  ({
    type: 'replaceEmbeddedObject',
    preview: { data: PNG_B, mime: 'image/png' },
    data: NEW_DATA,
    ...overrides,
  }) as const;

export async function saved(editor: DocxEditorInstance) {
  return unzipSync(new Uint8Array(await editor.save()));
}

export const firstId = (editor: DocxEditorInstance) =>
  editor.query({ type: 'embeddedObjects' })[0]!.drawingNodeId;

/** The drawing nodes of the main story, in document order, with their paragraph ids. */
export function drawingsOf(editor: DocxEditorInstance) {
  const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
  const found: { id: string; paragraphId: string; picture: boolean }[] = [];
  const walk = (node: OoxmlNode, paragraphId: string) => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'drawing')
      found.push({ id: node.id, paragraphId, picture: JSON.stringify(node).includes('"blip"') });
    for (const child of node.children)
      walk(child, node.kind === 'paragraph' ? node.id : paragraphId);
  };
  walk(part.root, '');
  return found;
}

/** Close the current run, put `inner` in a run inside `open`/`close`, and reopen a run. */
export const wrapped = (open: string, close: string, inner: string) =>
  `</w:r>${open}<w:r>${inner}</w:r>${close}<w:r>`;

/** `inner` as the result of a complex field (`w:fldChar`, ECMA-376 Part 1, 17.16.18). */
export const inField = (instruction: string, inner: string) =>
  `<w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText>` +
  `</w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r>${inner}</w:r><w:r><w:fldChar w:fldCharType="end"/>`;

/** A DrawingML shape (`wps:wsp`) with a VML fallback, as most files carry shapes. */
export const shape =
  '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="635000" cy="254000"/>' +
  '<wp:docPr id="31" name="Shape"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="254000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing>' +
  '</mc:Choice><mc:Fallback><w:pict><v:rect style="width:50pt;height:20pt"/></w:pict></mc:Fallback>' +
  '</mc:AlternateContent>';

/** A VML shape that is not an object (`w:pict`, ECMA-376 Part 4, 14.3.2.2). */
export const vmlShape = '<w:pict><v:rect style="width:50pt;height:20pt"/></w:pict>';
