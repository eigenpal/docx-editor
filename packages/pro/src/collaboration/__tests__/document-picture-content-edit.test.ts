/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors in one room crop and turn a picture in `mc:Choice` (ECMA-376 Part 3, 7.6) whose
// `pic:spPr` holds no `a:xfrm` (CT_ShapeProperties, Part 1, 20.2.2.6), so the turn creates one.
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('picture-content-room', { offlineEditing: true });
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
const PIC =
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>';

function pictureDocument(): Uint8Array {
  const entries = unzipSync(
    zipDocument('', {
      overrides: '<Default Extension="png" ContentType="image/png"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>',
    })
  );
  entries['word/document.xml'] = strToU8(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
      '<w:body><w:p><w:r><w:t>A</w:t></w:r><w:r><w:drawing><wp:inline>' +
      '<wp:extent cx="381000" cy="1143000"/><wp:docPr id="1" name="Picture"/><a:graphic>' +
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      `<mc:AlternateContent><mc:Choice Requires="wps">${PIC}</mc:Choice>` +
      `<mc:Fallback>${PIC}</mc:Fallback></mc:AlternateContent>` +
      '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>B</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Tail</w:t></w:r></w:p></w:body></w:document>'
  );
  entries['word/media/image1.png'] = PNG;
  return zipSync(entries);
}

function mount(
  document: Uint8Array,
  modules: Parameters<typeof createDocxEditor>[0]['modules'] = []
) {
  const container = globalThis.document.createElement('div');
  const editor = createDocxEditor({
    container,
    document,
    modules,
    imageDecodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
  });
  editors.push(editor);
  return editor;
}

/** Selects the picture and returns what the editor reports for it. */
function picture(editor: Editor) {
  const surface = editor.surface!;
  const block = surface.layout().pages[0]!.fragments[0]!;
  if (block.kind !== 'paragraph') throw Error('Missing picture paragraph');
  const drawing = block.lines.flatMap((line) => line.drawings ?? [])[0]!;
  expect(surface.selectDrawing(drawing.drawingNodeId, block.paragraphId)).toBe(true);
  const { rotationDegrees, crop } = editor.snapshot().image!;
  return { rotation: rotationDegrees, cropLeft: crop.left };
}

const crop = { left: 20, top: 0, right: 0, bottom: 0 };

async function room() {
  const peers = await harness.pair(pictureDocument());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both editors and the saved document hold one state. */
  const converged = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    return left;
  };
  const expectBoth = (expected: ReturnType<typeof picture>) => {
    const left = converged();
    for (const editor of [alice, bob, mount(writeOoxmlPackage(left))])
      expect(picture(editor)).toEqual(expected);
  };
  return { peers, alice, bob, flush, converged, expectBoth };
}

test('a crop and a turn of one picture converge through undo, redo, and reopen', async () => {
  const { peers, alice, bob, flush, expectBoth } = await room();
  expectBoth({ rotation: 0, cropLeft: 0 });

  // One participant crops while the other turns the same picture.
  peers.pause();
  picture(alice);
  picture(bob);
  expect(alice.exec({ type: 'setImageProperties', crop })).toEqual({ ok: true, changed: true });
  expect(bob.exec({ type: 'transformImage', action: 'rotateCW' })).toEqual({
    ok: true,
    changed: true,
  });
  flush();
  peers.resume();
  expectBoth({ rotation: 90, cropLeft: 20 });

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth({ rotation: 90, cropLeft: 0 });
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth({ rotation: 0, cropLeft: 0 });
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth({ rotation: 0, cropLeft: 20 });
});

test('two first turns at the same time leave one a:xfrm', async () => {
  const { peers, alice, bob, flush, converged } = await room();
  peers.pause();
  for (const editor of [alice, bob]) {
    picture(editor);
    expect(editor.exec({ type: 'transformImage', action: 'rotateCW' }).ok).toBe(true);
  }
  flush();
  peers.resume();
  const pkg = converged();
  const xml = serializeOoxmlPart(pkg.parts.get('/word/document.xml')!);
  expect(xml.split('<mc:Fallback>')[0]!.match(/<a:xfrm /g)).toHaveLength(1);
  expect(picture(alice)).toEqual(picture(bob));
});

test('two images for one picture at the same time leave one image, and both sides show it', async () => {
  const { peers, alice, bob, flush, converged } = await room();
  peers.pause();
  // A byte after the end of the image makes two different files.
  for (const [editor, tail] of [
    [alice, 1],
    [bob, 2],
  ] as const) {
    picture(editor);
    const result = await editor.executeImageCommand({
      type: 'replaceImage',
      data: Uint8Array.from([...PNG, tail]),
      mime: 'image/png',
    });
    expect(result).toEqual({ ok: true, changed: true });
  }
  flush();
  peers.resume();
  const pkg = converged();
  const [choice, fallback] = serializeOoxmlPart(pkg.parts.get('/word/document.xml')!).split(
    '<mc:Fallback>'
  );
  expect(choice!.match(/r:embed="/g)).toHaveLength(1);
  expect(choice).not.toContain('r:embed="rId1"');
  expect(fallback).toContain('r:embed="rId1"');
});

test('a turn while another participant deletes the picture converges', async () => {
  const { peers, alice, bob, flush, converged } = await room();
  peers.pause();
  picture(alice);
  picture(bob);
  expect(alice.exec({ type: 'transformImage', action: 'rotateCW' }).ok).toBe(true);
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  flush();
  peers.resume();
  const pkg = converged();
  expect(serializeOoxmlPart(pkg.parts.get('/word/document.xml')!)).not.toContain('<w:drawing');
});
