/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text typed over a selection takes all run properties of the first replaced character
// (`w:rPr`, ECMA-376 Part 1 §17.3.2.28), and the edit converges between two peers.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('type-over-run-properties', { offlineEditing: true });
const editors: DocxEditorInstance[] = [],
  containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});
function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}
function select(editor: DocxEditorInstance, start: number, end: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

const LEFT =
  '<w:r><w:rPr><w:b/><w:shd w:val="clear" w:color="auto" w:fill="CCFFCC"/></w:rPr><w:t xml:space="preserve">Left </w:t></w:r>';
const STYLED =
  '<w:r><w:rPr><w:rStyle w:val="Quote"/><w:lang w:val="fr-FR"/></w:rPr><w:t xml:space="preserve">styled text</w:t></w:r>';

test('typing over a run boundary converges with an edit later in the run', async () => {
  const pair = await harness.pair(zipDocument(`<w:p>${LEFT}${STYLED}</w:p><w:sectPr/>`));
  const alice = mount(pair.alice, 'Alice'),
    bob = mount(pair.bob, 'Bob');
  const converge = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
    expect(saveReopenDigest(alice.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(bob.surface!.session.currentPackage())
    );
  };
  const xml = () => serializeOoxmlPart(mainPart(bob.surface!.session.currentPackage()));
  // Alice types over "styled" while Bob types at the end of the same run.
  pair.pause();
  select(alice, 5, 11);
  select(bob, 16, 16);
  alice.surface!.type('new');
  bob.surface!.type('!');
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Left new text!');
  expect(xml()).toMatch(/<w:rStyle w:val="Quote"\/><w:lang w:val="fr-FR"\/><\/w:rPr><w:t[^>]*>new/);
  // Undo restores the replaced word for both peers, and redo applies it again.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Left styled text!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Left new text!');
  // Bob deletes the word while Alice types over it again.
  pair.pause();
  select(alice, 5, 8);
  select(bob, 5, 9);
  alice.surface!.type('N');
  bob.surface!.deleteBackward();
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Left Ntext!');
});
