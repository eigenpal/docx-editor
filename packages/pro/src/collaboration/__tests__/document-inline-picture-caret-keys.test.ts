/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Caret keys and typing on a selected inline drawing, between collaborating editors. The keys
// only move the local caret. A typed character on a selected picture changes nothing, and the
// picture stays selected. Text typed on a selected text box goes after its text. Text typed
// beside the picture, the text box edit, and a picture pasted over the selected one replicate,
// converge, undo, redo, and survive save and reopen, while the other participant deletes the
// drawing or types meanwhile.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { unzipSync, zipSync } from 'fflate';
import { createDocxEditor, leaveDrawingByOverlayKey } from '@docx-editor.dev/core/editor';
import { paragraphLinesFor } from '../../../../core/src/layout/paragraph-lines.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('inline-picture-caret-keys-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const PICTURE =
  '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="914400" cy="914400"/>' +
  '<wp:docPr id="1" name="Square" descr="Square"/><wp:cNvGraphicFramePr/>' +
  `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}">` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rIdImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
/** An inline text box that holds the text `Box`. */
const TEXT_BOX =
  '<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="914400" cy="457200"/>' +
  `<wp:docPr id="2" name="Box"/><a:graphic xmlns:a="${A}">` +
  '<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/>' +
  '</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  '<wps:txbx><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></wps:txbx>' +
  '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);
const RELS =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rIdImage" Type="${R}/image" Target="media/image1.png"/></Relationships>`;

function mounted(peer: Awaited<ReturnType<typeof harness.pair>>['alice'], author: string): Editor {
  peer.detach();
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: peer.room.document,
    author,
    imageDecodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}

async function pair(drawing = PICTURE) {
  const parts = unzipSync(
    zipDocument(
      `<w:p><w:r><w:t>Head</w:t></w:r>${drawing}<w:r><w:t>Tail</w:t></w:r></w:p>` +
        '<w:p><w:r><w:t>Second</w:t></w:r></w:p>',
      {
        documentRels: RELS,
        overrides: '<Default Extension="png" ContentType="image/png"/>',
      }
    )
  );
  const peers = await harness.pair(zipSync({ ...parts, 'word/media/image1.png': PNG_1X1 }));
  const alice = mounted(peers.alice, 'Alice');
  const bob = mounted(peers.bob, 'Bob');
  function sync() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  }
  function converged() {
    sync();
    alice.surface!.layout();
    bob.surface!.layout();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  }
  return { alice, bob, sync, converged, pause: peers.pause, resume: peers.resume };
}

/** Select the inline picture in the first paragraph, as a press on it does. */
function selectPicture(editor: Editor): void {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  const picture = paragraphLinesFor(surface.layout(), paragraphId)
    .flatMap(({ line }) => line.drawings ?? [])
    .find((drawing) => drawing.paragraphId === paragraphId);
  expect(picture).toBeDefined();
  expect(surface.selectDrawing(picture!.drawingNodeId, paragraphId)).toBe(true);
  expect(editor.getSelectedImage()).not.toBeNull();
}

function key(editor: Editor, name: string): string {
  return leaveDrawingByOverlayKey(editor, {
    key: name,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  });
}

function firstParagraph(editor: Editor): string {
  return editor.query({ type: 'paragraphs' })[0]!.text;
}

test('text typed after a picture left by ArrowRight replicates, undoes, and redoes', async () => {
  const { alice, bob, sync, converged, pause, resume } = await pair();
  converged();
  selectPicture(alice);
  pause();
  expect(key(alice, 'ArrowRight')).toBe('handled');
  expect(alice.getSelectedImage()).toBeNull();
  expect(alice.exec({ type: 'insertText', text: 'xyz' }).ok).toBe(true);
  // Bob types in the same paragraph meanwhile.
  const id = bob.surface!.session.paragraphIds()[0]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 0 },
  });
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  sync();
  resume();
  converged();
  for (const editor of [alice, bob]) expect(firstParagraph(editor)).toBe('BHead￼xyzTail');

  expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(firstParagraph(bob)).toBe('BHead￼Tail');
  expect(alice.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(firstParagraph(bob)).toBe('BHead￼xyzTail');
});

test('a character on a selected picture changes nothing while the other participant deletes it', async () => {
  const { alice, bob, sync, converged, pause, resume } = await pair();
  converged();
  selectPicture(alice);
  selectPicture(bob);
  pause();
  expect(key(alice, 'q')).toBe('handled');
  expect(firstParagraph(alice)).toBe('Head￼Tail');
  expect(alice.getSelectedImage()).not.toBeNull();
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  sync();
  resume();
  converged();
  for (const editor of [alice, bob]) expect(firstParagraph(editor)).toBe('HeadTail');
  // With the picture gone, a caret key on Alice's side no longer has a picture to leave.
  expect(key(alice, 'ArrowLeft')).toBe('unhandled');
});

test('the caret stays hidden on a selected picture while the other participant types', async () => {
  const { alice, bob, converged } = await pair();
  const host = document.body.appendChild(document.createElement('div'));
  alice.detach();
  alice.attach(host);
  const caret = () => host.querySelector('[data-docx-caret]');
  alice.focus();
  expect(caret()).not.toBeNull();
  selectPicture(alice);
  expect(caret()).toBeNull();
  const id = bob.surface!.session.paragraphIds()[0]!;
  const start = { paragraphId: id, offset: 0 };
  bob.surface!.setSelection({ anchor: start, head: start });
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  converged();
  expect(firstParagraph(alice)).toBe('BHead￼Tail');
  expect(alice.getSelectedImage()).not.toBeNull();
  expect(caret()).toBeNull();
  // Bob deletes the picture: Alice's selection is a text position again.
  selectPicture(bob);
  expect(bob.exec({ type: 'deleteImage' }).ok).toBe(true);
  converged();
  expect(alice.getSelectedImage()).toBeNull();
  expect(caret()).not.toBeNull();
  host.remove();
});

test('a picture kept by a typed character deletes, undoes, and redoes for both', async () => {
  const { alice, bob, sync, converged, pause, resume } = await pair();
  converged();
  selectPicture(alice);
  pause();
  expect(key(alice, 'q')).toBe('handled');
  // Bob types in the paragraph after it meanwhile.
  const id = bob.surface!.session.paragraphIds()[1]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 0 },
  });
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  sync();
  resume();
  converged();
  for (const editor of [alice, bob]) expect(firstParagraph(editor)).toBe('Head￼Tail');
  expect(bob.query({ type: 'paragraphs' })[1]!.text).toBe('BSecond');
  // The picture is still selected, so Delete removes it.
  expect(alice.exec({ type: 'deleteImage' }).ok).toBe(true);
  converged();
  expect(firstParagraph(bob)).toBe('HeadTail');
  expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(firstParagraph(bob)).toBe('Head￼Tail');
  expect(alice.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(firstParagraph(bob)).toBe('HeadTail');
});

test('a character typed on a selected text box goes after its text for both', async () => {
  const { alice, bob, sync, converged, pause, resume } = await pair(TEXT_BOX);
  converged();
  selectPicture(alice);
  pause();
  expect(key(alice, 'x')).toBe('handled');
  // Bob types in the paragraph after it meanwhile.
  const id = bob.surface!.session.paragraphIds()[1]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 0 },
  });
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  sync();
  resume();
  converged();
  expect(boxText(await documentXml(bob))).toBe('Boxx');
  expect(bob.query({ type: 'paragraphs' })[1]!.text).toBe('BSecond');
  expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(boxText(await documentXml(bob))).toBe('Box');
  expect(alice.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(boxText(await documentXml(bob))).toBe('Boxx');
});

/** The text of the first text box in `xml`. */
function boxText(xml: string): string {
  const box = /<w:txbxContent>(.*?)<\/w:txbxContent>/s.exec(xml)?.[1] ?? '';
  return [...box.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]).join('');
}

test('a picture inserted over a selected picture replicates, and undo restores it', async () => {
  const { alice, bob, sync, converged, pause, resume } = await pair();
  converged();
  selectPicture(alice);
  pause();
  const result = await alice.executeImageCommand({
    type: 'insertImage',
    data: PNG_1X1,
    mime: 'image/png',
    widthPoints: 10,
    heightPoints: 10,
  });
  expect(result).toMatchObject({ ok: true, changed: true });
  // Bob types in the paragraph after it meanwhile.
  const id = bob.surface!.session.paragraphIds()[1]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 0 },
  });
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  sync();
  resume();
  converged();
  for (const editor of [alice, bob]) expect(firstParagraph(editor)).toBe('Head￼Tail');
  // The new picture took the place of the one named Square, on both sides.
  expect(await documentXml(bob)).not.toContain('name="Square"');
  expect(bob.query({ type: 'paragraphs' })[1]!.text).toBe('BSecond');

  expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(await documentXml(bob)).toContain('name="Square"');
  expect(alice.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
  converged();
  expect(await documentXml(bob)).not.toContain('name="Square"');
});

async function documentXml(editor: Editor): Promise<string> {
  return new TextDecoder().decode(
    unzipSync(new Uint8Array(await editor.save()))['word/document.xml']
  );
}
