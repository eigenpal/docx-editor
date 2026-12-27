// A copy of a selected drawing never refuses. A shape inside a group copies as a drawing of its
// own, a drawing whose data is missing copies as the placeholder it shows, and a drawing over
// the clipboard's size budget pastes from this page's memory.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { forgetOwnCopies } from '../../store/store/clipboard-own-fragment.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { MAX_COPY_FRAGMENT_BYTES } from '../clipboard-copy-payload.ts';
import { groupMemberBoxes } from '../group-member-selection.ts';
import { DRAWING_CLIPBOARD_SIZE_REASON } from '../surface-drawing-clipboard.ts';
import {
  EMU,
  GROUP,
  GROUP_URI,
  R,
  SOLID,
  anchor,
  documentBytes,
  p,
  text,
} from './shape-selection-fixture.ts';

const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  ),
  (char) => char.charCodeAt(0)
);

const editors: DocxEditorInstance[] = [];
const hosts = new WeakMap<DocxEditorInstance, HTMLElement>();
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  forgetOwnCopies();
  document.body.replaceChildren();
});

async function open(bytes: Uint8Array): Promise<DocxEditorInstance> {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes });
  editors.push(editor);
  hosts.set(editor, container);
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  return editor;
}

const documentXml = async (editor: DocxEditorInstance): Promise<string> =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);

function selectFirst(editor: DocxEditorInstance): string {
  const page = editor.surface!.layout().pages[0]!;
  const inline = page.fragments.flatMap((fragment) =>
    'lines' in fragment ? fragment.lines.flatMap((line) => line.drawings ?? []) : []
  );
  const drawing = [...(page.anchoredDrawings ?? []), ...inline][0]!;
  expect(editor.surface!.selectDrawing(drawing.drawingNodeId, drawing.paragraphId)).toBe(true);
  return drawing.drawingNodeId;
}

function selectMember(editor: DocxEditorInstance, index: number): void {
  const group = selectFirst(editor);
  const boxes = groupMemberBoxes(editor.surface!.session.part(), group)!;
  expect(editor.surface!.selectDrawingMember(boxes[index]!.id)).toBe(true);
}

/** Copy the selection and paste it in the last paragraph of `target`. */
function copyToEnd(
  editor: DocxEditorInstance,
  target = editor
): { text: string; html: string | null } {
  const surface = editor.surface!;
  const refusals = surface.refusalCount();
  expect(editor.can({ type: 'copy' }).ok).toBe(true);
  const flavours = surface.copyFlavours();
  expect(flavours.html).toBeString();
  expect(surface.refusalSince(refusals)).toBeNull();
  caretAtEnd(target);
  const before = target.surface!.refusalCount();
  expect(target.surface!.pasteRich(flavours.text, flavours.html)).toBe(true);
  expect(target.surface!.refusalSince(before)).toBeNull();
  return flavours;
}

function caretAtEnd(editor: DocxEditorInstance): void {
  const paragraphId = editor.surface!.session.paragraphIds().at(-1)!;
  const at = { paragraphId, offset: 0 };
  editor.surface!.setSelection({ anchor: at, head: at });
}

const lastDrawing = (xml: string): string => xml.slice(xml.lastIndexOf('<w:drawing'));

test('a shape inside a group copies as a drawing of its own, where it was', async () => {
  const editor = await open(documentBytes(p(GROUP + text('Body')) + p(text('End'))));
  selectMember(editor, 1);
  copyToEnd(editor);
  const xml = await documentXml(editor);
  expect(xml.split('<wpg:wgp').length - 1).toBe(1);
  const copy = lastDrawing(xml);
  expect(copy).toContain('A9D18E');
  expect(copy).not.toContain('9DC3E6');
  expect(copy).toContain(`<wp:extent cx="${100 * EMU}" cy="${40 * EMU}"/>`);
  expect(copy).toContain(`<wp:posOffset>${100 * EMU}</wp:posOffset>`);
  expect(copy).toContain(`<wp:posOffset>${300 * EMU}</wp:posOffset>`);
  expect(copy).not.toContain('name="Group"');
  // The saved copy opens as a shape of its own, at its size.
  const again = await open(new Uint8Array(await editor.save()));
  const drawings = again.surface!.layout().pages[0]!.anchoredDrawings!;
  expect(drawings).toHaveLength(2);
  expect(drawings.some((d) => Math.abs(d.geometry.contentBounds.width - 100) < 0.01)).toBe(true);
});

test('a shape in a scaled nested group keeps its size, group fill and text', async () => {
  const xfrm = (x: number, y: number, cx: number, cy: number, chX: number, chY: number) =>
    `<a:xfrm><a:off x="${x * EMU}" y="${y * EMU}"/><a:ext cx="${cx * EMU}" cy="${cy * EMU}"/>` +
    `<a:chOff x="0" y="0"/><a:chExt cx="${chX * EMU}" cy="${chY * EMU}"/></a:xfrm>`;
  const member =
    '<wps:wsp><wps:cNvPr id="9" name="Inner box" descr="A box"/><wps:cNvSpPr txBox="1"/><wps:spPr>' +
    `<a:xfrm><a:off x="${10 * EMU}" y="${10 * EMU}"/><a:ext cx="${40 * EMU}" cy="${20 * EMU}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:grpFill/></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${p(text('Inside'))}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>`;
  const group = anchor({
    id: 3,
    name: 'Outer',
    x: 50 * EMU,
    y: 60 * EMU,
    cx: 200 * EMU,
    cy: 100 * EMU,
    graphic:
      `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr>${xfrm(0, 0, 200, 100, 200, 100)}</wpg:grpSpPr>` +
      `<wpg:grpSp><wpg:cNvPr id="8" name="Nested"/><wpg:cNvGrpSpPr/><wpg:grpSpPr>` +
      `${xfrm(20, 0, 120, 80, 60, 40)}${SOLID('FFD966')}</wpg:grpSpPr>${member}</wpg:grpSp></wpg:wgp>`,
    uri: GROUP_URI,
  });
  const editor = await open(documentBytes(p(group + text('Body')) + p(text('End'))));
  selectMember(editor, 0);
  expect(copyToEnd(editor).text).toBe('Inside');
  const copy = lastDrawing(await documentXml(editor));
  // The nested group doubles its members: 40 x 20 at (10, 10) shows as 80 x 40 at (40, 20).
  expect(copy).toContain(`<wp:extent cx="${80 * EMU}" cy="${40 * EMU}"/>`);
  expect(copy).toContain(`<wp:posOffset>${90 * EMU}</wp:posOffset>`);
  expect(copy).toContain(`<wp:posOffset>${80 * EMU}</wp:posOffset>`);
  expect(copy).toContain('FFD966');
  expect(copy).not.toContain('grpFill');
  expect(copy).toContain('Inside');
  expect(copy).toMatch(/<wp:docPr [^>]*name="Inner box"/);
});

test('a cut of a shape inside a group takes that shape, and the group stays', async () => {
  const editor = await open(documentBytes(p(GROUP + text('Body')) + p(text('End'))));
  selectMember(editor, 0);
  expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true, changed: true });
  const xml = await documentXml(editor);
  expect(xml).toContain('<wpg:wgp>');
  expect(xml).not.toContain('9DC3E6');
  expect(xml).toContain('A9D18E');
});

const picture = (floating: boolean): string => {
  const drawing = anchor({
    id: 5,
    name: 'Photo',
    x: 0,
    y: 100 * EMU,
    cx: 90 * EMU,
    cy: 50 * EMU,
    graphic:
      `<pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="0" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip xmlns:r="${R}" r:embed="rIdPic"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${90 * EMU}" cy="${50 * EMU}"/></a:xfrm>` +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>',
    uri: PIC,
  });
  if (floating) return drawing;
  return drawing
    .replace(/<wp:anchor [^>]*>/, '<wp:inline distT="0" distB="0" distL="0" distR="0">')
    .replace(/<wp:simplePos.*?<\/wp:positionV>/, '')
    .replace('<wp:wrapNone/>', '')
    .replace('</wp:anchor>', '</wp:inline>');
};

const vmlPicture =
  `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="old" style="width:90pt;height:50pt">` +
  `<v:imagedata xmlns:r="${R}" r:id="rIdPic"/></v:shape></w:pict></w:r>`;

/** A document with one drawing whose image is `bytes`, or is missing. */
function pictureDocument(drawing: string, bytes: Uint8Array | null): Uint8Array {
  const files = unzipSync(documentBytes(p(drawing + text('Body')) + p(text('End'))));
  const rels = 'word/_rels/document.xml.rels';
  files[rels] = strToU8(
    strFromU8(files[rels]!).replace(
      '</Relationships>',
      `<Relationship Id="rIdPic" Type="${IMAGE}" Target="media/image1.png"/></Relationships>`
    )
  );
  const types = '[Content_Types].xml';
  files[types] = strToU8(
    strFromU8(files[types]!).replace(
      '<Default Extension="xml"',
      '<Default Extension="png" ContentType="image/png"/><Default Extension="xml"'
    )
  );
  if (bytes) files['word/media/image1.png'] = bytes;
  return zipSync(files, { level: 0 });
}

test.each([
  ['floating', picture(true)],
  ['inline', picture(false)],
])('a %s picture whose image is missing copies as an empty picture', async (_, drawing) => {
  const editor = await open(pictureDocument(drawing, null));
  selectFirst(editor);
  // A document with a missing part takes no edits, so the paste goes to another document.
  const target = await open(documentBytes(p(text('Target'))));
  copyToEnd(editor, target);
  const xml = await documentXml(target);
  expect(xml.split('<w:drawing').length - 1).toBe(1);
  expect(xml).toContain(`<wp:extent cx="${90 * EMU}" cy="${50 * EMU}"/>`);
  expect(xml).not.toContain('r:embed');
  expect(xml).not.toContain('rIdPic');
  // The copy keeps its size on the page, so it shows a placeholder as the original does.
  const again = await open(new Uint8Array(await target.save()));
  const page = again.surface!.layout().pages[0]!;
  const inline = page.fragments.flatMap((f) =>
    'lines' in f ? f.lines.flatMap((l) => l.drawings ?? []) : []
  );
  expect([...(page.anchoredDrawings ?? []), ...inline]).toHaveLength(1);
  const placeholders = (at: DocxEditorInstance): number =>
    hosts.get(at)!.querySelectorAll('.docx-drawing-placeholder').length;
  expect(placeholders(again)).toBe(placeholders(editor));
  expect(placeholders(again)).toBe(1);
});

test('a legacy picture whose image is missing copies as its shape', async () => {
  const editor = await open(pictureDocument(vmlPicture, null));
  selectFirst(editor);
  const target = await open(documentBytes(p(text('Target'))));
  copyToEnd(editor, target);
  const xml = await documentXml(target);
  expect(xml.split('<w:pict').length - 1).toBe(1);
  expect(xml).not.toContain('rIdPic');
});

/** A PNG with `size` bytes that do not compress. */
function largePng(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let seed = 1;
  for (let i = 0; i < size; i += 1) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    bytes[i] = seed >>> 16;
  }
  bytes.set(PNG);
  return bytes;
}

test('a drawing over the budget pastes in its page, and only a paste elsewhere refuses', async () => {
  const image = largePng(MAX_COPY_FRAGMENT_BYTES + 1024);
  const editor = await open(pictureDocument(picture(true), image));
  selectFirst(editor);
  const flavours = copyToEnd(editor);
  // The clipboard holds a name, not the image.
  expect(flavours.html!.length).toBeLessThan(10_000);
  const out = unzipSync(new Uint8Array(await editor.save()));
  expect(strFromU8(out['word/document.xml']!).split('<w:drawing').length - 1).toBe(2);
  expect(out['word/media/image1.png']).toEqual(image);

  // Another tab does not remember the copy. The paste refuses with a reason; the copy did not.
  forgetOwnCopies();
  const before = await documentXml(editor);
  caretAtEnd(editor);
  expect(editor.exec({ type: 'paste', text: flavours.text, html: flavours.html! })).toEqual({
    ok: false,
    code: 'unsupported',
    reason: DRAWING_CLIPBOARD_SIZE_REASON,
  });
  expect(await documentXml(editor)).toBe(before);
}, 60_000);
