/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A command that the document refuses over a collaboration session returns the refusal with
// its reason, sends nothing, and leaves both peers in step. The other peer's concurrent edits,
// and its undo and redo, still converge.
//
// The refused writes remove an inline control (`w:sdt`, CT_SdtRun, ECMA-376 §17.5.2.31) whose
// lock keeps the control (`w:lock` `sdtLocked`, CT_Lock, §17.5.2.23; `ST_Lock`, §17.18.49).

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('exec-refusal-reasons', { offlineEditing: true });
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
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

/** "Before " [7,13) "inside" " after", then a paragraph the other peer types into. */
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r>' +
  '<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/><w:id w:val="7"/></w:sdtPr>' +
  '<w:sdtContent><w:r><w:t>inside</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>other</w:t></w:r></w:p>';
const LOCKED = 'this content is locked';
const BREAK_LOCKED = 'a section break cannot be inserted in locked or linked content';

async function peers() {
  const pair = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const converge = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, converge };
}

function select(editor: Editor, paragraph: number, from: number, to: number) {
  const id = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: from },
    head: { paragraphId: id, offset: to },
  });
}

const REFUSED: readonly [EditorCommand, string][] = [
  [{ type: 'insertBreak', kind: 'section' }, BREAK_LOCKED],
  [{ type: 'insertBreak', kind: 'page' }, LOCKED],
  [{ type: 'insertText', text: 'x' }, LOCKED],
  [{ type: 'deleteText' }, LOCKED],
];

test('a refused command returns the lock, sends nothing, and converges with a peer edit', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  for (const [command, reason] of REFUSED) {
    select(alice, 0, 6, 14);
    expect(alice.exec(command)).toEqual({ ok: false, code: 'locked', reason });
  }
  select(bob, 1, 5, 5);
  expect(bob.exec({ type: 'insertText', text: '!' })).toEqual({ ok: true, changed: true });
  pair.resume();
  converge();
  expect(alice.surface!.session.bodyText()).toBe('Before inside after\nother!');

  // The peer's undo and redo still reach the refusing peer.
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.surface!.session.bodyText()).toBe('Before inside after\nother');
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converge();

  // The refused commands left no undo step on the refusing peer.
  expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: false, reason: 'nothing to undo' });
  converge();
  expect(alice.surface!.session.bodyText()).toBe('Before inside after\nother!');

  const reopened = mount({ document: new Uint8Array(await alice.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
});

test('the same command at the control edge still lands for both peers', async () => {
  const { alice, bob, converge } = await peers();
  select(alice, 0, 7, 7);
  expect(alice.exec({ type: 'insertBreak', kind: 'page' })).toEqual({ ok: true, changed: true });
  converge();
  expect(bob.surface!.session.paragraphIds().length).toBe(
    alice.surface!.session.paragraphIds().length
  );
});
