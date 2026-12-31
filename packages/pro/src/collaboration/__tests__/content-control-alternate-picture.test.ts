/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors in one room replace the picture of a picture content control (`w:picture`,
// ECMA-376 Part 1, 17.5.2.24). The picture is in a run-level `mc:AlternateContent` (Part 3, 7.5).
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type ContentControlWidgetSession } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('control-alternate-picture', { offlineEditing: true });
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
/** A picture with other bytes: one byte of the image data differs, the header does not. */
const pictureBytes = (mark: number) => {
  const bytes = PNG.slice();
  bytes[45] = mark;
  return bytes;
};

const DRAWING =
  '<w:drawing><wp:inline><wp:extent cx="457200" cy="457200"/><wp:docPr id="1" name="Picture"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing>';

function controlDocument(): Uint8Array {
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
      '<w:body><w:p><w:r><w:t>Photo</w:t></w:r>' +
      '<w:sdt><w:sdtPr><w:id w:val="5"/><w:picture/></w:sdtPr><w:sdtContent><w:r>' +
      `<mc:AlternateContent><mc:Choice Requires="wps">${DRAWING}</mc:Choice>` +
      `<mc:Fallback>${DRAWING}</mc:Fallback></mc:AlternateContent>` +
      '</w:r></w:sdtContent></w:sdt></w:p><w:p><w:r><w:t>Tail</w:t></w:r></w:p></w:body></w:document>'
  );
  entries['word/media/image1.png'] = PNG;
  return zipSync(entries);
}

function mount(
  document: Uint8Array,
  modules: Parameters<typeof createDocxEditor>[0]['modules'] = []
) {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    modules,
    imageDecodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
  });
  editors.push(editor);
  const sessions: ContentControlWidgetSession[] = [];
  editor.setContentControlWidgetChrome({
    kinds: ['picture'],
    onRequest: (session) => void sessions.push(session),
  });
  /** Presses the button of the picture control and gives it `bytes`. */
  const choose = async (bytes: Uint8Array) => {
    container.querySelector('[data-docx-cc-widget="picture"]')!.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
      })
    );
    expect(sessions).toHaveLength(1);
    expect(await sessions.pop()!.replaceImage!(bytes)).toBe(true);
  };
  return { editor, choose };
}

/** The byte that marks the picture the page shows: the `a:blip` in `mc:Choice`. */
function shownMark(editor: Editor): number {
  const files = unzipSync(writeOoxmlPackage(editor.surface!.session.currentPackage()));
  const text = (name: string) => new TextDecoder().decode(files[name]);
  const id = /r:embed="([^"]+)"/.exec(text('word/document.xml'))![1];
  const rel = [...text('word/_rels/document.xml.rels').matchAll(/<Relationship [^>]*>/g)]
    .map(([xml]) => xml)
    .find((xml) => xml.includes(`Id="${id}"`))!;
  return files[`word/${/Target="([^"]+)"/.exec(rel)![1]}`]![45]!;
}

test('two people replace the picture of a control, and both see one picture', async () => {
  const peers = await harness.pair(controlDocument());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  }) as [ReturnType<typeof mount>, ReturnType<typeof mount>];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both editors and the saved document show the picture with this mark. */
  const expectAll = (mark: number) => {
    flush();
    const left = alice.editor.surface!.session.currentPackage();
    const right = bob.editor.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    for (const editor of [alice.editor, bob.editor, mount(writeOoxmlPackage(left)).editor])
      expect(shownMark(editor)).toBe(mark);
  };
  expectAll(PNG[45]!);

  await alice.choose(pictureBytes(1));
  expectAll(1);
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  expectAll(PNG[45]!);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  expectAll(1);
  await bob.choose(pictureBytes(2));
  expectAll(2);
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  expectAll(1);

  // Both replace it at the same time: one of the two pictures stays for everyone.
  peers.pause();
  await alice.choose(pictureBytes(3));
  await bob.choose(pictureBytes(4));
  flush();
  peers.resume();
  flush();
  const mark = shownMark(alice.editor);
  expect([3, 4]).toContain(mark);
  expectAll(mark);
  for (const peer of [peers.alice, peers.bob]) expect(peer.room.session.status()).toBe('ready');
});
