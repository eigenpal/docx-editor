/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text composed after an inline picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 17.3.3.9)
// commits after the picture on both peers, and survives concurrent edits, undo, and reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, withPendingInput, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('picture-composition', { offlineEditing: true });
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
function composeAfterPicture(peer: ReturnType<typeof mount>, text: string, offset = 3) {
  caret(peer.editor, offset);
  const pages = peer.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  const spacer = peer.container.querySelector('.layout-line .docx-inline-drawing-advance')!;
  const line = spacer.parentNode!;
  const at = [...line.childNodes].indexOf(spacer) + 1;
  document.getSelection()!.setBaseAndExtent(line, at, line, at);
  pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  const node = document.createTextNode(text);
  peer.container.querySelector('.layout-line .docx-inline-drawing-advance')!.after(node);
  document.getSelection()!.setBaseAndExtent(node, text.length, node, text.length);
  pages.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText' })
  );
  pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
  peer.editor.surface!.flushPendingInput();
}

function attachPair(peers: Awaited<ReturnType<typeof harness.pair>>) {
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
  return { alice, bob, converge, text };
}

test('composition after an inline picture converges and survives undo and reopen', async () => {
  const peers = await harness.pair(zipDocument(`<w:p><w:r><w:t>가나</w:t></w:r>${PICTURE}</w:p>`));
  const { alice, bob, converge, text } = attachPair(peers);
  const picture = text(alice).slice(2);
  expect(picture.length).toBe(1);

  peers.pause();
  composeAfterPicture(alice, '안녕');
  caret(bob.editor, 0);
  expect(bob.editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  peers.resume();
  converge();
  expect(text(alice)).toBe(`x가나${picture}안녕`);
  expect(text(bob)).toBe(`x가나${picture}안녕`);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(`x가나${picture}`);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(`x가나${picture}안녕`);

  // A peer deletes the picture while the other composes after it: the composed text stays.
  peers.pause();
  composeAfterPicture(alice, '요', 4);
  const id = bob.editor.surface!.session.paragraphIds()[0]!;
  bob.editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 3 },
    head: { paragraphId: id, offset: 4 },
  });
  bob.editor.surface!.deleteBackward();
  peers.resume();
  converge();
  expect(text(alice)).toBe('x가나요안녕');
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});

/** Compose `text` at the end of the first painted run, the way an input method writes into it. */
function composeIntoFirstRun(peer: ReturnType<typeof mount>, text: string, offset: number) {
  caret(peer.editor, offset);
  const pages = peer.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  const run = peer.container.querySelector<HTMLElement>('.layout-line .layout-run')!;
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

test('composition in a scaled run before a picture converges and survives undo and reopen', async () => {
  // `w:w` (CT_TextScale, ECMA-376 Part 1 17.3.2.43) stretches the run before the picture.
  const peers = await harness.pair(
    zipDocument(`<w:p><w:r><w:rPr><w:w w:val="150"/></w:rPr><w:t>가나</w:t></w:r>${PICTURE}</w:p>`)
  );
  const { alice, bob, converge, text } = attachPair(peers);
  const picture = text(alice).slice(2);

  peers.pause();
  composeIntoFirstRun(alice, '안', 2);
  caret(bob.editor, 3);
  expect(bob.editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  peers.resume();
  converge();
  expect(text(bob)).toBe(`가나안${picture}x`);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(`가나${picture}x`);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(reopened.editor.surface!.session.bodyText()).toBe(`가나안${picture}x`);
});

test('a syllable inserted after ArrowLeft stays before the picture on both peers', async () => {
  const peers = await harness.pair(zipDocument(`<w:p>${PICTURE}<w:r><w:t>tail</w:t></w:r></w:p>`));
  const { alice, bob, converge, text } = attachPair(peers);
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  caret(alice.editor, 0);
  const selection = document.getSelection()!;
  const compose = (data: string, beforePicture = false) => {
    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const node = beforePicture ? document.createTextNode('') : (selection.focusNode as Text);
    if (beforePicture) pages.querySelector('.docx-inline-drawing-advance')!.before(node);
    const offset = beforePicture ? 0 : selection.focusOffset;
    node.insertData(offset, data);
    const end = offset + data.length;
    selection.setBaseAndExtent(node, end, node, end);
    pages.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data })
    );
    pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }));
  };
  peers.pause();
  compose('카', true);
  compose('노');
  const restore = withPendingInput();
  try {
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' })
    );
    expect(selection.focusNode?.textContent).toBe('카노');
    expect(selection.focusOffset).toBe(1);
  } finally {
    restore();
  }
  compose('부');
  alice.editor.surface!.flushPendingInput();
  caret(bob.editor, 5);
  bob.editor.surface!.deleteBackward();
  peers.resume();
  converge();
  expect(text(bob)).toBe('카부노\uFFFCtai');
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('카노\uFFFCtai');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(text(reopened)).toBe('카부노\uFFFCtai');
});

test('a remote picture deletion cannot turn ignored composition into shared text', async () => {
  const peers = await harness.pair(zipDocument(`<w:p><w:r><w:t>abc</w:t></w:r>${PICTURE}</w:p>`));
  const { alice, bob, converge, text } = attachPair(peers);
  const surface = alice.editor.surface!;
  const picture = surface
    .layout()
    .pages[0]!.fragments.flatMap((fragment) =>
      'lines' in fragment ? fragment.lines.flatMap((line) => line.drawings ?? []) : []
    )[0]!;
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  expect(surface.selectDrawing(picture.drawingNodeId, picture.paragraphId)).toBe(true);
  pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  const selection = document.getSelection()!;
  const node = selection.focusNode as Text;
  node.insertData(selection.focusOffset, '가');
  pages.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText' })
  );
  expect(pages.querySelector('.layout-run')!.textContent).toBe('abc');

  caret(bob.editor, 4);
  bob.editor.surface!.deleteBackward();
  converge();
  expect(text(alice)).toBe('abc');
  pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }));
  surface.flushPendingInput();
  converge();
  expect(text(bob)).toBe('abc');
  expect(pages.textContent).toBe('abc');
  expect(bob.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(alice)).toBe('abc\uFFFC');
  expect(bob.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await alice.editor.save()) });
  expect(text(reopened)).toBe('abc');
});
