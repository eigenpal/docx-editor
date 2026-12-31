import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { OoxmlNode } from '../../store/index.ts';
import { PNG_1X1 } from './image-decode-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const cleaners: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleaners.splice(0)) clean();
});

const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';

interface PictureOptions {
  /** Where the document binds `r:`. */
  readonly bindR?: 'root' | 'picture';
  /** The children of `wp:docPr`. */
  readonly docPr?: string;
  readonly wrap?: (drawing: string) => string;
}

/** A picture whose `a:` prefix is bound only on `a:graphic`. */
function pictureDocx({
  bindR = 'root',
  docPr = '',
  wrap = (drawing) => drawing,
}: PictureOptions = {}): Uint8Array {
  const r = ` xmlns:r="${R}"`;
  const graphic =
    `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}"${bindR === 'picture' ? r : ''}>` +
    '<pic:nvPicPr><pic:cNvPr id="0" name="p.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId5"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>';
  const drawing =
    '<w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/>' +
    `<wp:docPr id="1" name="Picture 1">${docPr}</wp:docPr>` +
    `<wp:cNvGraphicFramePr/>${graphic}</wp:inline></w:drawing>`;
  const document =
    `<w:document xmlns:w="${W}"${bindR === 'root' ? r : ''} xmlns:wp="${WP}" xmlns:mc="${MC}">` +
    `<w:body><w:p><w:r>${wrap(drawing)}</w:r></w:p></w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId5" Type="${R}/image" Target="media/p.png"/></Relationships>`
    ),
    'word/media/p.png': PNG_1X1,
    'word/document.xml': strToU8(document),
  });
}

function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes });
  cleaners.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

function selectPicture(editor: DocxEditorInstance): void {
  const surface = editor.surface!;
  const ids: string[] = [];
  const walk = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    // A run shows its drawing as one object, which alternate content can wrap.
    if (node.localName === 'drawing' || node.localName === 'AlternateContent') ids.push(node.id);
    for (const child of node.children) walk(child);
  };
  walk(surface.session.part().root);
  surface.selectDrawing(ids[0]!, surface.session.paragraphIds()[0]!);
}

const URL_A = 'https://example.com/';
const URL_B = 'https://example.org/';
const EXT_LST = `<a:extLst xmlns:a="${A}"><a:ext uri="{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236}"/></a:extLst>`;
const inChoice = (drawing: string) =>
  `<mc:AlternateContent><mc:Choice xmlns:wps="${WPS}" Requires="wps">${drawing}</mc:Choice>` +
  '<mc:Fallback><w:t>p</w:t></mc:Fallback></mc:AlternateContent>';

const DOCUMENTS: readonly (readonly [string, PictureOptions])[] = [
  ['binds a: on a:graphic', {}],
  ['binds r: only inside the picture', { bindR: 'picture' }],
  ['holds the picture in alternate content', { wrap: inChoice }],
  ['has a link without a target', { bindR: 'picture', docPr: `<a:hlinkClick xmlns:a="${A}"/>` }],
  ['has an extension list on the picture', { docPr: EXT_LST }],
];

const link = (editor: DocxEditorInstance, hyperlink: string | null) =>
  editor.exec({ type: 'setImageProperties', hyperlink });

const savedXml = async (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);

for (const [name, options] of DOCUMENTS) {
  test(`a picture takes a link that survives reopen when the document ${name}`, async () => {
    const editor = mount(pictureDocx(options));
    selectPicture(editor);
    expect(link(editor, URL_A)).toMatchObject({ ok: true });
    expect(editor.getSelectedImage()?.hyperlink).toBe(URL_A);

    const reopened = mount(new Uint8Array(await editor.save()));
    selectPicture(reopened);
    expect(reopened.getSelectedImage()?.hyperlink).toBe(URL_A);

    // Change, remove, and undo: each step reads the link that is there.
    expect(link(reopened, URL_B)).toMatchObject({ ok: true });
    expect(reopened.getSelectedImage()?.hyperlink).toBe(URL_B);
    expect(link(reopened, null)).toMatchObject({ ok: true });
    expect(await savedXml(reopened)).not.toContain('hlinkClick');
    expect(reopened.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(await savedXml(reopened)).toContain('hlinkClick');
  });
}

// CT_NonVisualDrawingProps is a sequence: `hlinkClick`, `hlinkHover`, `extLst`.
test('a new link comes before the extension list of the picture', async () => {
  const editor = mount(pictureDocx({ docPr: EXT_LST }));
  selectPicture(editor);
  expect(link(editor, URL_A)).toMatchObject({ ok: true });
  expect(await savedXml(editor)).toMatch(/<wp:docPr [^>]*><a:hlinkClick [^>]*\/><a:extLst/);
});

const TOO_LONG = `https://example.com/${'a'.repeat(2048)}`;
for (const address of ['', 'example', '#place', 'javascript:alert(1)', TOO_LONG]) {
  test(`can and exec refuse the picture link "${address.slice(0, 24)}" for one reason`, () => {
    const editor = mount(pictureDocx());
    selectPicture(editor);
    const refusal = {
      ok: false,
      code: 'invalidArgs',
      reason: 'the picture link is not an absolute address with an allowed scheme',
    } as const;
    expect(editor.can({ type: 'setImageProperties', hyperlink: address })).toMatchObject(refusal);
    expect(link(editor, address)).toMatchObject(refusal);
  });
}

test('a refused edit leaves no relationship for its link', () => {
  const editor = mount(pictureDocx());
  selectPicture(editor);
  const relationships = () =>
    editor.surface!.session.currentPackage().relationships.get('/word/document.xml');
  const before = relationships();
  const edit = { type: 'setImageProperties', hyperlink: 'https://example.com/', alt: 'a\u0001' };
  expect(editor.exec(edit as Parameters<typeof editor.exec>[0]).ok).toBe(false);
  expect(relationships()).toEqual(before!);
});
