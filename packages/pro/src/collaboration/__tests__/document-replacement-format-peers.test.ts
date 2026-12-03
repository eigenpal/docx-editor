/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text typed over a selection takes the first replaced character's `w:rPr` (ECMA-376 Part 1
// §17.3.2.28), and the peer receives the same run properties. The format rides the typing
// transaction as one `setRunProperties` op, so both peers converge on one run and one undo
// step takes the whole replacement back.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('replacement-format', { offlineEditing: true });
const editors: DocxEditorInstance[] = [],
  containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const GARAMOND =
  '<w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="24"/></w:rPr>';
const DOCUMENT = zipDocument(
  `<w:p><w:r>${GARAMOND}<w:t>Producer</w:t></w:r></w:p>` +
    '<w:p><w:r><w:t>Second line</w:t></w:r></w:p><w:sectPr/>'
);
const REPLACED =
  /<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="24"\/><\/w:rPr><w:t>Justin<\/w:t><\/w:r>/;

function mount(peer: Peer, author: string, tracked = false) {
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
  if (tracked) expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  return editor;
}

function select(editor: DocxEditorInstance, paragraph: number, from: number, to: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

for (const tracked of [false, true]) {
  test(`${tracked ? 'suggested' : 'plain'} replacement of a whole paragraph reaches the peer with its face`, async () => {
    const pair = await harness.pair(DOCUMENT);
    const alice = mount(pair.alice, 'Alice', tracked),
      bob = mount(pair.bob, 'Bob');
    const xml = (editor: DocxEditorInstance) =>
      serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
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

    // Alice types over the whole first paragraph while Bob types in the second.
    pair.pause();
    select(alice, 0, 0, 8);
    alice.surface!.type('Justin');
    select(bob, 1, 7, 7);
    bob.surface!.type('new ');
    pair.resume();
    converge();
    expect(xml(bob)).toMatch(REPLACED);
    expect(bob.surface!.session.bodyText()).toContain('Second new line');

    // One undo takes the replacement back on both peers; redo restores the face.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(xml(bob)).not.toContain('Justin');
    expect(xml(bob)).toContain('Producer');
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge();
    expect(xml(bob)).toMatch(REPLACED);

    // Bob deletes the paragraph text while Alice replaces it again.
    pair.pause();
    select(bob, 0, 0, bob.surface!.session.bodyText().split('\n')[0]!.length);
    bob.surface!.deleteBackward();
    select(alice, 0, 0, 6);
    alice.surface!.type('Ada');
    pair.resume();
    converge();

    // The saved file reopens to the same document.
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const reopened = createDocxEditor({
      container,
      document: new Uint8Array(await alice.save()),
      modules: [reviewModule()],
    });
    editors.push(reopened);
    expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(alice.surface!.session.currentPackage())
    );
  });
}
