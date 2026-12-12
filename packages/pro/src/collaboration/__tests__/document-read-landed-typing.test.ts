/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A read on one replica lands that replica's buffered typing. The read notifies no listener
// inside it, and the typed text reaches the other replica, converges with its concurrent edit,
// and survives undo, redo, and a save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('read-landed-typing', { offlineEditing: true });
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

function caretAt(editor: Editor, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

async function pairOfEditors() {
  const pair = await harness.pair(
    zipDocument('<w:p><w:r><w:t xml:space="preserve">Hello world</w:t></w:r></w:p>')
  );
  const open = (peer: Peer, author: string) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      author,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = open(pair.alice, 'Alice');
  const bob = open(pair.bob, 'Bob');
  const converge = (text: string) => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
    for (const editor of [alice, bob]) expect(editor.surface!.session.bodyText()).toBe(text);
  };
  return { alice, bob, converge };
}

test('typing that a read lands converges and survives undo, redo, and reopen', async () => {
  const { alice, bob, converge } = await pairOfEditors();
  caretAt(alice, 5);
  caretAt(bob, 11);
  alice.snapshot();
  const heard: string[] = [];
  let reading = false;
  for (const editor of [alice, bob]) {
    const name = editor === alice ? 'alice' : 'bob';
    editor.on('change', () => heard.push(reading ? `${name} during read` : name));
  }
  alice.surface!.enqueueType('XYZ');
  // Bob edits while Alice's keys still wait in her input buffer.
  bob.surface!.type('!');
  // A state tick that derives nothing, so the next read derives and lands the keys.
  alice.setZoom(1.5);
  heard.length = 0;
  reading = true;
  const snapshot = alice.snapshot();
  reading = false;
  expect(snapshot.selectionRange?.head.offset).toBe(8);
  expect(heard).toEqual([]);
  // A transport that delivers at once commits to Bob inside Alice's read. Bob holds too.
  await Promise.resolve();
  expect([...heard].sort()).toEqual(['alice', 'bob']);

  converge('HelloXYZ world!');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('Hello world!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge('HelloXYZ world!');
  for (const editor of [alice, bob]) {
    const reopened = mount({ document: new Uint8Array(await editor.save()) });
    expect(reopened.surface!.session.bodyText()).toBe('HelloXYZ world!');
  }
});
