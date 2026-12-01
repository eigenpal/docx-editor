/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text composed in a right-to-left paragraph (`w:bidi`, CT_OnOff, ECMA-376 Part 1 17.3.1.6),
// in a right-to-left run (`w:rtl`, CT_OnOff, 17.3.2.30) beside an inline picture, commits at
// the caret on both peers, and survives concurrent edits, undo, deletion, and reopen. The
// composition preview moves paint only, and leaves none of it moved after the commit.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('rtl-composition', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const PICTURE =
  '<w:r><w:drawing ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<wp:inline><wp:extent cx="1270000" cy="127000"/><wp:docPr id="1" name="p1"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:ext cx="1270000" cy="127000"/></a:xfrm><a:prstGeom prst="rect"/>' +
  '</pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return { editor, container };
}

function caret(editor: Editor, offset: number) {
  const position = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset };
  editor.surface!.setSelection({ anchor: position, head: position });
}

/** Compose `text` where the browser puts it after a picture that ends the line: in the line. */
/** Compose `text` into the painted run that holds `runText`, at its end, as the browser does. */
function composeInRun(
  peer: ReturnType<typeof mount>,
  runText: string,
  text: string,
  offset: number
) {
  caret(peer.editor, offset);
  const pages = peer.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  const run = [...peer.container.querySelectorAll('.layout-line [data-start]')].find(
    (element) => element.textContent === runText
  )!;
  const node = run.firstChild as Text;
  document.getSelection()!.setBaseAndExtent(node, node.length, node, node.length);
  pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  node.data += text;
  document.getSelection()!.setBaseAndExtent(node, node.length, node, node.length);
  pages.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText' })
  );
  pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
  peer.editor.surface!.flushPendingInput();
}

/** Whether any painted element still carries a preview move. */
function moved(peer: ReturnType<typeof mount>): boolean {
  return [...peer.container.querySelectorAll<HTMLElement>('.layout-line, .layout-line *')].some(
    (element) => element.style?.translate || element.style?.textIndent
  );
}

test('composition in a right-to-left run converges and survives undo and reopen', async () => {
  const peers = await harness.pair(
    zipDocument(
      `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>שלום</w:t></w:r>${PICTURE}</w:p>`
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [ReturnType<typeof mount>, ReturnType<typeof mount>];
  const converge = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.editor.surface!.session.currentPackage())
    );
  };
  const text = (peer: ReturnType<typeof mount>) => peer.editor.surface!.session.bodyText();
  const picture = text(alice).slice(4);
  expect(picture.length).toBe(1);

  peers.pause();
  composeInRun(alice, 'שלום', 'אב', 4);
  expect(moved(alice)).toBe(false);
  caret(bob.editor, 0);
  expect(bob.editor.exec({ type: 'insertText', text: 'ג' }).ok).toBe(true);
  peers.resume();
  converge();
  expect(text(alice)).toBe(`גשלוםאב${picture}`);
  expect(text(bob)).toBe(`גשלוםאב${picture}`);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(`גשלום${picture}`);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(`גשלוםאב${picture}`);

  // A peer deletes the picture while the other composes beside it: the composed text stays.
  peers.pause();
  composeInRun(alice, 'גשלוםאב', 'ד', 7);
  const id = bob.editor.surface!.session.paragraphIds()[0]!;
  bob.editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 7 },
    head: { paragraphId: id, offset: 8 },
  });
  bob.editor.surface!.deleteBackward();
  peers.resume();
  converge();
  expect(text(alice)).toBe('גשלוםאבד');
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});
