/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors in one room crop and turn a picture in `mc:Choice` (ECMA-376 Part 3, 7.6) whose
// `pic:spPr` holds no `a:xfrm` (CT_ShapeProperties, Part 1, 20.2.2.6), so the turn creates one.
// A crop also sizes the frame (`wp:extent`, Part 1, 20.4.2.7) and moves a floating picture.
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

const INLINE = ['<wp:inline>', '</wp:inline>'] as const;
/** 30 by 90 pt at (100, 50) pt from the page corner. */
const FLOATING = [
  '<wp:anchor behindDoc="0" simplePos="0" relativeHeight="1" locked="0" layoutInCell="1" ' +
    'allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="page"><wp:posOffset>1270000</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="page"><wp:posOffset>635000</wp:posOffset></wp:positionV>',
  '</wp:anchor>',
] as const;

/** An aspect ratio lock on the frame (`a:graphicFrameLocks`, Part 1, 20.1.2.2.19). */
const ASPECT_LOCK =
  '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>';

function pictureDocument([start, end]: readonly [string, string], locks = ''): Uint8Array {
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
      '<w:body><w:p><w:r><w:t>A</w:t></w:r><w:r><w:drawing>' +
      `${start}<wp:extent cx="381000" cy="1143000"/>` +
      `${start === INLINE[0] ? '' : '<wp:wrapNone/>'}` +
      `<wp:docPr id="1" name="Picture"/>${locks}<a:graphic>` +
      '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      `<mc:AlternateContent><mc:Choice Requires="wps">${PIC}</mc:Choice>` +
      `<mc:Fallback>${PIC}</mc:Fallback></mc:AlternateContent>` +
      `</a:graphicData></a:graphic>${end}</w:drawing></w:r>` +
      '<w:r><w:t>B</w:t></w:r></w:p>' +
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
  const page = surface.layout().pages[0]!;
  const floating = page.anchoredDrawings?.[0];
  if (floating) {
    expect(surface.selectDrawing(floating.drawingNodeId, floating.anchorParagraphId)).toBe(true);
  } else {
    const block = page.fragments[0]!;
    if (block.kind !== 'paragraph') throw Error('Missing picture paragraph');
    const drawing = block.lines.flatMap((line) => line.drawings ?? [])[0]!;
    expect(surface.selectDrawing(drawing.drawingNodeId, block.paragraphId)).toBe(true);
  }
  const { rotationDegrees, crop } = editor.snapshot().image!;
  return { rotation: rotationDegrees, cropLeft: crop.left };
}

const crop = { left: 20, top: 0, right: 0, bottom: 0 };

async function room(placement: readonly [string, string] = INLINE, locks = '') {
  const peers = await harness.pair(pictureDocument(placement, locks));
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

test('an aspect ratio lock holds no crop or turn, and stays after both', async () => {
  const { peers, alice, bob, flush, converged, expectBoth } = await room(INLINE, ASPECT_LOCK);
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
  const xml = serializeOoxmlPart(converged().parts.get('/word/document.xml')!);
  expect(xml).toContain('noChangeAspect="1"');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth({ rotation: 0, cropLeft: 0 });
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth({ rotation: 90, cropLeft: 20 });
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
  // Both copies of the picture (ECMA-376 Part 3, 7.6 and 7.7) name the image that stays.
  const images = serializeOoxmlPart(pkg.parts.get('/word/document.xml')!).match(/r:embed="\w+"/g)!;
  expect(images).toHaveLength(2);
  expect(images[0]).not.toBe('r:embed="rId1"');
  expect(images[1]).toBe(images[0]);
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

/** The frame of the picture in points: width, height, left, and top. */
function frame(editor: Editor) {
  picture(editor);
  const { widthEmu, heightEmu, position } = editor.snapshot().image!;
  return [widthEmu, heightEmu, position!.horizontalEmu!, position!.verticalEmu!].map(
    (emu) => emu / 12_700
  );
}

test('a crop of a floating picture sizes and moves its frame in one step for both sides', async () => {
  const { peers, alice, bob, flush, converged } = await room(FLOATING);
  const expectFrame = (expected: number[], cropLeft: number) => {
    const left = converged();
    for (const editor of [alice, bob, mount(writeOoxmlPackage(left))]) {
      expect(frame(editor)).toEqual(expected);
      expect(picture(editor).cropLeft).toBe(cropLeft);
    }
  };
  expectFrame([30, 90, 100, 50], 0);
  expect(alice.exec({ type: 'setImageProperties', crop }).ok).toBe(true);
  expectFrame([24, 90, 106, 50], 20);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectFrame([30, 90, 100, 50], 0);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectFrame([24, 90, 106, 50], 20);

  // The other participant takes the crop away while this one turns the picture.
  peers.pause();
  picture(alice);
  picture(bob);
  expect(
    bob.exec({ type: 'setImageProperties', crop: { left: 0, top: 0, right: 0, bottom: 0 } }).ok
  ).toBe(true);
  expect(alice.exec({ type: 'transformImage', action: 'rotateCW' }).ok).toBe(true);
  flush();
  peers.resume();
  expectFrame([30, 90, 100, 50], 0);
  expect(picture(alice).rotation).toBe(90);
});

// Two first crops each insert an `a:srcRect`, and both stay. So this checks that the
// participants agree, not that the two crops merge into one.
test('two crops, or a crop and a resize, of one floating picture at the same time converge', async () => {
  const { peers, alice, bob, flush, converged } = await room(FLOATING);
  for (const other of [
    { crop: { left: 0, top: 0, right: 0, bottom: 50 } },
    { widthEmu: 762_000, heightEmu: 762_000 },
  ]) {
    peers.pause();
    picture(alice);
    picture(bob);
    expect(alice.exec({ type: 'setImageProperties', crop }).ok).toBe(true);
    expect(bob.exec({ type: 'setImageProperties', ...other }).ok).toBe(true);
    flush();
    peers.resume();
    const reopened = mount(writeOoxmlPackage(converged()));
    expect(frame(alice)).toEqual(frame(bob));
    expect(frame(reopened)).toEqual(frame(alice));
    expect(picture(reopened)).toEqual(picture(alice));
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(frame(alice)).toEqual([30, 90, 100, 50]);
  }
});

test('a crop while another participant deletes the floating picture converges', async () => {
  const { peers, alice, bob, flush, converged } = await room(FLOATING);
  peers.pause();
  picture(alice);
  picture(bob);
  expect(alice.exec({ type: 'setImageProperties', crop }).ok).toBe(true);
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  flush();
  peers.resume();
  const pkg = converged();
  expect(serializeOoxmlPart(pkg.parts.get('/word/document.xml')!)).not.toContain('<w:drawing');
});
