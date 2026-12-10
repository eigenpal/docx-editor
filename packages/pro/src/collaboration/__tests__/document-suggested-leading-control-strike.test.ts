/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggested deletion from the start of a paragraph through its mark proposes the control that
// starts the paragraph as a whole. Over a collaboration session the proposal converges, the
// other peer's Accept or Reject lands everywhere, and undo and redo converge too.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { contentControlsIn } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('suggested-leading-control-strike', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ fonts: [], ...options, container });
  editors.push(editor);
  return editor;
}

/** A control [0,6) "Clause", then " rest" and a second paragraph "Next". */
const LEADING =
  '<w:p><w:sdt><w:sdtPr><w:tag w:val="clause"/></w:sdtPr>' +
  '<w:sdtContent><w:r><w:t>Clause</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t xml:space="preserve"> rest</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>';

async function peers() {
  const pair = await harness.pair(zipDocument(LEADING));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  alice.surface!.setEditingMode('suggest');
  alice.surface!.setAuthor('Alice');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, flush, converge };
}

const controlCount = (editor: Editor) =>
  contentControlsIn(mainPart(editor.surface!.session.currentPackage()).root).length;

/** Alice selects from the first paragraph's start to the second paragraph's start and deletes. */
function suggestDeletion(alice: Editor): void {
  const [first, second] = alice.surface!.session.paragraphIds();
  alice.surface!.setSelection({
    anchor: { paragraphId: first!, offset: 0 },
    head: { paragraphId: second!, offset: 0 },
  });
  alice.surface!.deleteForward();
  expect(alice.surface!.state().lastRejection ?? null).toBeNull();
}

function decide(editor: Editor, accept: boolean): void {
  const op = accept ? 'acceptAllRevisions' : 'rejectAllRevisions';
  expect(editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
}

for (const accept of [true, false]) {
  test(`the other peer's ${accept ? 'Accept' : 'Reject'} lands everywhere and survives save and reopen`, async () => {
    const { pair, alice, bob, flush, converge } = await peers();
    pair.pause();
    suggestDeletion(alice);
    // Bob types in the next paragraph while the proposal is in flight.
    const next = bob.surface!.session.paragraphIds()[1]!;
    bob.surface!.setSelection({
      anchor: { paragraphId: next, offset: 4 },
      head: { paragraphId: next, offset: 4 },
    });
    bob.surface!.type('!');
    flush();
    pair.resume();
    converge();
    expect(controlCount(bob)).toBe(1);
    decide(bob, accept);
    converge();
    expect(alice.surface!.session.bodyText()).toBe(accept ? 'Next!' : 'Clause rest\nNext!');
    expect(controlCount(alice)).toBe(accept ? 0 : 1);

    const reopened = mount({ document: new Uint8Array(await alice.save()) });
    expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(alice.surface!.session.currentPackage())
    );
    expect(reopened.surface!.session.bodyText()).toBe(alice.surface!.session.bodyText());
  });
}

for (const accept of [true, false]) {
  test(`typing inside the control during the proposal converges, and ${accept ? 'Accept' : 'Reject'} lands everywhere`, async () => {
    const { pair, alice, bob, flush, converge } = await peers();
    pair.pause();
    suggestDeletion(alice);
    const first = bob.surface!.session.paragraphIds()[0]!;
    bob.surface!.setSelection({
      anchor: { paragraphId: first, offset: 3 },
      head: { paragraphId: first, offset: 3 },
    });
    bob.surface!.type('X');
    flush();
    pair.resume();
    converge();
    decide(bob, accept);
    converge();
    // Text typed inside a control struck whole joins the deletion: Accept removes the control
    // with it, and Reject restores it in the one control.
    expect(alice.surface!.session.bodyText()).toBe(accept ? 'Next' : 'ClaXuse rest\nNext');
    expect(controlCount(alice)).toBe(accept ? 0 : 1);
    expect(controlCount(bob)).toBe(accept ? 0 : 1);
  });
}

test('undo takes the proposal back for both peers, and redo proposes it again', async () => {
  const { alice, bob, converge } = await peers();
  const before = packageFingerprint(bob.surface!.session.currentPackage());
  suggestDeletion(alice);
  converge();
  const proposed = packageFingerprint(bob.surface!.session.currentPackage());
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(proposed);
  decide(bob, true);
  converge();
  expect(controlCount(alice)).toBe(0);
  expect(alice.surface!.session.bodyText()).toBe('Next');
});
