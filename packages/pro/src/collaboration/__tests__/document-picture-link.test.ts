/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors in one room link a picture in run-level `mc:AlternateContent` (ECMA-376 Part 3, 7.6).
// The link is `a:hlinkClick` (CT_Hyperlink, Part 1, 21.1.2.3.5) in `wp:docPr` (20.4.2.5), and the
// document binds `r:` only inside the picture.
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, executeImageCommand } from '@docx-editor.dev/core/editor';
import {
  relationshipTargetIn,
  serializeOoxmlPart,
  writeOoxmlPackage,
} from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { decodePort } from '../../../../core/src/editor/__tests__/drawing-image-paste-fixture.ts';

const harness = createPeerHarness('picture-link-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const URL_A = 'https://example.com/';
const URL_B = 'https://example.org/';

function pictureDocument(pictures = 1): Uint8Array {
  const entries = unzipSync(
    zipDocument('', {
      overrides: '<Default Extension="png" ContentType="image/png"/>',
      documentRels: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/image" Target="media/image1.png"/></Relationships>`,
    })
  );
  const picture =
    '<w:r><mc:AlternateContent><mc:Choice Requires="wps">' +
    '<w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/><wp:docPr id="1" name="Picture"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    `<pic:pic xmlns:r="${R}"><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/>` +
    '</pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch>' +
    '</pic:blipFill><pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>' +
    '<mc:Fallback><w:t>p</w:t></mc:Fallback></mc:AlternateContent></w:r>';
  entries['word/document.xml'] = strToU8(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
      `<w:body><w:p><w:r><w:t>A</w:t></w:r>${picture.repeat(pictures)}` +
      '<w:r><w:t>B</w:t></w:r></w:p></w:body></w:document>'
  );
  entries['word/media/image1.png'] = PNG;
  return zipSync(entries);
}

function mount(
  document: Uint8Array,
  modules: Parameters<typeof createDocxEditor>[0]['modules'] = []
): Editor {
  const container = globalThis.document.createElement('div');
  const editor = createDocxEditor({ container, document, modules, imageDecodePort: decodePort });
  editors.push(editor);
  return editor;
}

/** Selects a picture and returns its link, or undefined when the page does not show it. */
function linkOf(editor: Editor, index = 0): string | null | undefined {
  const surface = editor.surface!;
  const block = surface.layout().pages[0]!.fragments[0]!;
  if (block.kind !== 'paragraph') throw Error('Missing picture paragraph');
  const drawing = block.lines.flatMap((line) => line.drawings ?? [])[index];
  if (!drawing) return undefined;
  expect(surface.selectDrawing(drawing.drawingNodeId, block.paragraphId)).toBe(true);
  return editor.snapshot().image!.hyperlink;
}

const setLink = (editor: Editor, hyperlink: string | null, index = 0) => {
  linkOf(editor, index);
  expect(editor.exec({ type: 'setImageProperties', hyperlink })).toEqual({
    ok: true,
    changed: true,
  });
};

async function room(pictures = 1) {
  const peers = await harness.pair(pictureDocument(pictures));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both editors and the saved document show one link, or no picture. */
  const expectBoth = (allowed: readonly (string | null | undefined)[]) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    const link = linkOf(alice);
    expect(allowed).toContain(link);
    expect(linkOf(bob)).toBe(link!);
    expect(linkOf(mount(writeOoxmlPackage(left)))).toBe(link!);
    const xml = serializeOoxmlPart(alice.surface!.session.part());
    expect(xml.split('<a:hlinkClick').length - 1).toBe(link ? 1 : 0);
  };
  return { peers, alice, bob, flush, expectBoth };
}

test('a picture link reaches the other participant through undo, redo, and reopen', async () => {
  const { alice, bob, expectBoth } = await room();
  setLink(alice, URL_A);
  expectBoth([URL_A]);
  setLink(bob, URL_B);
  expectBoth([URL_B]);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth([URL_A]);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth([null]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth([URL_A]);
});

test('two links that participants add at once leave one', async () => {
  const { peers, alice, bob, flush, expectBoth } = await room();
  peers.pause();
  setLink(alice, URL_A);
  setLink(bob, URL_B);
  flush();
  peers.resume();
  expectBoth([URL_A, URL_B]);
});

test('links that participants add at once to two pictures keep their addresses', async () => {
  const { peers, alice, bob, flush } = await room(2);
  peers.pause();
  setLink(alice, URL_A, 0);
  setLink(bob, URL_B, 1);
  flush();
  peers.resume();
  for (const editor of [alice, bob]) {
    expect(targetsOf(editor, 'a:hlinkClick')).toEqual([URL_A, URL_B]);
  }
});

test('a link on a picture that another participant deletes converges', async () => {
  const { peers, alice, bob, flush, expectBoth } = await room();
  peers.pause();
  setLink(alice, URL_A);
  linkOf(bob);
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  flush();
  peers.resume();
  expectBoth([undefined]);
});

/** Links the first letter. */
function linkText(editor: Editor, href: string): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 1 },
  });
  expect(editor.exec({ type: 'insertHyperlink', href }).ok).toBe(true);
}

/** The addresses of all `element` links, through their relationships. */
function targetsOf(editor: Editor, element: 'w:hyperlink' | 'a:hlinkClick') {
  const { part, currentPackage } = editor.surface!.session;
  const ids = serializeOoxmlPart(part()).matchAll(
    new RegExp(`<${element}[^>]* r:id="([^"]+)"`, 'g')
  );
  return [...ids].map(
    ([, id]) => relationshipTargetIn(currentPackage(), '/word/document.xml', id!)?.target
  );
}

test('a text link that reuses the old address of a picture link keeps its target', async () => {
  const { peers, alice, bob, flush, expectBoth } = await room();
  setLink(alice, URL_A);
  expectBoth([URL_A]);
  peers.pause();
  setLink(alice, URL_B);
  linkText(bob, URL_A);
  flush();
  peers.resume();
  expectBoth([URL_B]);
  for (const editor of [alice, bob]) expect(targetsOf(editor, 'w:hyperlink')).toEqual([URL_A]);
});

test('undo of a picture link keeps the target of a text link that reuses its address', async () => {
  const { alice, bob, expectBoth } = await room();
  setLink(alice, URL_A);
  expectBoth([URL_A]);
  linkText(bob, URL_A);
  expectBoth([URL_A]);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth([null]);
  for (const editor of [alice, bob]) expect(targetsOf(editor, 'w:hyperlink')).toEqual([URL_A]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth([URL_A]);
});

test('undo of a picture link keeps the target of a new picture that reuses it', async () => {
  const { alice, bob, flush } = await room();
  setLink(alice, URL_A);
  flush();
  const paragraphId = bob.surface!.session.paragraphIds()[0]!;
  bob.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 0 },
  });
  const inserted = await executeImageCommand(bob, {
    type: 'insertImage',
    data: PNG,
    mime: 'image/png',
    widthPoints: 30,
    heightPoints: 30,
    hyperlink: URL_A,
  });
  expect(inserted.ok).toBe(true);
  flush();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  flush();
  for (const editor of [alice, bob]) expect(targetsOf(editor, 'a:hlinkClick')).toEqual([URL_A]);
});
