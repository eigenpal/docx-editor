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
  writeOoxmlPackage,
  type ImageDecodePort,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { buildInlinePictureDrawing } from '../../../../core/src/store/package/drawing-package-edit.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { BODY, createPeerHarness, walk, zipDocument, type Peer } from './document-peer-support.ts';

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
});
