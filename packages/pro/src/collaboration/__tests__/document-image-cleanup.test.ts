/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants delete and replace pictures that share one image relationship
// (`a:blip/@r:embed`, CT_Blip, ECMA-376 Part 1, 20.1.8.13). The relationship and its media go
// when the last reference in the part goes, for both participants and in the saved document.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  serializeOoxmlPart,
  writeOoxmlPackage,
  type ImageDecodePort,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { buildInlinePictureDrawing } from '../../../../core/src/store/package/drawing-package-edit.ts';
import { readCollaborationDocument } from '../document-read.ts';
import {
  BODY,
  R,
  REL,
  createPeerHarness,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);
const decodePort: ImageDecodePort = {
  decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
};

const harness = createPeerHarness('image-cleanup-room');
afterEach(() => harness.cleanup());

const textDocument = () =>
  zipDocument(
    ['One', 'Two', 'Three'].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('') +
      '<w:sectPr/>'
  );

/** One picture with a PNG and an SVG version of its image. */
const svgDocument = () => {
  const png = String.fromCharCode(...PNG_1X1);
  const drawing =
    '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    '<wp:inline><wp:extent cx="12700" cy="12700"/><wp:docPr id="1" name="p"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:nvPicPr><pic:cNvPr id="1" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>' +
    '<a:blip r:embed="rPng"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
    '<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main"' +
    ' r:embed="rSvg"/></a:ext></a:extLst></a:blip></pic:blipFill><pic:spPr/></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing>';
  const image = (id: string, target: string) =>
    `<Relationship Id="${id}" Type="${R}/image" Target="media/${target}"/>`;
  return zipDocument(`<w:p><w:r>${drawing}</w:r></w:p><w:sectPr/>`, {
    overrides:
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Default Extension="svg" ContentType="image/svg+xml"/>',
    documentRels: `<Relationships xmlns="${REL}">${image('rPng', 'a.png')}${image('rSvg', 'b.svg')}</Relationships>`,
    extraXml: {
      'word/media/a.png': png,
      'word/media/b.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    },
  });
};

function drawingIds(pkg: OoxmlPackage): string[] {
  const ids: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'drawing') ids.push(node.id);
  });
  return ids;
}
const media = (pkg: OoxmlPackage) =>
  [...pkg.partBytes.keys()].filter((name) => name.includes('/media/'));
const images = (pkg: OoxmlPackage) =>
  (pkg.relationships.get(pkg.mainDocumentPart) ?? []).filter((entry) =>
    entry.type.endsWith('/image')
  );

/** Alice inserts a picture, then a second one that uses the same relationship. */
async function twoPictures() {
  const pair = await harness.pair(textDocument());
  const { alice } = pair;
  const inserted = await alice.store.insertImage(BODY, {
    paragraphId: harness.paragraphIdAt(alice, 0),
    offset: 0,
    bytes: PNG_1X1,
    mime: 'image/png',
    widthPoints: 12,
    heightPoints: 12,
    decodePort,
    expectedPackageRevision: alice.store.packageRevision,
  });
  expect(inserted.ok).toBe(true);
  const [relationship] = images(harness.packageOf(alice));
  const drawing = buildInlinePictureDrawing({
    docPrId: 90,
    relationshipId: relationship!.id,
    extentEmu: { cx: 12700, cy: 12700 },
  });
  if (drawing.kind !== 'drawing') throw new Error('no drawing');
  harness.apply(alice, [
    { op: 'insertDrawing', paragraphId: harness.paragraphIdAt(alice, 2), offset: 0, drawing },
  ]);
  alice.port.flushPendingJournals();
  expect(drawingIds(harness.packageOf(pair.bob))).toHaveLength(2);
  return pair;
}

/** What a participant sees, what the room stores, and what a reopened copy holds. */
function expectImages(peers: readonly Peer[], drawings: number, mediaParts: number): void {
  for (const peer of peers) {
    const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(peer)));
    const stored = readOoxmlPackage(readCollaborationDocument(peer.ydoc));
    if (!reopened.ok || !stored.ok) throw new Error('cannot reopen');
    for (const pkg of [harness.packageOf(peer), reopened.package, stored.package]) {
      expect(drawingIds(pkg)).toHaveLength(drawings);
      expect(media(pkg)).toHaveLength(mediaParts);
      expect(images(pkg)).toHaveLength(mediaParts);
    }
  }
}

describe('image cleanup with two participants', () => {
  test('the media goes with the last picture that uses it, through undo and redo', async () => {
    const { alice, bob } = await twoPictures();
    const [first] = drawingIds(harness.packageOf(alice));
    expect(alice.store.deleteImage(BODY, first!).ok).toBe(true);
    alice.port.flushPendingJournals();
    expectImages([alice, bob], 1, 1);
    const [second] = drawingIds(harness.packageOf(bob));
    expect(bob.store.deleteImage(BODY, second!).ok).toBe(true);
    bob.port.flushPendingJournals();
    expectImages([alice, bob], 0, 0);
    expect(bob.room.session.undo()).toBe(true);
    expectImages([alice, bob], 1, 1);
    harness.expectConverged(alice, bob);
    expect(bob.room.session.redo()).toBe(true);
    expectImages([alice, bob], 0, 0);
    harness.expectConverged(alice, bob);
    const late = await harness.join(alice, 'late');
    expectImages([late], 0, 0);
    harness.expectConverged(alice, late);
  });

  test('a replacement keeps the shared media while a participant types beside it', async () => {
    const { alice, bob, pause, resume } = await twoPictures();
    const [first] = drawingIds(harness.packageOf(alice));
    pause();
    const replaced = await alice.store.replaceImage(
      BODY,
      first!,
      PNG_1X1,
      'image/png',
      decodePort,
      {
        expectedPackageRevision: alice.store.packageRevision,
      }
    );
    expect(replaced.ok).toBe(true);
    alice.port.flushPendingJournals();
    harness.apply(bob, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 1, text: 'typed' },
    ]);
    resume();
    expectImages([alice, bob], 2, 2);
    harness.expectConverged(alice, bob);
  });

  test('a replacement drops the SVG version while a participant resizes the picture', async () => {
    const { alice, bob, pause, resume } = await harness.pair(svgDocument());
    expect(images(harness.packageOf(bob))).toHaveLength(2);
    const [id] = drawingIds(harness.packageOf(alice));
    pause();
    const options = { expectedPackageRevision: alice.store.packageRevision };
    const replaced = await alice.store.replaceImage(
      BODY,
      id!,
      PNG_1X1,
      'image/png',
      decodePort,
      options
    );
    expect(replaced.ok).toBe(true);
    alice.port.flushPendingJournals();
    harness.apply(bob, [
      {
        op: 'resizeDrawing',
        drawingNodeId: drawingIds(harness.packageOf(bob))[0]!,
        extentEmu: { cx: 25400, cy: 25400 },
      },
    ]);
    resume();
    expectImages([alice, bob], 1, 1);
    for (const peer of [alice, bob]) {
      const pkg = harness.packageOf(peer);
      const xml = serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!);
      expect(xml).not.toContain('svgBlip');
      expect(xml).toContain('<wp:extent cx="25400" cy="25400"/>');
    }
    harness.expectConverged(alice, bob);
    // The undo of the replacement brings both versions back, with the new size.
    expect(alice.room.session.undo()).toBe(true);
    expectImages([alice, bob], 1, 2);
    harness.expectConverged(alice, bob);
    expect(alice.room.session.redo()).toBe(true);
    expectImages([alice, bob], 1, 1);
    harness.expectConverged(alice, bob);
  });
});
