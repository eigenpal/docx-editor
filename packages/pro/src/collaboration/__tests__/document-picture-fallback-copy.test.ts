/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `mc:Choice` and `mc:Fallback` (ECMA-376 Part 3, 7.6 and 7.7) hold the same `w:drawing` (Part 1,
// 17.3.3.9). An edit by one participant changes both copies, and the other participant gets both.
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('picture-fallback-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
type Command = Parameters<Editor['exec']>[0];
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
/** 30 by 90 pt at (100, 50) pt from the page corner. */
const DRAWING =
  '<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="page"><wp:posOffset>1270000</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="page"><wp:posOffset>635000</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="381000" cy="1143000"/><wp:wrapNone/><wp:docPr id="1" name="Picture"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="381000" cy="1143000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData>' +
  '</a:graphic></wp:anchor></w:drawing>';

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
      '<w:body><w:p><w:r><w:t>A</w:t></w:r><w:r>' +
      `<mc:AlternateContent><mc:Choice Requires="wps">${DRAWING}</mc:Choice>` +
      `<mc:Fallback>${DRAWING}</mc:Fallback></mc:AlternateContent></w:r>` +
      '<w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>Tail</w:t></w:r></w:p></w:body></w:document>'
  );
  entries['word/media/image1.png'] = PNG;
  return zipSync(entries);
}

function mount(
  document: Uint8Array,
  modules: Parameters<typeof createDocxEditor>[0]['modules'] = []
) {
  const container = globalThis.document.createElement('div');
  const editor = createDocxEditor({ container, document, modules, fonts: [] });
  editors.push(editor);
  return editor;
}

/** Selects the picture. False when the document has none. */
function select(editor: Editor): boolean {
  const surface = editor.surface!;
  for (const page of surface.layout().pages) {
    const floating = page.anchoredDrawings?.[0];
    if (floating) return surface.selectDrawing(floating.drawingNodeId, floating.anchorParagraphId);
    for (const block of page.fragments) {
      if (block.kind !== 'paragraph') continue;
      const inline = block.lines.flatMap((line) => line.drawings ?? [])[0];
      if (inline) return surface.selectDrawing(inline.drawingNodeId, block.paragraphId);
    }
  }
  return false;
}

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
  /** The drawings in the two branches, once both editors and the saved file hold one state. */
  const drawings = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    mount(writeOoxmlPackage(left));
    const xml = serializeOoxmlPart(left.parts.get('/word/document.xml')!);
    return [...xml.matchAll(/<w:drawing.*?<\/w:drawing>/g)].map(([drawing]) => drawing);
  };
  const run = (editor: Editor, command: Command) => {
    expect(select(editor)).toBe(true);
    expect(editor.exec(command)).toEqual({ ok: true, changed: true });
    // Each edit is its own undo step.
    for (const peer of [peers.alice, peers.bob])
      (
        peer.room.session as unknown as { undoManager: { stopCapturing(): void } }
      ).undoManager.stopCapturing();
  };
  return { peers, alice, bob, flush, drawings, run };
}

const crop = { left: 20, top: 0, right: 0, bottom: 0 };
const EDITS: Record<string, Command> = {
  crop: { type: 'setImageProperties', crop },
  turn: { type: 'transformImage', action: 'rotateCW' },
  move: { type: 'setImagePosition', horizontalEmu: 2_540_000 },
  square: { type: 'setImageWrapType', target: 'square' },
  inline: { type: 'setImageWrapType', target: 'inline' },
};

for (const [name, command] of Object.entries(EDITS))
  test(`${name}: both participants get the edit in both copies, through undo and redo`, async () => {
    const { alice, bob, drawings, run } = await room();
    const before = drawings();
    expect(before).toHaveLength(2);
    run(alice, command);
    const after = drawings();
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).toBe(after[0]);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(drawings()).toEqual(before);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(drawings()).toEqual(after);
    expect(select(bob)).toBe(true);
  });

for (const [first, second] of [
  ['crop', 'turn'],
  ['crop', 'move'],
  ['turn', 'square'],
  ['move', 'inline'],
  ['square', 'inline'],
] as const)
  test(`${first} and ${second} at the same time leave two equal copies`, async () => {
    const { peers, alice, bob, flush, drawings, run } = await room();
    const before = drawings();
    peers.pause();
    run(alice, EDITS[first]!);
    run(bob, EDITS[second]!);
    flush();
    peers.resume();
    const both = drawings();
    expect(both).toHaveLength(2);
    expect(both[1]).toBe(both[0]);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    drawings();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expect(drawings()).toEqual(before);
  });

test('a delete removes both copies while another participant crops the picture', async () => {
  const { peers, alice, bob, flush, drawings, run } = await room();
  peers.pause();
  run(alice, EDITS.crop!);
  run(bob, { type: 'deleteImage' });
  flush();
  peers.resume();
  expect(drawings()).toEqual([]);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  const restored = drawings();
  expect(restored).toHaveLength(2);
  expect(restored[1]).toBe(restored[0]);
});
