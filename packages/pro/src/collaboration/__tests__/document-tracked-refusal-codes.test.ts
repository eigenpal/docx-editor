/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggesting-mode deletion that the store refuses over a locked control holding another
// author's insertion names its public code over a collaboration session too. Nothing
// replicates, the peers converge, both keep editing, and the refusal leaves no undo step.
// Text past the inline nesting limit never reaches a session: the room refuses to seed it.
//
// `lock` (Locking Setting), ECMA-376 §17.5.2.23, `CT_Lock`; `ins` (Inserted Run Content),
// §17.13.5.18, `CT_RunTrackChange`.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('tracked-refusal-codes', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const OTHER = `<w:p>${run('other')}</w:p>`;
/** "x " then a locked control around "AB" and Carol's insertion "CD", then " y". */
const REVISED =
  `<w:p>${run('x ')}<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>` +
  `${run('AB')}<w:ins w:id="9" w:author="Carol" w:date="2026-01-01T00:00:00Z">${run('CD')}</w:ins>` +
  `</w:sdtContent></w:sdt>${run(' y')}</w:p>`;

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

test("a suggested deletion over a locked control holding another author's insertion is refused and both converge", async () => {
  const pair = await harness.pair(zipDocument(REVISED + OTHER));
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const codes: string[] = [];
  alice.on('diagnostic', (event) => {
    if (event.kind === 'edit.rejected') codes.push(event.code);
  });
  const converge = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  expect(alice.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  const before = bob.surface!.session.bodyText();

  pair.pause();
  const [first, second] = alice.surface!.session.paragraphIds() as [string, string];
  alice.surface!.setSelection({
    // From inside "x " to inside " y": the selection holds the whole control.
    anchor: { paragraphId: first, offset: 1 },
    head: { paragraphId: first, offset: 7 },
  });
  alice.surface!.deleteForward();
  expect(codes).toEqual(['edit.revision-unsupported']);
  // Bob edits concurrently while Alice's refusal stays local.
  const bobIds = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: bobIds[1]!, offset: 5 },
    head: { paragraphId: bobIds[1]!, offset: 5 },
  });
  bob.surface!.type('!');
  pair.resume();
  converge();
  expect(alice.surface!.session.bodyText()).toBe(`${before}!`);
  // The refusal wrote nothing, so Alice has nothing to undo; Bob's own edit undoes and redoes.
  expect(alice.exec({ type: 'undo' }).ok).toBe(false);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).toBe(before);
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).toBe(`${before}!`);

  // Alice still suggests elsewhere, and the suggestion replicates.
  alice.surface!.setSelection({
    anchor: { paragraphId: second, offset: 0 },
    head: { paragraphId: second, offset: 0 },
  });
  alice.surface!.type('A');
  converge();
  expect(bob.surface!.session.bodyText()).toBe(`${before.replace('other', 'Aother')}!`);

  const container = document.body.appendChild(document.createElement('div'));
  containers.push(container);
  const reopened = createDocxEditor({
    container,
    document: new Uint8Array(await bob.save()),
  });
  editors.push(reopened);
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
});
