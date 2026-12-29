/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-58. A host group can end before Yjs records its writes. Undo preserves
// the other writer's w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) in its w:r
// (CT_R, §17.3.2.25), and restores each w:p (CT_P, §17.3.1.22) once.
import { recordsOf } from './room-records-support.ts';
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { ORIGIN_IDS } from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness(
  'queued-undo-groups',
  { offlineEditing: true },
  { alice: 5000, bob: 2000 }
);
const start = 1_800_000_000_000;

afterEach(() => {
  setSystemTime();
  harness.cleanup();
});

async function pair() {
  setSystemTime(new Date(start));
  const xml = ['Seed', 'Red', 'Blue', 'Green', 'Tail']
    .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
    .join('');
  const peers = await harness.pair(zipDocument(xml + '<w:sectPr/>'));
  peers.pause();
  return peers;
}

function send(from: Peer, to: Peer) {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

function type(peer: Peer, text: string, paragraph = 0) {
  harness.apply(peer, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, paragraph), offset: 0, text },
  ]);
}

function lines(peer: Peer) {
  const body = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing body');
  return body.children.filter((node) => node.kind === 'paragraph').map((node) => nodeText(node));
}

async function check(alice: Peer, bob: Peer, expected: string[]) {
  expect(lines(bob)).toEqual(expected);
  send(bob, alice);
  const fresh = await harness.joinDetached(bob, 'late');
  try {
    const saved = saveReopenDigest(harness.packageOf(fresh));
    for (const peer of [alice, bob, fresh]) {
      expect(lines(peer)).toEqual(expected);
      expect(peer.room.session.status()).toBe('ready');
      expect(peer.room.session.statusSnapshot().lastFailure).toBeUndefined();
      expect(packageDigest(loadPackage(peer.port.save()))).toEqual(saved);
      if (peer !== bob) harness.expectConverged(bob, peer);
    }
  } finally {
    harness.leave(fresh);
  }
}

for (const event of ['afterTransaction', 'update', 'afterTransactionCleanup'] as const) {
  test(`a group continues after a write in ${event}`, async () => {
    const { alice, bob } = await pair();
    const session = bob.room.session;
    type(bob, 'P');
    type(alice, '!', 1);
    const group = session.beginUndoGroup();
    bob.ydoc.once(event, () => type(bob, 'A'));
    send(alice, bob);
    // Advance past the ungrouped typing window. The group still owns A.
    setSystemTime(new Date(start + 2000));
    type(bob, 'B');
    group.end();
    type(bob, 'C');
    const verify = (head: string) => check(alice, bob, [head, '!Red', 'Blue', 'Green', 'Tail']);
    await verify('CBAPSeed');
    expect(session.undo()).toBe(true);
    await verify('BAPSeed');
    expect(session.undo()).toBe(true);
    await verify('PSeed');
    expect(session.redo()).toBe(true);
    await verify('BAPSeed');
    expect(session.redo()).toBe(true);
    await verify('CBAPSeed');
  });
}

test('groups that end inside a change listener stay separate from adjacent typing', async () => {
  const { alice, bob } = await pair();
  const session = bob.room.session;
  type(bob, 'P');
  type(alice, '!', 1);
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    for (const text of ['A', 'B']) {
      const group = session.beginUndoGroup();
      type(bob, text);
      group.end();
    }
    type(bob, 'C');
  });
  send(alice, bob);
  const verify = (head: string) => check(alice, bob, [head, '!Red', 'Blue', 'Green', 'Tail']);
  await verify('CBAPSeed');
  for (const head of ['BAPSeed', 'APSeed', 'PSeed', 'Seed']) {
    expect(session.undo()).toBe(true);
    await verify(head);
  }
  expect(session.canUndo()).toBe(false);
  for (const head of ['PSeed', 'APSeed', 'BAPSeed', 'CBAPSeed']) {
    expect(session.redo()).toBe(true);
    await verify(head);
  }
  expect(session.canRedo()).toBe(false);
});

test('one Undo reverts a split and typing during a join repair', async () => {
  const { alice, bob } = await pair();
  for (const peer of [alice, bob]) {
    harness.apply(peer, [
      {
        op: 'joinParagraphs',
        firstId: harness.paragraphIdAt(peer, 2),
        secondId: harness.paragraphIdAt(peer, 3),
      },
    ]);
  }
  expect(alice.room.session.undo()).toBe(true);
  type(alice, '!', 1);
  const session = bob.room.session;
  const group = session.beginUndoGroup();
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    harness.apply(bob, [
      { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 0), offset: 3 },
    ]);
  });
  send(alice, bob);
  const rest = ['!Red', 'BlueGreen', 'Tail'];
  expect(lines(bob)).toEqual(['See', 'd', ...rest]);
  setSystemTime(new Date(start + 2000));
  type(bob, 'L', 1);
  group.end();
  await check(alice, bob, ['See', 'Ld', ...rest]);
  expect(session.undo()).toBe(true);
  await check(alice, bob, ['Seed', ...rest]);
  expect(session.redo()).toBe(true);
  await check(alice, bob, ['See', 'Ld', ...rest]);
});

test('a later write in the same group stays reversible after an interrupted write', async () => {
  const { alice, bob } = await pair();
  const session = bob.room.session;
  const group = session.beginUndoGroup();
  type(bob, 'A');
  const interrupt = (tx: Y.Transaction) => {
    if (!tx.local) return;
    recordsOf(bob).off('beforeObserverCalls', interrupt);
    throw new Error('interrupted local write');
  };
  recordsOf(bob).on('beforeObserverCalls', interrupt);
  expect(() => type(bob, 'B')).toThrow('interrupted local write');
  await Promise.resolve();
  type(bob, 'C');
  group.end();
  const verify = (first: string) => check(alice, bob, [first, 'Red', 'Blue', 'Green', 'Tail']);
  await verify('CBASeed');
  expect(session.undo()).toBe(true);
  await verify('BASeed');
  expect(session.canUndo()).toBe(false);
  expect(session.redo()).toBe(true);
  await verify('CBASeed');
});
