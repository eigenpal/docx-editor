/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A picture positioned from the right margin of the page (`wp:positionH`, CT_PosH, ECMA-376
// Part 1, 20.4.2.10; ST_RelFromH, 20.4.3.4) sits at the same place for every participant.
import { unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('side-margin-picture-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EMU = 12_700;
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';

/** A Letter page with a 90pt left and a 36pt right margin, and a 10pt picture. */
function pictureDocument(position: string): Uint8Array {
  const picture =
    `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="rightMargin">${position}</wp:positionH>` +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${10 * EMU}" cy="${10 * EMU}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Picture"/>` +
    `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
    '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    `<pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${10 * EMU}" cy="${10 * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  const entries = unzipSync(
    zipDocument(
      '<w:p><w:r><w:t>Lead</w:t></w:r></w:p>' +
        `<w:p>${picture}<w:r><w:t>Anchor</w:t></w:r></w:p>` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="720" ' +
        'w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
      {
        overrides: '<Default Extension="png" ContentType="image/png"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rImage" Type="${REL}/image" Target="media/image1.png"/></Relationships>`,
      }
    )
  );
  entries['word/media/image1.png'] = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
  return zipSync(entries);
}

function open(document_: Uint8Array, modules: Parameters<typeof createDocxEditor>[0]['modules']) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: document_,
    modules,
  });
  editors.push(editor);
  return editor;
}

/** The picture's page number and its distance from the left edge of the sheet. */
function placed(editor: Editor) {
  for (const [index, page] of editor.surface!.layout().pages.entries()) {
    const record = page.anchoredDrawings?.[0];
    if (record) return { page: index + 1, x: page.contentBox.x - page.box.x + record.x, record };
  }
  return null;
}

async function pair(position: string) {
  const peers = await harness.pair(pictureDocument(position));
  const mount = (peer: typeof peers.alice) => {
    peer.detach();
    return open(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  };
  const alice = mount(peers.alice);
  const bob = mount(peers.bob);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both peers, and the saved file, hold the picture at `x` on `page`; null for no picture. */
  function converged(expected: { page: number; x: number } | null) {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob, open(alice.surface!.session.save(), [])]) {
      const at = placed(editor);
      expect(at?.page).toBe(expected?.page);
      if (expected) expect(at!.x).toBeCloseTo(expected.x, 5);
    }
  }
  const resume = () => {
    flush();
    peers.resume();
  };
  return { alice, bob, converged, pause: peers.pause, resume };
}

function caretAtStart(editor: Editor, index: number) {
  const point = { paragraphId: editor.surface!.session.paragraphIds()[index]!, offset: 0 };
  editor.surface!.setSelection({ anchor: point, head: point });
}

function selectPicture(editor: Editor) {
  const { record } = placed(editor)!;
  expect(editor.surface!.selectDrawing(record.drawingNodeId, record.anchorParagraphId)).toBe(true);
}

test('a move from the margin edge and concurrent typing keep one position', async () => {
  const { alice, bob, converged, pause, resume } = await pair('<wp:posOffset>0</wp:posOffset>');
  converged({ page: 1, x: 576 });
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', horizontalEmu: 3 * EMU }).ok).toBe(true);
  caretAtStart(bob, 0);
  expect(bob.exec({ type: 'insertText', text: 'Peer text. ' }).ok).toBe(true);
  resume();
  converged({ page: 1, x: 579 });
  expect(alice.findMatches('Peer text.')).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged({ page: 1, x: 576 });
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged({ page: 1, x: 579 });
  expect(bob.findMatches('Peer text.')).toHaveLength(1);
});

test('a peer that moves the anchor to an even page swaps the inside edge', async () => {
  const { bob, converged } = await pair('<wp:align>inside</wp:align>');
  converged({ page: 1, x: 576 });
  caretAtStart(bob, 1);
  bob.surface!.insertPageBreak();
  converged({ page: 2, x: 602 });
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged({ page: 1, x: 576 });
});

test('a concurrent delete wins over a move', async () => {
  const { alice, bob, converged, pause, resume } = await pair('<wp:posOffset>0</wp:posOffset>');
  selectPicture(alice);
  selectPicture(bob);
  pause();
  expect(alice.exec({ type: 'setImagePosition', horizontalEmu: 3 * EMU }).ok).toBe(true);
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  resume();
  converged(null);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged({ page: 1, x: 579 });
});
